use std::collections::BTreeSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::{Value, json};

use super::features::MINIMUM_COMPANION;
use super::{CompanionFeature, CompanionSession};
use crate::app::services::test_support::TestServices;
use crate::collections::franchises::{FranchiseMembership, FranchiseSnapshot};
use crate::collections::matching::ResolvedIdentityMapping;
use crate::discovery::{TitleMedia, TitleRef};
use crate::jellyfin::session::SessionScope;
use crate::jellyfin::version::ServerVersion;
use crate::seerr::{DiscoverKind, DiscoverOptions, NewRequest, RequestProfileSelection};

const SOURCES_BY_SERVICE: &str = "sources";
const REQUESTS: &str = include_str!("../../companion/requests.json");

#[derive(Deserialize)]
struct Recording {
    version: String,
    answers: Vec<Exchange>,
}

#[derive(Clone, Deserialize)]
struct Exchange {
    method: String,
    path: String,
    #[serde(default)]
    body: Option<Value>,
    #[serde(default)]
    retired: bool,
    #[serde(default)]
    answer: Value,
}

impl Exchange {
    fn id(&self) -> String {
        let body = self.body.as_ref().map(Value::to_string).unwrap_or_default();
        format!("{} {} {body}", self.method, self.path)
    }
}

fn recordings() -> Vec<Recording> {
    let oldest = ServerVersion::parse(MINIMUM_COMPANION).expect("minimum");
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("companion/answers");
    std::fs::read_dir(folder)
        .expect("companion/answers")
        .map(|entry| std::fs::read_to_string(entry.expect("entry").path()).expect("recording"))
        .map(|text| serde_json::from_str::<Recording>(&text).expect("recording"))
        .filter(|found| {
            let (release, _) = found.version.rsplit_once('.').expect("four parts");
            ServerVersion::parse(release).expect("version") >= oldest
        })
        .collect()
}

#[derive(Default)]
struct Asked {
    known: BTreeSet<String>,
    unknown: Vec<String>,
}

fn replay(listener: TcpListener, answers: Vec<Exchange>) -> Arc<Mutex<Asked>> {
    let asked = Arc::new(Mutex::new(Asked::default()));
    let seen = asked.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.expect("request");
            let request = read(&mut stream);
            let id = request.id();
            let found = answers.iter().find(|answer| answer.id() == id);
            let mut seen = seen.lock().expect("asked");
            let (status, kind, body) = match found {
                Some(found) => {
                    seen.known.insert(id);
                    let (kind, body) = recorded_body(&found.answer);
                    ("200 OK", kind, body)
                }
                None => {
                    seen.unknown.push(id);
                    (
                        "501 Not Recorded",
                        "application/json".to_string(),
                        b"{}".to_vec(),
                    )
                }
            };
            drop(seen);
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(&[head.as_bytes(), &body].concat());
        }
    });
    asked
}

fn recorded_body(answer: &Value) -> (String, Vec<u8>) {
    match (answer["contentType"].as_str(), answer["base64"].as_str()) {
        (Some(kind), Some(data)) => (kind.to_string(), data.as_bytes().to_vec()),
        _ => (
            "application/json".to_string(),
            answer.to_string().into_bytes(),
        ),
    }
}

fn read(stream: &mut TcpStream) -> Exchange {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).expect("request line");
    let mut words = line.split(' ');
    let (method, path) = (
        words.next().expect("method").to_string(),
        words.next().expect("path").to_string(),
    );
    let mut length = 0;
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).expect("header");
        if header == "\r\n" || header.is_empty() {
            break;
        }
        if let Some(value) = header.to_ascii_lowercase().strip_prefix("content-length:") {
            length = value.trim().parse().expect("length");
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).expect("body");
    Exchange {
        method,
        path,
        body: (length > 0).then(|| serde_json::from_slice(&body).expect("json body")),
        retired: false,
        answer: Value::Null,
    }
}

struct App {
    fixture: TestServices,
    scope: SessionScope,
}

struct Use {
    feature: CompanionFeature,
    shows: &'static str,
    outcome: Result<Value, String>,
}

impl App {
    fn at(listener: &TcpListener) -> Self {
        let url = format!("http://{}", listener.local_addr().expect("address"));
        let fixture = TestServices::signed_in(&url);
        let scope = fixture.services.session.scope().expect("scope");
        Self { fixture, scope }
    }

