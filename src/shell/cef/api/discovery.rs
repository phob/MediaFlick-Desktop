use crate::companion::CompanionSession;
use crate::discovery::ask::{self, AskTitle, Pick, Question};
use crate::discovery::taste::{self, ForYouRow, HistoryTitle, Seed};
use crate::discovery::{DiscoveryTitle, TitleMedia, TitleRef};
use crate::integrations::claude::{self, ClaudeError};

use super::seerr::companion_call;
use super::*;

const SEARCH_THREADS: usize = 6;
const SECONDS_PER_DAY: u64 = 24 * 60 * 60;

routes! {
    |services, request|
    GET ["discovery", "for-you"] -> ForYou = for_you(services),
    GET ["discovery", "related", media_type, tmdb_id] -> RelatedTitles =
        related(services, &percent_decode(media_type), &percent_decode(tmdb_id)),
    POST ["discovery", "ask"] (body: Question) -> AskAnswer = ask(services, request, body),
    PUT ["discovery", "dismissed"] (body: DismissBody) -> DismissSaved = dismiss(services, body),
    GET ["integrations", "claude"] -> ClaudeStatus = claude_status(services),
    PUT ["integrations", "claude"] (body: ClaudeKeyBody) -> ClaudeStatus =
        save_claude_key(services, body),
    DELETE ["integrations", "claude"] -> ClaudeStatus = remove_claude_key(services),
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct ForYou {
    rows: Vec<ForYouRow>,
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct RelatedTitles {
    titles: Vec<DiscoveryTitle>,
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct AskAnswer {
    titles: Vec<AskTitle>,
}

#[derive(Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct DismissBody {
    media_type: TitleMedia,
    tmdb_id: i64,
    dismissed: bool,
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct DismissSaved {
    dismissed: bool,
}

#[derive(Deserialize, ts_rs::TS)]
pub(super) struct ClaudeKeyBody {
    key: String,
}

#[derive(Serialize, ts_rs::TS)]
pub(super) struct ClaudeStatus {
    configured: bool,
}

struct Taste {
    history: Vec<HistoryTitle>,
    dismissed: HashSet<TitleRef>,
}

impl Taste {
    fn read(services: &Services, scope: &SessionScope) -> Result<Self, ApiError> {
        Ok(Self {
            history: services.library.taste_history()?,
            dismissed: services.discovery.dismissed(scope.account()),
        })
    }

    fn seeds(&self) -> Vec<Seed> {
        let day = crate::app::clock::since_epoch().as_secs() / SECONDS_PER_DAY;
        taste::seeds(&self.history, &self.dismissed, day)
    }

    fn hidden(&self) -> HashSet<TitleRef> {
        taste::hidden(&self.history, &self.dismissed)
    }
}

fn for_you(services: &Arc<Services>) -> Result<ForYou, ApiResponse> {
    companion_call(services, |scope| {
        let taste = Taste::read(services, scope)?;
        let answers = recommendations(&services.companion, scope, taste.seeds())?;
        Ok(ForYou {
            rows: taste::rows(answers, &taste.hidden()),
        })
    })
}

fn recommendations(
    companion: &CompanionSession,
    scope: &SessionScope,
    seeds: Vec<Seed>,
) -> Result<Vec<(Seed, Vec<DiscoveryTitle>)>, ApiError> {
    let answers = std::thread::scope(|threads| {
        seeds
            .into_iter()
            .map(|seed| {
                threads.spawn(move || {
                    let titles = companion.related_titles(scope, seed.title);
                    (seed, titles)
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .filter_map(|answer| answer.join().ok())
            .collect::<Vec<_>>()
    });
    let mut failure = None;
    let mut found = Vec::new();
    for (seed, titles) in answers {
        match titles {
            Ok(titles) => found.push((seed, titles)),
            Err(ApiError::AccountChanged) => return Err(ApiError::AccountChanged),
            Err(error) => failure = Some(error),
        }
    }
    match failure {
        Some(error) if found.is_empty() => Err(error),
        _ => Ok(found),
    }
}

fn related(
    services: &Arc<Services>,
    media_type: &str,
    tmdb_id: &str,
) -> Result<RelatedTitles, ApiResponse> {
    let title = title_ref(TitleMedia::from_id(media_type), tmdb_id.parse().ok())?;
    companion_call(services, |scope| {
        let dismissed = services.discovery.dismissed(scope.account());
        let mut titles = services.companion.related_titles(scope, title)?;
        titles.retain(|title| !dismissed.contains(&title.key()));
        Ok(RelatedTitles { titles })
    })
}

fn title_ref(
    media_type: Option<TitleMedia>,
    tmdb_id: Option<i64>,
) -> Result<TitleRef, ApiResponse> {
    media_type
        .zip(tmdb_id.filter(|id| *id > 0))
        .map(|(media_type, tmdb_id)| TitleRef {
            media_type,
            tmdb_id,
        })
        .ok_or_else(|| ApiResponse::error(400, "that is not a TMDB title"))
}

fn ask(
    services: &Arc<Services>,
    request: &ApiRequest,
    body: Body<'_, Question>,
) -> Result<AskAnswer, ApiResponse> {
    let question = body
        .decode()?
        .checked()
        .map_err(|error| ApiResponse::error(400, error))?;
    let scope = session_scope(services)?;
    let key = services
        .discovery
        .claude_key(scope.account())
        .ok_or_else(|| ApiResponse::error(409, "add your Claude key in Settings first"))?;
    let companion = services.companion.as_ref();
    let taste =
        Taste::read(services, &scope).map_err(|error| scoped_failure(services, &scope, &error))?;
    let (picks, votes) = std::thread::scope(|threads| {
        let votes = threads.spawn(|| recommendations(companion, &scope, taste.seeds()));
        let picks = claude::pick_titles(&key, &question);
        let votes = votes
            .join()
            .ok()
            .and_then(Result::ok)
            .map(|answers| taste::votes(&answers))
            .unwrap_or_default();
        (picks, votes)
    });
    let picks = picks.map_err(claude_failure)?;
    if request.is_cancelled() {
        return Err(ApiResponse::from_api_error(&ApiError::Cancelled));
    }
    let found = confirm_picks(companion, &scope, &picks)
        .map_err(|error| scoped_failure(services, &scope, &error))?;
    Ok(AskAnswer {
        titles: ask::arrange(found, &taste.hidden(), &votes),
    })
}

fn confirm_picks(
    companion: &CompanionSession,
    scope: &SessionScope,
    picks: &[Pick],
) -> Result<Vec<AskTitle>, ApiError> {
    let mut found = Vec::new();
    let mut failure = None;
    for batch in picks.chunks(SEARCH_THREADS) {
        let answers = std::thread::scope(|threads| {
            batch
                .iter()
                .map(|pick| {
                    (
                        pick,
                        threads.spawn(|| companion.find_titles(scope, &pick.title)),
                    )
                })
                .collect::<Vec<_>>()
                .into_iter()
                .filter_map(|(pick, answer)| Some((pick, answer.join().ok()?)))
                .collect::<Vec<_>>()
        });
        for (pick, candidates) in answers {
            match candidates {
                Ok(candidates) => {
                    found.extend(ask::confirmed(pick, candidates).map(|title| AskTitle {
                        title,
                        reason: pick.reason.clone(),
                    }))
                }
                Err(ApiError::AccountChanged) => return Err(ApiError::AccountChanged),
                Err(error) => failure = Some(error),
            }
        }
    }
    match failure {
        Some(error) if found.is_empty() => Err(error),
        _ => Ok(found),
    }
}

fn dismiss(
    services: &Arc<Services>,
    body: Body<'_, DismissBody>,
) -> Result<DismissSaved, ApiResponse> {
    let body = body.decode()?;
    let title = title_ref(Some(body.media_type), Some(body.tmdb_id))?;
    let scope = session_scope(services)?;
    services
        .session
        .commit_if_current(&scope, stale_account_response, |live| {
            services
                .discovery
                .set_dismissed(live, title, body.dismissed)
                .map_err(|error| save_failure(&error))
        })?;
    Ok(DismissSaved {
        dismissed: body.dismissed,
    })
}

fn claude_status(services: &Arc<Services>) -> Result<ClaudeStatus, ApiResponse> {
    let scope = session_scope(services)?;
    Ok(ClaudeStatus {
        configured: services.discovery.claude_key(scope.account()).is_some(),
    })
}

fn save_claude_key(
    services: &Arc<Services>,
    body: Body<'_, ClaudeKeyBody>,
) -> Result<ClaudeStatus, ApiResponse> {
    let key = body.decode()?.key.trim().to_string();
    let scope = session_scope(services)?;
    if !claude::valid_key(&key) {
        return Err(claude_failure(ClaudeError::KeyRejected));
    }
    claude::check_key(&key).map_err(claude_failure)?;
    store_claude_key(services, &scope, Some(key))
}

fn remove_claude_key(services: &Arc<Services>) -> Result<ClaudeStatus, ApiResponse> {
    store_claude_key(services, &session_scope(services)?, None)
}

fn store_claude_key(
    services: &Arc<Services>,
    scope: &SessionScope,
    key: Option<String>,
) -> Result<ClaudeStatus, ApiResponse> {
    let configured = key.is_some();
    services
        .session
        .commit_if_current(scope, stale_account_response, |live| {
            services
                .discovery
                .save_claude_key(live, key)
                .map_err(|error| save_failure(&error))
        })?;
    Ok(ClaudeStatus { configured })
}

fn claude_failure(error: ClaudeError) -> ApiResponse {
    let status = match error {
        ClaudeError::KeyRejected | ClaudeError::NoCredit | ClaudeError::Declined => 400,
        ClaudeError::Busy | ClaudeError::Unavailable => 503,
    };
    ApiResponse::error(status, error.to_string())
}

fn save_failure(error: &std::io::Error) -> ApiResponse {
    tracing::error!("could not save discovery settings: {error}");
    ApiResponse::error(500, "could not save discovery settings")
}
