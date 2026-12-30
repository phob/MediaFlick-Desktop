use std::collections::HashSet;

use serde_json::json;

use super::{ItemQuery, Library, WatchFilter};
use crate::library::civil_from_days;
use crate::library::test_support::{dto, seeded};
use crate::library::{
    CatalogKind, Facet, ItemSort, KindFilter, current_release_decade, release_decade_from_id,
};

#[test]
fn search_matches_genres_by_prefix() {
    let library = seeded();
    let by_genre = library
        .query(&ItemQuery {
            search: Some("acti".to_string()),
            limit: 10,
            ..Default::default()
        })
        .expect("query");
    assert_eq!(by_genre.total, 1);
    assert_eq!(by_genre.items[0].id, "m1");
}

#[test]
fn release_decade_is_bounded_and_composes_with_every_library_filter() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(&crate::jellyfin::session::Live::for_test(), &[
            dto(
                r#"{"Id":"previous","Name":"Previous Decade","Type":"Movie","ProductionYear":1989,
                "Genres":["Action"],"UserData":{"Played":false,"IsFavorite":true}}"#,
            ),
            dto(
                r#"{"Id":"start","Name":"Decade Start","Type":"Movie","ProductionYear":1990,
                "Genres":["Action"],"UserData":{"Played":false,"IsFavorite":true}}"#,
            ),
            dto(
                r#"{"Id":"end","Name":"Decade End","Type":"Movie","ProductionYear":1999,
                "Genres":["Action"],"UserData":{"Played":false,"IsFavorite":true}}"#,
            ),
            dto(
                r#"{"Id":"next","Name":"Next Decade","Type":"Movie","ProductionYear":2000,
                "Genres":["Action"],"UserData":{"Played":false,"IsFavorite":true}}"#,
            ),
            dto(
                r#"{"Id":"watched","Name":"Watched","Type":"Movie","ProductionYear":1995,
                "Genres":["Action"],"UserData":{"Played":true,"IsFavorite":true}}"#,
            ),
            dto(
                r#"{"Id":"drama","Name":"Drama","Type":"Movie","ProductionYear":1995,
                "Genres":["Drama"],"UserData":{"Played":false,"IsFavorite":true}}"#,
            ),
            dto(
                r#"{"Id":"not-listed","Name":"Not Listed","Type":"Movie","ProductionYear":1995,
                "Genres":["Action"],"UserData":{"Played":false,"IsFavorite":false}}"#,
            ),
            dto(r#"{"Id":"unknown","Name":"Unknown Year","Type":"Movie",
                "Genres":["Action"],"UserData":{"Played":false,"IsFavorite":true}}"#),
        ])
        .expect("seed");

    let page = library
        .query(&ItemQuery {
            kinds: KindFilter::one(CatalogKind::Movie),
            genre: Some("Action".to_string()),
            release_decade: Some(1990),
            watched: Some(WatchFilter::Unwatched),
            favorite: Some(true),
            limit: 1,
            ..Default::default()
        })
        .expect("combined filters");
    assert_eq!(page.total, 2);
    assert_eq!(page.items.len(), 1);

    let all = library
        .query(&ItemQuery {
            kinds: KindFilter::one(CatalogKind::Movie),
            genre: Some("Action".to_string()),
            release_decade: Some(1990),
            watched: Some(WatchFilter::Unwatched),
            favorite: Some(true),
            limit: 10,
            ..Default::default()
        })
        .expect("all combined filters");
    assert_eq!(
        all.items
            .iter()
            .map(|item| item.id.as_str())
            .collect::<HashSet<_>>(),
        HashSet::from(["start", "end"])
    );
}

#[test]
fn movie_and_series_decades_use_release_and_first_air_years() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[
                dto(r#"{"Id":"movie","Name":"Film","Type":"Movie","ProductionYear":1999}"#),
                dto(r#"{"Id":"series","Name":"Show","Type":"Series",
                "PremiereDate":"2017-02-15T00:00:00.0000000Z"}"#),
            ],
        )
        .expect("seed");

    let movies = library
        .query(&ItemQuery {
            kinds: KindFilter::one(CatalogKind::Movie),
            release_decade: Some(1990),
            limit: 10,
            ..Default::default()
        })
        .expect("movies");
    let series = library
        .query(&ItemQuery {
            kinds: KindFilter::one(CatalogKind::Series),
            release_decade: Some(2010),
            limit: 10,
            ..Default::default()
        })
        .expect("series");

    assert_eq!(movies.items[0].id, "movie");
    assert_eq!(series.items[0].id, "series");
    assert_eq!(series.items[0].year, Some(2017));
}

