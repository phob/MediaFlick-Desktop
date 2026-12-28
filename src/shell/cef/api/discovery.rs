use ts_rs::TS;

use crate::app::discoveries::{DiscoveryRunSnapshot, make_initial_discovery};
use crate::companion::CompanionSession;
use crate::discovery::ask::{self, DiscoveryScope, MAX_PROMPTS};
use crate::discovery::brief::DiscoveryBrief;
use crate::discovery::run::RunMode;
use crate::discovery::taste::{self, ForYouRow, HistoryTitle, Seed};
use crate::discovery::{DiscoveryTitle, TitleMedia, TitleRef};
use crate::preferences::{DiscoverySummary, SavedDiscovery};

use super::seerr::companion_call;
use super::*;

const SECONDS_PER_DAY: u64 = 24 * 60 * 60;
const TASTE_PREVIEW_LIMIT: usize = 40;

routes! {
    |services, _request|
    GET ["discovery", "for-you"] -> ForYou = for_you(services),
    GET ["discovery", "related", media_type, tmdb_id] -> RelatedTitles =
        related(services, &percent_decode(media_type), &percent_decode(tmdb_id)),
    GET ["discovery", "taste-preview"] -> TastePreview = taste_preview(services),
    GET ["discovery", "discoveries"] -> DiscoveriesList = list_discoveries(services),
    POST ["discovery", "discoveries"] (body: StartDiscoveryBody) -> DiscoveryDetail =
        start_discovery(services, body),
    GET ["discovery", "discoveries", id] -> DiscoveryDetail =
        get_discovery(services, &percent_decode(id)),
    PATCH ["discovery", "discoveries", id] (body: UpdateDiscoveryBody) -> DiscoveryDetail =
        update_discovery(services, &percent_decode(id), body),
    DELETE ["discovery", "discoveries", id] -> DiscoveryDeleted =
        delete_discovery(services, &percent_decode(id)),
    POST ["discovery", "discoveries", id, "refine"] (body: RefineDiscoveryBody) -> DiscoveryDetail =
        refine_discovery(services, &percent_decode(id), body),
    POST ["discovery", "discoveries", id, "deepen"] -> DiscoveryDetail =
        deepen_discovery(services, &percent_decode(id)),
    POST ["discovery", "discoveries", id, "undo"] -> DiscoveryDetail =
        undo_discovery(services, &percent_decode(id)),
    POST ["discovery", "discoveries", id, "stop"] -> DiscoveryStopped =
        stop_discovery(services, &percent_decode(id)),
    PUT ["discovery", "dismissed"] (body: DismissBody) -> DismissSaved = dismiss(services, body),
}

#[derive(Serialize, TS)]
pub(super) struct ForYou {
    rows: Vec<ForYouRow>,
}

#[derive(Serialize, TS)]
pub(super) struct RelatedTitles {
    titles: Vec<DiscoveryTitle>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct TastePreviewItem {
    title: String,
    year: Option<i64>,
    media_type: TitleMedia,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct TastePreview {
    items: Vec<TastePreviewItem>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct DiscoveriesList {
    items: Vec<DiscoverySummary>,
    active_run: Option<DiscoveryRunSnapshot>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct DiscoveryDetail {
    discovery: SavedDiscovery,
    can_undo: bool,
    active_run: Option<DiscoveryRunSnapshot>,
}

#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct StartDiscoveryBody {
    prompt: String,
    #[serde(default)]
    scope: DiscoveryScope,
    #[serde(default)]
    web_search: Option<bool>,
    #[serde(default)]
    use_taste: bool,
    #[serde(default)]
    seed_title: Option<String>,
}

#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct UpdateDiscoveryBody {
    saved: bool,
}

#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct RefineDiscoveryBody {
    change: String,
    #[serde(default)]
    web_search: Option<bool>,
}

#[derive(Serialize, TS)]
pub(super) struct DiscoveryDeleted {
    deleted: bool,
}

#[derive(Serialize, TS)]
pub(super) struct DiscoveryStopped {
    stopped: bool,
}

#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct DismissBody {
    media_type: TitleMedia,
    tmdb_id: i64,
    dismissed: bool,
}