    fn companion(&self) -> &CompanionSession {
        &self.fixture.services.companion
    }

    fn uses(&self) -> Vec<Use> {
        let mut uses = self.discovery();
        uses.extend(self.titles_and_requests());
        uses.extend(self.living_and_ratings());
        uses.extend(self.collections());
        uses
    }

    fn when<T: serde::Serialize, E: std::fmt::Display>(
        &self,
        feature: CompanionFeature,
        shows: &'static str,
        ask: impl FnOnce(&CompanionSession, &SessionScope) -> Result<T, E>,
    ) -> Option<Use> {
        self.companion().supports(feature).then(|| Use {
            feature,
            shows,
            outcome: ask(self.companion(), &self.scope)
                .map(|value| serde_json::to_value(value).expect("json"))
                .map_err(|error| error.to_string()),
        })
    }

    fn discover(
        &self,
        feature: CompanionFeature,
        shows: &'static str,
        kind: DiscoverKind,
        options: &[(&str, &str)],
    ) -> Option<Use> {
        let options = DiscoverOptions::from_query(|name| {
            options
                .iter()
                .find(|(option, _)| *option == name)
                .map(|(_, value)| (*value).to_string())
        })
        .expect("options");
        self.when(feature, shows, |companion, scope| {
            companion.seerr_discover(scope, kind, 1, &options)
        })
    }

    fn discovery(&self) -> Vec<Use> {
        use CompanionFeature as F;
        [
            self.when(F::Seerr, "\"linked\":true", |companion, scope| {
                companion.seerr_status(scope)
            }),
            self.when(F::Seerr, "The Matrix Reloaded", |companion, scope| {
                companion.seerr_search(scope, "matrix", 1)
            }),
            self.discover(
                F::Seerr,
                "Breaking Bad",
                DiscoverKind::Trending,
                &[("mediaType", "all"), ("timeWindow", "week")],
            ),
            self.discover(
                F::SeerrDiscoveryV2,
                "The Matrix",
                DiscoverKind::Movies,
                &[
                    ("genre", "28"),
                    ("decade", "1990"),
                    ("sort", "newest"),
                    ("minRating", "7"),
                ],
            ),
            self.discover(
                F::SeerrDiscoveryV4,
                "Breaking Bad",
                DiscoverKind::Tv,
                &[("sort", "rating")],
            ),
            self.discover(F::Seerr, "The Matrix", DiscoverKind::UpcomingMovies, &[]),
            self.discover(F::Seerr, "Breaking Bad", DiscoverKind::UpcomingTv, &[]),
            self.discover(
                F::SeerrDiscoveryV5,
                "The Matrix",
                DiscoverKind::Movies,
                &[("studio", "79")],
            ),
            self.discover(
                F::SeerrDiscoveryV5,
                "Breaking Bad",
                DiscoverKind::Tv,
                &[("network", "174")],
            ),
            self.when(F::SeerrDiscoveryV5, "Village", |companion, scope| {
                companion.seerr_companies(scope, "village", 1)
            }),
            self.when(F::SeerrDiscoveryV5, "Netflix", |companion, scope| {
                companion.seerr_networks(scope)
            }),
            self.discover(
                F::SeerrDiscoveryV6,
                "The Matrix",
                DiscoverKind::Movies,
                &[("keyword", "9715")],
            ),
            self.when(F::SeerrDiscoveryV6, "The Matrix", |companion, scope| {
                let title = TitleRef {
                    media_type: TitleMedia::Movie,
                    tmdb_id: 603,
                };
                companion.related_titles(scope, title)
            }),
        ]
        .into_iter()
        .flatten()
        .collect()
    }