#[test]
fn release_decade_ids_are_standard_and_not_in_the_future() {
    let current = current_release_decade();
    assert_eq!(release_decade_from_id("1900"), Some(1900));
    assert_eq!(release_decade_from_id(&current.to_string()), Some(current));
    assert_eq!(release_decade_from_id("1995"), None);
    assert_eq!(release_decade_from_id("1890"), None);
    assert_eq!(release_decade_from_id(&(current + 10).to_string()), None);
}

#[test]
fn titles_without_a_server_sort_name_sort_by_their_name() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[
                dto(r#"{"Id":"gamma","Name":"gamma","Type":"Movie"}"#),
                dto(r#"{"Id":"beta","Name":"Beta","Type":"Movie"}"#),
                dto(r#"{"Id":"alpha","Name":"Alpha","Type":"Movie","SortName":"alpha"}"#),
            ],
        )
        .expect("seed");

    let ids = library
        .query(&ItemQuery {
            kinds: KindFilter::one(CatalogKind::Movie),
            sort: ItemSort::Name,
            limit: 10,
            ..Default::default()
        })
        .expect("query")
        .items
        .into_iter()
        .map(|item| item.id)
        .collect::<Vec<_>>();
    assert_eq!(ids, ["alpha", "beta", "gamma"]);
}

#[test]
fn continue_watching_lists_partially_played_items() {
    let rows = seeded().continue_watching(10).expect("rows");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "m1");
    assert_eq!(rows[0].position_ticks, 600_000_000i64);
}

#[test]
fn recently_added_episodes_keep_the_newest_episode_of_each_series() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[
                dto(
                    r#"{"Id":"sev-1","Name":"One","Type":"Episode","SeriesId":"sev",
                "IndexNumber":1,"ParentIndexNumber":1,"DateCreated":"2024-01-01"}"#,
                ),
                dto(
                    r#"{"Id":"silo-1","Name":"One","Type":"Episode","SeriesId":"silo",
                "IndexNumber":1,"ParentIndexNumber":1,"DateCreated":"2024-02-01"}"#,
                ),
                dto(
                    r#"{"Id":"sev-2","Name":"Two","Type":"Episode","SeriesId":"sev",
                "IndexNumber":2,"ParentIndexNumber":1,"DateCreated":"2024-03-01"}"#,
                ),
                dto(
                    r#"{"Id":"andor-1","Name":"One","Type":"Episode","SeriesId":"andor",
                "IndexNumber":1,"ParentIndexNumber":1,"DateCreated":"2023-12-01"}"#,
                ),
                dto(r#"{"Id":"movie","Name":"Film","Type":"Movie","DateCreated":"2024-04-01"}"#),
            ],
        )
        .expect("seed");

    let ids = |limit| {
        library
            .recently_added_episodes(limit, false)
            .expect("rows")
            .iter()
            .map(|row| row.id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(10), ["sev-2", "silo-1", "andor-1"]);
    assert_eq!(ids(2), ["sev-2", "silo-1"]);
}

#[test]
fn recently_added_episodes_without_watched_ones_fall_back_to_the_newest_unwatched() {
    let library = Library::open_in_memory().expect("library");
    let episode = |id: &str, series: &str, created: &str, user_data: &str| {
        dto(&format!(
            r#"{{"Id":"{id}","Name":"{id}","Type":"Episode","SeriesId":"{series}",
                "DateCreated":"{created}"{user_data}}}"#
        ))
    };
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[
                episode(
                    "seen",
                    "sev",
                    "2024-05-01",
                    r#","UserData":{"Played":true}"#,
                ),
                episode(
                    "unseen",
                    "sev",
                    "2024-02-01",
                    r#","UserData":{"Played":false}"#,
                ),
                episode(
                    "finished",
                    "silo",
                    "2024-04-01",
                    r#","UserData":{"Played":true}"#,
                ),
                episode(
                    "started",
                    "andor",
                    "2024-03-01",
                    r#","UserData":{"Played":false,"PlaybackPositionTicks":600000000}"#,
                ),
                episode("untouched", "dark", "2024-01-01", ""),
            ],
        )
        .expect("seed");

    let ids = |limit| {
        library
            .recently_added_episodes(limit, true)
            .expect("rows")
            .iter()
            .map(|row| row.id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(10), ["started", "unseen", "untouched"]);
    assert_eq!(ids(2), ["started", "unseen"]);
}