#[derive(Serialize, TS)]
pub(super) struct DismissSaved {
    dismissed: bool,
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

fn taste_preview(services: &Arc<Services>) -> Result<TastePreview, ApiResponse> {
    let scope = session_scope(services)?;
    let _ = &scope;
    let items = services
        .library
        .taste_shortlist(TASTE_PREVIEW_LIMIT)
        .map_err(|error| ApiResponse::from_api_error(&ApiError::from(error)))?
        .into_iter()
        .map(|(title, year, media_type)| TastePreviewItem {
            title,
            year,
            media_type,
        })
        .collect();
    Ok(TastePreview { items })
}

fn list_discoveries(services: &Arc<Services>) -> Result<DiscoveriesList, ApiResponse> {
    let scope = session_scope(services)?;
    let dismissed = services.discovery.dismissed(scope.account());
    Ok(DiscoveriesList {
        items: services.discoveries.list(scope.account(), &dismissed),
        active_run: services.discovery_runs.any_active_for(scope.account()),
    })
}

fn start_discovery(
    services: &Arc<Services>,
    body: Body<'_, StartDiscoveryBody>,
) -> Result<DiscoveryDetail, ApiResponse> {
    let body = body.decode()?;
    let prompt = ask::check_prompt(&body.prompt).map_err(|error| ApiResponse::error(400, error))?;
    let scope = session_scope(services)?;
    let config = services
        .discovery
        .active_provider_config(scope.account())
        .ok_or_else(|| ApiResponse::error(409, "Set up an AI provider in Settings first."))?;
    let use_web = body.web_search.unwrap_or(config.web_search) && config.kind.supports_web_search();
    let taste = if body.use_taste && body.scope == DiscoveryScope::All {
        services
            .library
            .taste_shortlist(TASTE_PREVIEW_LIMIT)
            .unwrap_or_else(|_| Vec::new())
    } else {
        Vec::new()
    };
    let seed_title = body
        .seed_title
        .map(|value| value.trim().chars().take(120).collect::<String>())
        .filter(|value| !value.is_empty());
    let initial = make_initial_discovery(
        prompt.clone(),
        body.scope,
        use_web,
        !taste.is_empty(),
        seed_title.clone(),
    );
    services
        .session
        .commit_if_current(&scope, stale_account_response, |live| {
            services
                .discoveries
                .upsert(live, initial.clone())
                .map_err(|error| save_failure(&error))
        })?;
    let run_snapshot = services.discovery_runs.start(
        services.clone(),
        scope,
        config,
        initial.clone(),
        RunMode::Fresh {
            prompt,
            seed_title,
            scope: body.scope,
            web_search: use_web,
            taste,
        },
    );
    Ok(DiscoveryDetail {
        can_undo: initial.can_undo(),
        discovery: initial,
        active_run: Some(run_snapshot),
    })
}

fn get_discovery(services: &Arc<Services>, id: &str) -> Result<DiscoveryDetail, ApiResponse> {
    let scope = session_scope(services)?;
    let mut discovery = services
        .discoveries
        .get(scope.account(), id)
        .ok_or_else(|| ApiResponse::error(404, "discovery not found"))?;
    prepare_discovery_for_view(services, scope.account(), &mut discovery);
    let can_undo = discovery.can_undo();
    let active_run = services.discovery_runs.active_for(scope.account(), id);
    Ok(DiscoveryDetail {
        discovery,
        can_undo,
        active_run,
    })
}

fn update_discovery(
    services: &Arc<Services>,
    id: &str,
    body: Body<'_, UpdateDiscoveryBody>,
) -> Result<DiscoveryDetail, ApiResponse> {
    let body = body.decode()?;
    let scope = session_scope(services)?;
    let mut updated = services
        .session
        .commit_if_current(&scope, stale_account_response, |live| {
            services
                .discoveries
                .set_saved(live, id, body.saved)
                .map_err(|error| save_failure(&error))
        })?
        .ok_or_else(|| ApiResponse::error(404, "discovery not found"))?;
    prepare_discovery_for_view(services, scope.account(), &mut updated);
    let can_undo = updated.can_undo();
    let active_run = services.discovery_runs.active_for(scope.account(), id);
    Ok(DiscoveryDetail {
        discovery: updated,
        can_undo,
        active_run,
    })
}

fn delete_discovery(services: &Arc<Services>, id: &str) -> Result<DiscoveryDeleted, ApiResponse> {
    let scope = session_scope(services)?;
    services.discovery_runs.detach(scope.account(), id);
    let deleted = services
        .session
        .commit_if_current(&scope, stale_account_response, |live| {
            services
                .discoveries
                .delete(live, id)
                .map_err(|error| save_failure(&error))
        })?;
    Ok(DiscoveryDeleted { deleted })
}

fn refine_discovery(
    services: &Arc<Services>,
    id: &str,
    body: Body<'_, RefineDiscoveryBody>,
) -> Result<DiscoveryDetail, ApiResponse> {
    let body = body.decode()?;
    let change = ask::check_prompt(&body.change).map_err(|error| ApiResponse::error(400, error))?;
    let scope = session_scope(services)?;
    let config = services
        .discovery
        .active_provider_config(scope.account())
        .ok_or_else(|| ApiResponse::error(409, "Set up an AI provider in Settings first."))?;
    let mut existing = services
        .discoveries
        .get(scope.account(), id)
        .ok_or_else(|| ApiResponse::error(404, "discovery not found"))?;
    if existing.prompts.len() >= MAX_PROMPTS {
        return Err(ApiResponse::error(
            400,
            "too many refinements on one discovery",
        ));
    }
    let prior_prompts = existing.prompts.clone();
    let dismissed = services.discovery.dismissed(scope.account());
    let prior_titles = existing
        .titles
        .iter()
        .filter(|item| !dismissed.contains(&item.title.key()))
        .cloned()
        .collect::<Vec<_>>();
    let brief = existing.brief.clone();
    let discovery_scope = existing.scope;
    existing.previous_revision = Some(existing.snapshot_revision());
    existing.prompts.push(change.clone());
    existing.run_revision = existing.run_revision.saturating_add(1);
    existing.updated_at = crate::app::clock::since_epoch().as_secs();
    services
        .session
        .commit_if_current(&scope, stale_account_response, |live| {
            services
                .discoveries
                .upsert(live, existing.clone())
                .map_err(|error| save_failure(&error))
        })?;
    let use_web = discovery_scope == DiscoveryScope::All
        && body.web_search.unwrap_or(existing.used_web_search)
        && config.kind.supports_web_search();
    let mut visible = existing.clone();
    prepare_discovery_for_view(services, scope.account(), &mut visible);
    let run_snapshot = services.discovery_runs.start(
        services.clone(),
        scope,
        config,
        existing,
        RunMode::Refine {
            scope: discovery_scope,
            prompts: prior_prompts,
            change,
            current: prior_titles,
            brief,
            web_search: use_web,
        },
    );
    Ok(DiscoveryDetail {
        can_undo: visible.can_undo(),
        discovery: visible,
        active_run: Some(run_snapshot),
    })
}

fn deepen_discovery(services: &Arc<Services>, id: &str) -> Result<DiscoveryDetail, ApiResponse> {
    let scope = session_scope(services)?;
    let config = services
        .discovery
        .active_provider_config(scope.account())
        .ok_or_else(|| ApiResponse::error(409, "Set up an AI provider in Settings first."))?;
    let existing = services
        .discoveries
        .get(scope.account(), id)
        .ok_or_else(|| ApiResponse::error(404, "discovery not found"))?;
    if existing.scope == DiscoveryScope::Library {
        return Err(ApiResponse::error(
            400,
            "cannot expand a library discovery from Seerr",
        ));
    }
    let prompts = if existing.prompts.is_empty() {
        vec![existing.name.clone()]
    } else {
        existing.prompts.clone()
    };
    let primary = prompts
        .first()
        .map_or(existing.name.as_str(), String::as_str);
    let brief = existing
        .brief
        .clone()
        .unwrap_or_else(|| DiscoveryBrief::default().normalized(primary));
    let current = existing.titles.clone();
    let mut visible = existing.clone();
    prepare_discovery_for_view(services, scope.account(), &mut visible);
    let run_snapshot = services.discovery_runs.start(
        services.clone(),
        scope,
        config,
        existing,
        RunMode::Deepen {
            prompts,
            brief,
            current,
        },
    );
    Ok(DiscoveryDetail {
        can_undo: visible.can_undo(),
        discovery: visible,
        active_run: Some(run_snapshot),
    })
}

fn undo_discovery(services: &Arc<Services>, id: &str) -> Result<DiscoveryDetail, ApiResponse> {
    let scope = session_scope(services)?;
    services.discovery_runs.detach(scope.account(), id);
    let mut restored = services
        .session
        .commit_if_current(&scope, stale_account_response, |live| {
            services
                .discoveries
                .undo_refinement(live, id)
                .map_err(|error| save_failure(&error))
        })?
        .ok_or_else(|| ApiResponse::error(404, "nothing to undo"))?;
    prepare_discovery_for_view(services, scope.account(), &mut restored);
    Ok(DiscoveryDetail {
        can_undo: restored.can_undo(),
        discovery: restored,
        active_run: None,
    })
}

fn stop_discovery(services: &Arc<Services>, id: &str) -> Result<DiscoveryStopped, ApiResponse> {
    let scope = session_scope(services)?;
    Ok(DiscoveryStopped {
        stopped: services.discovery_runs.stop(scope.account(), id),
    })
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

fn prepare_discovery_for_view(
    services: &Services,
    account: &AccountKey,
    discovery: &mut SavedDiscovery,
) {
    let dismissed = services.discovery.dismissed(account);
    discovery
        .titles
        .retain(|item| !dismissed.contains(&item.title.key()));
    let _ = services
        .library
        .rejoin_discovery_titles(&mut discovery.titles);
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

fn save_failure(error: &std::io::Error) -> ApiResponse {
    tracing::error!("could not save discovery settings: {error}");
    ApiResponse::error(500, "could not save discovery settings")
}