    fn titles_and_requests(&self) -> Vec<Use> {
        use CompanionFeature as F;
        let request = |tmdb_id, seasons, future_seasons, profile| NewRequest {
            media_type: if seasons == [0; 0] { "movie" } else { "tv" },
            tmdb_id,
            seasons: (seasons != [0; 0]).then_some(seasons),
            future_seasons,
            is_4k: false,
            profile,
        };
        let profile = RequestProfileSelection {
            server_id: 0,
            profile_id: 4,
        };
        [
            self.when(F::Seerr, "Action", |companion, scope| {
                companion.seerr_genres(scope, "movie")
            }),
            self.when(F::Seerr, "Action", |companion, scope| {
                companion.seerr_genres(scope, "tv")
            }),
            self.when(F::Seerr, "Keanu Reeves", |companion, scope| {
                companion.seerr_media(scope, "movie", 604)
            }),
            self.when(F::Seerr, "Season 2", |companion, scope| {
                companion.seerr_media(scope, "tv", 1396)
            }),
            self.when(F::SeerrPersonDiscovery, "The Matrix", |companion, scope| {
                companion.seerr_person_credits(scope, 6384)
            }),
            self.when(F::SeerrRequestProfiles, "HD-1080p", |companion, scope| {
                companion.seerr_request_options(scope, "movie", false)
            }),
            self.when(F::Seerr, "pending", |companion, scope| {
                companion.seerr_create_request(scope, request(604, &[], None, None))
            }),
            self.when(F::SeerrRequestProfiles, "pending", |companion, scope| {
                companion.seerr_create_request(scope, request(604, &[], None, Some(profile)))
            }),
            self.when(F::SeerrFutureSeasonsV1, "pending", |companion, scope| {
                companion.seerr_create_request(scope, request(1396, &[2], Some(true), None))
            }),
            self.when(F::Seerr, "pending", |companion, scope| {
                companion.seerr_requests(scope, 20, 0, "all")
            }),
            self.when(F::Seerr, "null", |companion, scope| {
                companion.seerr_cancel_request(scope, 41)
            }),
        ]
        .into_iter()
        .flatten()
        .collect()
    }

    fn living_and_ratings(&self) -> Vec<Use> {
        use CompanionFeature as F;
        [
            self.when(F::Calendar, "Fourth", |companion, scope| {
                companion.calendar(scope, "2000-01-01", "2100-01-01")
            }),
            self.when(F::LivingLibraryV1, "Bluray-1080p", |companion, scope| {
                companion.living_arrivals(scope)
            }),
            self.when(F::LivingLibraryV1, "Episode 3", |companion, scope| {
                companion.living_series(scope, Some(81189), Some(1396))
            }),
            self.when(F::LivingLibraryV1, "2026-06-01", |companion, scope| {
                companion.living_movie(scope, 603)
            }),
            self.when(F::LivingSeriesStatusesV1, "items", |companion, scope| {
                companion.living_series_statuses(scope)
            }),
            self.when(F::RatingsV1, "8.7", |_, _| {
                let titles = ["tmdb:movie:603", "tmdb:tv:1396"].map(str::to_string);
                self.fixture
                    .services
                    .ratings
                    .batch(&titles, None)
                    .map_err(|_| "no ratings".to_string())
            }),
        ]
        .into_iter()
        .flatten()
        .collect()
    }

    fn collections(&self) -> Vec<Use> {
        use CompanionFeature as F;
        const COLLECTIONS: F = F::CollectionExperienceV1;
        let wanted = |source: Value, owned: &[u64]| {
            json!({
                "source": source, "mediaType": "movie",
                "limit": {"kind": "maximum", "count": 50}, "ownedTmdbIds": owned,
            })
        };
        [
            self.when(COLLECTIONS, "The Matrix", |companion, scope| {
                let trending = json!({"kind": "tmdbDiscover", "parameters": {"feed": "trending", "window": "week"}});
                companion.preview_collection(scope, &wanted(trending, &[]))
            }),
            self.when(COLLECTIONS, "The Matrix Reloaded", |companion, scope| {
                let exact = json!({"kind": "tmdbCollection", "collectionId": 2344, "includeUnreleased": false});
                companion.refresh_collection(scope, &wanted(exact, &[603]))
            }),
            self.when(COLLECTIONS, "12345", |companion, scope| {
                let list = json!({"kind": "mdbListPublicList", "listId": "12345"});
                companion.refresh_collection(scope, &wanted(list, &[]))
            }),
            self.when(COLLECTIONS, "E2E list", |companion, scope| {
                companion.search_public_lists(scope, "e2e")
            }),
            self.when(COLLECTIONS, "E2E list", |companion, scope| {
                companion.validate_public_list(scope, "12345")
            }),
            self.when(COLLECTIONS, "603", |companion, scope| {
                let items = json!([{"mediaType": "movie", "imdbId": "tt0133093", "tvdbId": null}]);
                let value = companion
                    .resolve_collection_identities(scope, &items)
                    .map_err(|error| error.to_string())?;
                serde_json::from_value::<Vec<ResolvedIdentityMapping>>(value["mappings"].clone())
                    .map(|mappings| mappings.iter().map(|mapping| mapping.tmdb_id).collect::<Vec<_>>())
                    .map_err(|error| error.to_string())
            }),
            self.when(COLLECTIONS, "image/png", |companion, scope| {
                companion.collection_artwork(scope, "w342", "/poster-e2e.png")
            }),
            self.when(F::FranchiseMembershipsV1, "The Matrix Reloaded", |companion, scope| {
                let value = companion
                    .resolve_franchises(scope, &[603], &[2344])
                    .map_err(|error| error.to_string())?;
                serde_json::from_value::<Vec<FranchiseMembership>>(value["memberships"].clone())
                    .and_then(|_| serde_json::from_value::<Vec<FranchiseSnapshot>>(value["franchises"].clone()))
                    .map_err(|error| error.to_string())
            }),
        ]
        .into_iter()
        .flatten()
        .collect()
    }
}