#[test]
fn children_returns_episodes_of_a_season_in_order() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[
                dto(
                    r#"{"Id":"e2","Name":"A Second","Type":"Episode","SeriesId":"s1",
                    "ParentId":"season1","SeasonId":"season1",
                    "IndexNumber":2,"ParentIndexNumber":1}"#,
                ),
                dto(
                    r#"{"Id":"e1","Name":"Z First","Type":"Episode","SeriesId":"s1",
                    "ParentId":"season1","SeasonId":"season1",
                    "IndexNumber":1,"ParentIndexNumber":1}"#,
                ),
            ],
        )
        .expect("seed");

    let ids = library
        .children("season1")
        .expect("children")
        .into_iter()
        .map(|row| row.id)
        .collect::<Vec<_>>();
    assert_eq!(ids, ["e1", "e2"]);
}

#[test]
fn next_episode_follows_broadcast_order() {
    let library = seeded();
    let next = library.next_episode("e1").expect("next").expect("episode");
    assert_eq!(next.id, "e2");
    assert!(library.next_episode("e2").expect("next").is_none());
}

#[test]
fn item_detail_includes_genres_and_provider_ids() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[dto(r#"{"Id":"m1","Name":"The Matrix","Type":"Movie",
                "OriginalTitle":"Matrix","Genres":["Action"],
                "ProviderIds":{"Tmdb":"603"}}"#)],
        )
        .expect("seed");
    let detail = library.item("m1").expect("query").expect("item");
    assert_eq!(detail.genres[0], "Action");
    assert_eq!(detail.original_title.as_deref(), Some("Matrix"));
    assert_eq!(detail.provider_ids.tmdb.as_deref(), Some("603"));
    assert!(library.item("missing").expect("query").is_none());

    let wire = serde_json::to_value(&detail).expect("detail json");
    assert_eq!(wire["id"], "m1");
    assert_eq!(wire["kind"], "Movie");
    assert_eq!(wire["played"], false);
    assert_eq!(wire["genres"], json!(["Action"]));
    assert_eq!(
        wire["providerIds"],
        json!({ "tmdb": "603", "imdb": null, "tvdb": null })
    );
    assert!(wire.get("summary").is_none());
}

#[test]
fn series_status_reaches_cards_and_the_detail_page() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[
                dto(
                    r#"{"Id":"s1","Name":"Severance","Type":"Series","Status":"Continuing",
                    "DateCreated":"2024-02-02","ProviderIds":{"Tvdb":"371980"}}"#,
                ),
                dto(r#"{"Id":"s2","Name":"Chernobyl","Type":"Series","Status":"Ended"}"#),
                dto(r#"{"Id":"s3","Name":"Untracked","Type":"Series"}"#),
            ],
        )
        .expect("seed");

    let page = library
        .query(&ItemQuery {
            kinds: KindFilter::one(CatalogKind::Series),
            limit: 10,
            ..Default::default()
        })
        .expect("series page");
    let cards = serde_json::to_value(&page.items).expect("card json");
    let statuses = cards
        .as_array()
        .expect("cards")
        .iter()
        .map(|card| (card["name"].as_str(), card["seriesStatus"].as_str()))
        .collect::<Vec<_>>();
    assert_eq!(
        statuses,
        [
            (Some("Chernobyl"), Some("Ended")),
            (Some("Severance"), Some("Continuing")),
            (Some("Untracked"), None),
        ]
    );

    let detail = library.item("s1").expect("query").expect("series");
    let wire = serde_json::to_value(&detail).expect("detail json");
    assert_eq!(wire["seriesStatus"], "Continuing");
    assert_eq!(wire["providerIds"]["tvdb"], "371980");
    assert_eq!(wire["dateCreated"], "2024-02-02");
}

#[test]
fn series_status_comes_straight_from_a_live_server_item() {
    let series = crate::library::ItemSummary::from_dto(&dto(
        r#"{"Id":"s1","Name":"Severance","Type":"Series","Status":"Continuing"}"#,
    ));
    assert_eq!(series.series_status.as_deref(), Some("Continuing"));
}

#[test]
fn genre_lookups_follow_items_through_updates() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[
                dto(r#"{"Id":"a","Name":"A","Type":"Movie","Genres":["drama","Action",""]}"#),
                dto(r#"{"Id":"b","Name":"B","Type":"Series","Genres":["Action"]}"#),
            ],
        )
        .expect("seed");
    assert_eq!(
        library.facet_values(Facet::Genre, None).expect("genres"),
        vec!["Action", "drama"],
        "ordered case-insensitively, without empty names"
    );

    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[dto(
                r#"{"Id":"a","Name":"A","Type":"Movie","Genres":["Comedy"]}"#,
            )],
        )
        .expect("retag");
    assert_eq!(
        library.facet_values(Facet::Genre, None).expect("genres"),
        vec!["Action", "Comedy"]
    );
    let action = library
        .query(&ItemQuery {
            genre: Some("Action".to_string()),
            limit: 10,
            ..Default::default()
        })
        .expect("action");
    assert_eq!(action.total, 1);
    assert_eq!(action.items[0].id, "b");

    library
        .forget(&crate::jellyfin::session::Live::for_test(), "b")
        .expect("forget");
    assert_eq!(
        library.facet_values(Facet::Genre, None).expect("genres"),
        vec!["Comedy"]
    );
}