fn read_all(recording: &Recording, answers: Vec<Exchange>) -> (Vec<Use>, Arc<Mutex<Asked>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
    let app = App::at(&listener);
    let asked = replay(listener, answers);
    let info = app.companion().probe(true).expect("info").expect("info");
    assert!(info.is_compatible(), "{} is supported", recording.version);
    (app.uses(), asked)
}

fn broken(uses: &[Use]) -> Vec<String> {
    uses.iter()
        .filter_map(|used| match &used.outcome {
            Ok(value) if value.to_string().contains(used.shows) => None,
            Ok(value) => Some(format!("{:?} lost {:?}: {value}", used.feature, used.shows)),
            Err(error) => Some(format!("{:?}: {error}", used.feature)),
        })
        .collect()
}

#[test]
fn every_supported_companion_answers_what_this_app_asks() {
    let requests = serde_json::from_str::<Vec<Exchange>>(REQUESTS).expect("requests");
    let retired = requests
        .iter()
        .filter(|request| request.retired)
        .map(Exchange::id)
        .collect::<BTreeSet<_>>();
    let recordings = recordings();
    assert!(!recordings.is_empty());
    for recording in recordings {
        let version = &recording.version;
        let (uses, asked) = read_all(&recording, recording.answers.clone());
        let asked = asked.lock().expect("asked");
        assert_eq!(
            asked.unknown, [""; 0],
            "Companion {version} was never asked this. A changed request needs a new feature, or its form in companion/requests.json"
        );
        assert_eq!(broken(&uses), [""; 0], "Companion {version}");
        let unused = recording
            .answers
            .iter()
            .map(Exchange::id)
            .filter(|id| !asked.known.contains(id) && !retired.contains(id))
            .collect::<Vec<_>>();
        assert_eq!(
            unused, [""; 0],
            "this app no longer asks Companion {version} for these; mark them retired"
        );
    }
}

#[test]
fn a_newer_companion_may_add_fields_to_every_answer() {
    fn extended(value: &Value) -> Value {
        match value {
            Value::Array(entries) => entries.iter().map(extended).collect(),
            Value::Object(fields) => {
                let mut fields = fields
                    .iter()
                    .map(|(name, value)| match name.as_str() {
                        SOURCES_BY_SERVICE => (name.clone(), value.clone()),
                        _ => (name.clone(), extended(value)),
                    })
                    .collect::<serde_json::Map<_, _>>();
                fields.insert("addedLater".to_string(), json!({"by": "Companion 9.0.0"}));
                Value::Object(fields)
            }
            other => other.clone(),
        }
    }
    for recording in recordings() {
        let answers = recording
            .answers
            .iter()
            .map(|exchange| Exchange {
                answer: match exchange.path.as_str() {
                    "/MediaFlick/info" => exchange.answer.clone(),
                    _ => extended(&exchange.answer),
                },
                ..exchange.clone()
            })
            .collect();
        let (uses, _) = read_all(&recording, answers);
        assert_eq!(broken(&uses), [""; 0], "Companion {}", recording.version);
    }
}