#[test]
fn typed_search_is_an_all_words_prefix_match_that_ignores_fts_syntax() {
    let library = seeded();
    let search = |text: &str| {
        library.query(&ItemQuery {
            search: Some(text.to_string()),
            limit: 10,
            ..Default::default()
        })
    };

    let matrix = search(r#"matr" -"#).expect("punctuation is not a syntax error");
    assert_eq!(matrix.total, 1);
    assert_eq!(matrix.items[0].id, "m1");
    assert_eq!(search("matrix OR arrival").expect("operator word").total, 0);
    assert_eq!(search("the arriv").expect("two words").total, 0);
}

#[test]
fn search_follows_renamed_and_removed_items() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[dto(r#"{"Id":"a","Name":"The Matrix","Type":"Movie"}"#)],
        )
        .expect("seed");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[dto(r#"{"Id":"a","Name":"Reloaded","Type":"Movie"}"#)],
        )
        .expect("rename");
    let total = |text: &str| {
        library
            .query(&ItemQuery {
                search: Some(text.to_string()),
                limit: 10,
                ..Default::default()
            })
            .expect("search")
            .total
    };
    assert_eq!(total("matr"), 0, "the old name still matches");
    assert_eq!(total("reloa"), 1);

    library
        .forget(&crate::jellyfin::session::Live::for_test(), "a")
        .expect("forget");
    library
        .upsert_page(
            &crate::jellyfin::session::Live::for_test(),
            &[dto(r#"{"Id":"b","Name":"Arrival","Type":"Movie"}"#)],
        )
        .expect("reuse");
    assert_eq!(total("reloa"), 0, "a removed name still matches");
    assert_eq!(total("arriv"), 1);
}

#[test]
fn civil_dates_convert_at_known_epochs() {
    assert_eq!(civil_from_days(0), (1970, 1, 1));
    assert_eq!(civil_from_days(19_723), (2024, 1, 1));
}

fn seed_reverse_sort_library() -> (Library, crate::library::libraries::LibraryId) {
    use crate::library::libraries::{LibraryId, MediaLibrary, Membership};

    let library = Library::open_in_memory().expect("library");
    let live = crate::jellyfin::session::Live::for_test();
    library
        .upsert_page(
            &live,
            &[
                dto(
                    r#"{"Id":"m1","Name":"Beta","Type":"Movie","ProductionYear":1999,
                        "PremiereDate":"1999-05-01T00:00:00Z","CommunityRating":7.5,
                        "RunTimeTicks":600,"DateCreated":"2024-01-02T00:00:00Z"}"#,
                ),
                dto(
                    r#"{"Id":"m2","Name":"alpha","Type":"Movie","ProductionYear":1999,
                        "PremiereDate":"1999-05-01T00:00:00Z","CommunityRating":7.5,
                        "RunTimeTicks":600,"DateCreated":"2024-01-02T00:00:00Z"}"#,
                ),
                dto(
                    r#"{"Id":"m3","Name":"Gamma","Type":"Movie","ProductionYear":1999,
                        "CommunityRating":9.1,"RunTimeTicks":900,
                        "DateCreated":"2024-03-01T00:00:00Z"}"#,
                ),
                dto(
                    r#"{"Id":"m4","Name":"Delta","Type":"Movie","ProductionYear":1990,
                        "PremiereDate":"1990-01-01T00:00:00Z","CommunityRating":5.0,
                        "RunTimeTicks":300,"DateCreated":"2024-01-01T00:00:00Z"}"#,
                ),
                dto(r#"{"Id":"m5","Name":"Zeta Null","Type":"Movie"}"#),
                dto(r#"{"Id":"m6","Name":"Aardvark Null","Type":"Movie"}"#),
                dto(
                    r#"{"Id":"m7","Name":"Outside Lib","Type":"Movie","ProductionYear":1980,
                        "CommunityRating":4.0,"RunTimeTicks":200,
                        "DateCreated":"2023-01-01T00:00:00Z"}"#,
                ),
            ],
        )
        .expect("seed");
    let lib_id = LibraryId::for_test("lib-movies");
    library
        .replace_libraries(
            &live,
            &[MediaLibrary {
                id: lib_id.clone(),
                name: "Movies".to_string(),
                collection_type: Some("movies".to_string()),
                primary_image_tag: None,
                membership: Membership::Unwalked,
            }],
        )
        .expect("libraries");
    let member_ids: HashSet<String> = ["m1", "m2", "m3", "m4", "m5", "m6"]
        .into_iter()
        .map(String::from)
        .collect();
    library
        .replace_membership(&live, &lib_id, &member_ids)
        .expect("membership");
    (library, lib_id)
}

#[test]
fn reverse_indexed_sorts_match_full_nulls_last_order_across_all_offsets() {
    use crate::library::SortDirection;

    let (library, lib_id) = seed_reverse_sort_library();

    for sort in [
        ItemSort::ReleaseDate,
        ItemSort::CommunityRating,
        ItemSort::Runtime,
        ItemSort::DateAdded,
    ] {
        let order = sort.order_clause(SortDirection::Ascending);
        for lib_filter in [None, Some(lib_id.clone())] {
            let reference: Vec<String> = library
                .with_connection(|conn| {
                    let sql = if lib_filter.is_some() {
                        format!(
                            "SELECT i.jellyfin_id FROM items i
                             WHERE i.kind = 'Movie'
                               AND EXISTS (SELECT 1 FROM item_libraries l
                                           WHERE l.library_id = 'lib-movies'
                                             AND l.item_id = i.jellyfin_id)
                             ORDER BY {order}"
                        )
                    } else {
                        format!(
                            "SELECT i.jellyfin_id FROM items i
                             WHERE i.kind = 'Movie'
                             ORDER BY {order}"
                        )
                    };
                    let mut stmt = conn.prepare(&sql)?;
                    stmt.query_map([], |row| row.get(0))?.collect()
                })
                .expect("reference");
            for limit in [1_i64, 2, 3, 5, 10] {
                for offset in 0..=(reference.len() as i64 + 1) {
                    let page = library
                        .query(&ItemQuery {
                            kinds: KindFilter::one(CatalogKind::Movie),
                            library: lib_filter.clone(),
                            sort,
                            direction: Some(SortDirection::Ascending),
                            offset,
                            limit,
                            ..Default::default()
                        })
                        .expect("query");
                    assert_eq!(page.total, reference.len() as i64);
                    let actual: Vec<String> = page.items.into_iter().map(|item| item.id).collect();
                    let start = usize::try_from(offset)
                        .unwrap_or(reference.len())
                        .min(reference.len());
                    let end = start
                        .saturating_add(usize::try_from(limit).unwrap_or(0))
                        .min(reference.len());
                    assert_eq!(
                        actual,
                        &reference[start..end],
                        "sort={sort:?} lib={lib_filter:?} offset={offset} limit={limit}"
                    );
                }
            }
        }
    }
}

fn seed_in_progress_library() -> (Library, crate::library::libraries::LibraryId) {
    use crate::library::libraries::{LibraryId, MediaLibrary, Membership};
    use crate::library::model::UserDataRecord;

    let library = Library::open_in_memory().expect("library");
    let live = crate::jellyfin::session::Live::for_test();
    library
        .upsert_page(
            &live,
            &[
                dto(r#"{"Id":"m-prog","Name":"Movie Progress","Type":"Movie",
                        "UserData":{"Played":false,"PlaybackPositionTicks":500}}"#),
                dto(
                    r#"{"Id":"m-played-ticks","Name":"Movie Done With Ticks","Type":"Movie",
                        "UserData":{"Played":true,"PlaybackPositionTicks":500}}"#,
                ),
                dto(r#"{"Id":"m-unwatched","Name":"Movie Fresh","Type":"Movie",
                        "UserData":{"Played":false,"PlaybackPositionTicks":0}}"#),
                dto(r#"{"Id":"s-prog","Name":"Series Progress","Type":"Series"}"#),
                dto(
                    r#"{"Id":"e-sp-1","Name":"Ep 1","Type":"Episode","SeriesId":"s-prog",
                        "ParentIndexNumber":1,"IndexNumber":1,"UserData":{"Played":true}}"#,
                ),
                dto(
                    r#"{"Id":"e-sp-2","Name":"Ep 2","Type":"Episode","SeriesId":"s-prog",
                        "ParentIndexNumber":1,"IndexNumber":2,"UserData":{"Played":false}}"#,
                ),
                dto(r#"{"Id":"s-done","Name":"Series Done","Type":"Series"}"#),
                dto(
                    r#"{"Id":"e-sd-1","Name":"Ep 1","Type":"Episode","SeriesId":"s-done",
                        "ParentIndexNumber":1,"IndexNumber":1,"UserData":{"Played":true}}"#,
                ),
                dto(
                    r#"{"Id":"e-sd-virt","Name":"Upcoming","Type":"Episode","SeriesId":"s-done",
                        "ParentIndexNumber":1,"IndexNumber":2,"LocationType":"Virtual"}"#,
                ),
                dto(r#"{"Id":"s-bogus-ud","Name":"Series Bogus UserData","Type":"Series"}"#),
                dto(
                    r#"{"Id":"e-sb-1","Name":"Ep 1","Type":"Episode","SeriesId":"s-bogus-ud",
                        "ParentIndexNumber":1,"IndexNumber":1,"UserData":{"Played":false}}"#,
                ),
            ],
        )
        .expect("seed");
    library
        .apply_user_data(
            &live,
            &[UserDataRecord {
                jellyfin_id: "s-bogus-ud".to_string(),
                played: false,
                play_count: 0,
                playback_position_ticks: 999,
                is_favorite: false,
                played_percentage: None,
                last_played_date: None,
            }],
        )
        .expect("bogus series user_data");
    let lib_id = LibraryId::for_test("lib-all");
    library
        .replace_libraries(
            &live,
            &[MediaLibrary {
                id: lib_id.clone(),
                name: "All".to_string(),
                collection_type: Some("movies".to_string()),
                primary_image_tag: None,
                membership: Membership::Unwalked,
            }],
        )
        .expect("libs");
    library
        .replace_membership(
            &live,
            &lib_id,
            &HashSet::from([
                "m-prog".to_string(),
                "m-played-ticks".to_string(),
                "s-prog".to_string(),
                "s-bogus-ud".to_string(),
            ]),
        )
        .expect("membership");
    (library, lib_id)
}

#[test]
fn in_progress_filter_matches_exact_movie_series_and_top_level_semantics() {
    let (library, lib_id) = seed_in_progress_library();

    let movie_only = library
        .query(&ItemQuery {
            kinds: KindFilter::one(CatalogKind::Movie),
            library: Some(lib_id.clone()),
            watched: Some(WatchFilter::InProgress),
            limit: 10,
            ..Default::default()
        })
        .expect("movie in progress");
    assert_eq!(movie_only.total, 1);
    assert_eq!(
        movie_only
            .items
            .iter()
            .map(|i| i.id.as_str())
            .collect::<Vec<_>>(),
        ["m-prog"]
    );

    let series_only = library
        .query(&ItemQuery {
            kinds: KindFilter::one(CatalogKind::Series),
            library: Some(lib_id),
            watched: Some(WatchFilter::InProgress),
            limit: 10,
            ..Default::default()
        })
        .expect("series in progress");
    assert_eq!(series_only.total, 1);
    assert_eq!(
        series_only
            .items
            .iter()
            .map(|i| i.id.as_str())
            .collect::<Vec<_>>(),
        ["s-prog"]
    );

    let top_level = library
        .query(&ItemQuery {
            kinds: KindFilter::TopLevel,
            watched: Some(WatchFilter::InProgress),
            limit: 10,
            ..Default::default()
        })
        .expect("top level in progress");
    assert_eq!(top_level.total, 2);
    assert_eq!(
        top_level
            .items
            .iter()
            .map(|i| i.id.as_str())
            .collect::<Vec<_>>(),
        ["m-prog", "s-prog"]
    );
    assert_eq!(
        library
            .letter_index(&ItemQuery {
                kinds: KindFilter::TopLevel,
                watched: Some(WatchFilter::InProgress),
                limit: 10,
                ..Default::default()
            })
            .expect("letters"),
        vec![("M".to_string(), 0), ("S".to_string(), 1)]
    );
}

#[test]
fn date_played_desc_fast_path_preserves_tie_breaking_and_null_tail() {
    use crate::library::model::UserDataRecord;

    let library = Library::open_in_memory().expect("library");
    let live = crate::jellyfin::session::Live::for_test();
    library
        .upsert_page(
            &live,
            &[
                dto(r#"{"Id":"m1","Name":"Beta","Type":"Movie"}"#),
                dto(r#"{"Id":"m2","Name":"alpha","Type":"Movie"}"#),
                dto(r#"{"Id":"m3","Name":"Gamma","Type":"Movie"}"#),
                dto(r#"{"Id":"m4","Name":"Delta","Type":"Movie"}"#),
                dto(r#"{"Id":"m5","Name":"Epsilon","Type":"Movie"}"#),
            ],
        )
        .expect("seed");
    let ud = |id: &str, ts: &str| UserDataRecord {
        jellyfin_id: id.to_string(),
        played: true,
        play_count: 1,
        playback_position_ticks: 0,
        is_favorite: false,
        played_percentage: Some(100.0),
        last_played_date: Some(ts.to_string()),
    };
    library
        .apply_user_data(
            &live,
            &[
                ud("m1", "2026-03-01T00:00:00Z"),
                ud("m2", "2026-03-01T00:00:00Z"),
                ud("m3", "2026-02-01T00:00:00Z"),
            ],
        )
        .expect("user data");

    let expected = ["m2", "m1", "m3", "m4", "m5"];
    for limit in [1_i64, 2, 3, 5] {
        for offset in 0..=6_i64 {
            let page = library
                .query(&ItemQuery {
                    kinds: KindFilter::one(CatalogKind::Movie),
                    sort: ItemSort::DatePlayed,
                    offset,
                    limit,
                    ..Default::default()
                })
                .expect("query");
            assert_eq!(page.total, 5);
            let actual: Vec<String> = page.items.into_iter().map(|i| i.id).collect();
            let start = usize::try_from(offset)
                .unwrap_or(expected.len())
                .min(expected.len());
            let end = start
                .saturating_add(usize::try_from(limit).unwrap_or(0))
                .min(expected.len());
            assert_eq!(
                actual,
                &expected[start..end],
                "offset={offset} limit={limit}"
            );
        }
    }
}

#[test]
fn random_played_movie_and_billboard_use_existing_indexes_and_fallbacks() {
    let library = seeded();
    let picked = library
        .random_played_movie_with_genre()
        .expect("played movie")
        .expect("m2");
    assert_eq!(picked.summary.id, "m2");

    let billboard = library.random_billboard_titles(5).expect("billboard");
    let ids: HashSet<&str> = billboard.iter().map(|item| item.id.as_str()).collect();
    assert_eq!(ids, HashSet::from(["m1", "s1"]));
}

#[test]
fn technical_stream_sources_and_apply_user_data_preserve_exact_semantics() {
    use crate::library::model::UserDataRecord;

    let library = Library::open_in_memory().expect("library");
    let live = crate::jellyfin::session::Live::for_test();
    library
        .upsert_page(
            &live,
            &[
                dto(r#"{"Id":"mov","Name":"Film","Type":"Movie"}"#),
                dto(r#"{"Id":"s-reg","Name":"Regular Show","Type":"Series"}"#),
                dto(
                    r#"{"Id":"ep-special","Name":"Special","Type":"Episode","SeriesId":"s-reg",
                        "ParentIndexNumber":0,"IndexNumber":1}"#,
                ),
                dto(
                    r#"{"Id":"ep-s1e2","Name":"S1E2","Type":"Episode","SeriesId":"s-reg",
                        "ParentIndexNumber":1,"IndexNumber":2}"#,
                ),
                dto(
                    r#"{"Id":"ep-s1e1","Name":"S1E1","Type":"Episode","SeriesId":"s-reg",
                        "ParentIndexNumber":1,"IndexNumber":1}"#,
                ),
                dto(r#"{"Id":"s-spec","Name":"Specials Only","Type":"Series"}"#),
                dto(
                    r#"{"Id":"ep-only-spec","Name":"Special 1","Type":"Episode","SeriesId":"s-spec",
                        "ParentIndexNumber":0,"IndexNumber":1}"#,
                ),
                dto(r#"{"Id":"s-empty","Name":"Empty Show","Type":"Series"}"#),
                dto(r#"{"Id":"sea-1","Name":"Season 1","Type":"Season","SeriesId":"s-reg"}"#),
                dto(
                    r#"{"Id":"ep-sea-2","Name":"S2","Type":"Episode","SeriesId":"s-reg",
                        "SeasonId":"sea-1","ParentId":"sea-1","ParentIndexNumber":2,"IndexNumber":2}"#,
                ),
                dto(
                    r#"{"Id":"ep-sea-1","Name":"S1","Type":"Episode","SeriesId":"s-reg",
                        "SeasonId":"sea-1","ParentId":"sea-1","ParentIndexNumber":2,"IndexNumber":1}"#,
                ),
            ],
        )
        .expect("seed");

    let resolved = library
        .technical_stream_sources(&[
            "mov".to_string(),
            "s-reg".to_string(),
            "s-spec".to_string(),
            "s-empty".to_string(),
            "sea-1".to_string(),
            "unknown-id".to_string(),
        ])
        .expect("sources");
    assert_eq!(
        resolved,
        vec![
            ("mov".to_string(), "mov".to_string()),
            ("s-reg".to_string(), "ep-s1e1".to_string()),
            ("s-spec".to_string(), "ep-only-spec".to_string()),
            ("sea-1".to_string(), "ep-sea-1".to_string()),
            ("unknown-id".to_string(), "unknown-id".to_string()),
        ]
    );

    let record = UserDataRecord {
        jellyfin_id: "ep-sea-1".to_string(),
        played: true,
        play_count: 1,
        playback_position_ticks: 0,
        is_favorite: false,
        played_percentage: Some(100.0),
        last_played_date: Some("2026-03-01T00:00:00Z".to_string()),
    };
    let first = library
        .apply_user_data(&live, std::slice::from_ref(&record))
        .expect("first apply");
    assert_eq!(first.item_ids, vec!["ep-sea-1"]);
    assert_eq!(first.context_ids, vec!["s-reg", "sea-1"]);

    let unchanged = library
        .apply_user_data(&live, &[record])
        .expect("unchanged apply");
    assert!(unchanged.is_empty());
    assert!(unchanged.context_ids.is_empty());

    let missing = library
        .apply_user_data(
            &live,
            &[UserDataRecord {
                jellyfin_id: "does-not-exist".to_string(),
                played: true,
                play_count: 1,
                playback_position_ticks: 0,
                is_favorite: false,
                played_percentage: Some(100.0),
                last_played_date: None,
            }],
        )
        .expect("missing item");
    assert!(missing.is_empty());
}
