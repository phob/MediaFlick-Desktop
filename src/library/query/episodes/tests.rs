use proptest::prelude::*;

use crate::jellyfin::api::model::BaseItemDto;
use crate::jellyfin::session::Live;
use crate::library::test_support::dto;
use crate::library::{ItemSummary, Library};
use crate::preferences::EpisodeOrder;

use super::{
    SeriesEpisode, parse_rfc3339_nanos, resolve_series_next_up, select_first_episode,
    select_next_episode, select_previous_episode, series_sequential_target,
};

fn summary(
    id: &str,
    season: Option<i64>,
    episode: Option<i64>,
    played: bool,
    position_ticks: i64,
) -> ItemSummary {
    ItemSummary {
        id: id.to_string(),
        kind: "Episode".to_string(),
        name: format!("Episode {id}"),
        year: None,
        runtime_ticks: Some(24_000_000_000),
        community_rating: None,
        official_rating: None,
        series_id: Some("series-1".to_string()),
        series_name: Some("Series".to_string()),
        index_number: episode,
        parent_index_number: season,
        primary_image_tag: None,
        child_count: None,
        premiere_date: None,
        season_id: season.map(|value| format!("season-{value}")),
        played,
        play_count: i64::from(played),
        position_ticks,
        favorite: false,
        thumb_image_tag: None,
        logo_image_tag: None,
        backdrop_image_tag: None,
        unplayed_count: None,
        primary_aspect: None,
        overview: None,
        playlist_index: None,
        index_number_end: None,
        series_status: None,
    }
}

fn ep(
    id: &str,
    season: Option<i64>,
    episode: Option<i64>,
    played: bool,
    position_ticks: i64,
    last_played_date: Option<&str>,
) -> SeriesEpisode {
    SeriesEpisode {
        summary: summary(id, season, episode, played, position_ticks),
        sort_name: None,
        last_played_date: last_played_date.map(str::to_string),
    }
}

#[test]
fn rfc3339_parser_handles_fractional_seconds_timezones_and_invalid_inputs() {
    let base = parse_rfc3339_nanos("2025-05-10T10:00:00Z").expect("base");
    let offset_plus = parse_rfc3339_nanos("2025-05-10T12:00:00+02:00").expect("plus offset");
    let offset_minus = parse_rfc3339_nanos("2025-05-10T08:00:00-02:00").expect("minus offset");
    let lowercase_z = parse_rfc3339_nanos("2025-05-10t10:00:00z").expect("lowercase");
    assert_eq!(base, offset_plus);
    assert_eq!(base, offset_minus);
    assert_eq!(base, lowercase_z);

    let frac_short = parse_rfc3339_nanos("2025-05-10T10:00:00.1Z").expect("0.1");
    let frac_long = parse_rfc3339_nanos("2025-05-10T10:00:00.0999999Z").expect("0.0999999");
    let frac_eq = parse_rfc3339_nanos("2025-05-10T10:00:00.100000000Z").expect("0.100000000");
    assert!(frac_short > frac_long);
    assert_eq!(frac_short, frac_eq);
    assert!(frac_long > base);

    let leap_day = parse_rfc3339_nanos("2024-02-29T23:59:59Z");
    assert!(leap_day.is_some());

    for invalid in [
        "",
        "2025-05-10",
        "2025-13-01T00:00:00Z",
        "2025-00-01T00:00:00Z",
        "2025-02-29T00:00:00Z",
        "2025-04-31T00:00:00Z",
        "2025-05-10T24:00:00Z",
        "2025-05-10T10:60:00Z",
        "2025-05-10T10:00:61Z",
        "2025-05-10T10:00:00",
        "2025-05-10T10:00:00+25:00",
        "2025-05-10T10:00:00+01:60",
        "2025-05-10T10:00:00.Z",
        "not-a-timestamp",
    ] {
        assert_eq!(parse_rfc3339_nanos(invalid), None, "{invalid}");
    }
}

#[test]
fn rewatch_of_fully_watched_series_advances_to_next_sequential_episode() {
    let episodes = vec![
        ep(
            "e1",
            Some(1),
            Some(1),
            true,
            0,
            Some("2026-03-10T12:00:00Z"),
        ),
        ep(
            "e2",
            Some(1),
            Some(2),
            true,
            0,
            Some("2026-01-02T12:00:00Z"),
        ),
        ep(
            "e3",
            Some(1),
            Some(3),
            true,
            0,
            Some("2026-01-03T12:00:00Z"),
        ),
    ];
    assert_eq!(
        series_sequential_target(&episodes).map(|item| item.id),
        Some("e2".to_string())
    );
    for order in [EpisodeOrder::Unwatched, EpisodeOrder::Sequential] {
        let resolved = resolve_series_next_up(&episodes, None, order);
        assert_eq!(resolved.item.map(|item| item.id), Some("e2".to_string()));
        assert_eq!(resolved.sequential_next, None);
    }
}

#[test]
fn in_progress_rewatch_resumes_the_active_episode_as_sequential_target() {
    let e2 = ep(
        "e2",
        Some(1),
        Some(2),
        true,
        120_000_000,
        Some("2026-03-10T15:00:00Z"),
    );
    let s2e1 = ep("s2e1", Some(2), Some(1), false, 0, None);
    let episodes = vec![
        ep(
            "e1",
            Some(1),
            Some(1),
            true,
            0,
            Some("2026-03-10T14:00:00Z"),
        ),
        e2,
        s2e1.clone(),
    ];

    let unwatched_mode = resolve_series_next_up(
        &episodes,
        Some(s2e1.summary.clone()),
        EpisodeOrder::Unwatched,
    );
    assert_eq!(
        unwatched_mode.item.map(|item| item.id),
        Some("s2e1".to_string())
    );
    assert_eq!(
        unwatched_mode.sequential_next.map(|item| item.id),
        Some("e2".to_string())
    );

    let sequential_mode =
        resolve_series_next_up(&episodes, Some(s2e1.summary), EpisodeOrder::Sequential);
    assert_eq!(
        sequential_mode.item.map(|item| item.id),
        Some("e2".to_string())
    );
    assert_eq!(sequential_mode.sequential_next, None);
}

#[test]
fn s1_rewatch_with_s2_unwatched_exposes_distinct_primary_and_sequential_targets() {
    let episodes = vec![
        ep(
            "s1e1",
            Some(1),
            Some(1),
            true,
            0,
            Some("2026-03-10T15:00:00Z"),
        ),
        ep(
            "s1e2",
            Some(1),
            Some(2),
            true,
            0,
            Some("2025-01-01T10:00:00Z"),
        ),
        ep("s2e1", Some(2), Some(1), false, 0, None),
    ];
    let server = episodes[2].summary.clone();

    let unwatched =
        resolve_series_next_up(&episodes, Some(server.clone()), EpisodeOrder::Unwatched);
    assert_eq!(unwatched.item.map(|item| item.id), Some("s2e1".to_string()));
    assert_eq!(
        unwatched.sequential_next.map(|item| item.id),
        Some("s1e2".to_string())
    );

    let sequential = resolve_series_next_up(&episodes, Some(server), EpisodeOrder::Sequential);
    assert_eq!(
        sequential.item.map(|item| item.id),
        Some("s1e2".to_string())
    );
    assert_eq!(sequential.sequential_next, None);
}

#[test]
fn finale_wraps_for_series_detail_fallback_but_never_for_playback_next() {
    let episodes = vec![
        ep(
            "e1",
            Some(1),
            Some(1),
            true,
            0,
            Some("2026-01-01T10:00:00Z"),
        ),
        ep(
            "e2",
            Some(1),
            Some(2),
            true,
            0,
            Some("2026-03-10T10:00:00Z"),
        ),
    ];
    assert_eq!(series_sequential_target(&episodes), None);
    for order in [EpisodeOrder::Unwatched, EpisodeOrder::Sequential] {
        let resolved = resolve_series_next_up(&episodes, None, order);
        assert_eq!(resolved.item.map(|item| item.id), Some("e1".to_string()));
        assert_eq!(resolved.sequential_next, None);
        assert_eq!(select_next_episode(&episodes, "e2", order), None);
    }
}

#[test]
fn never_watched_series_picks_server_or_first_without_sequential_duplicate() {
    let episodes = vec![
        ep(
            "e1",
            Some(1),
            Some(1),
            false,
            0,
            Some("2026-03-10T10:00:00Z"),
        ),
        ep("e2", Some(1), Some(2), false, 0, None),
    ];
    assert_eq!(series_sequential_target(&episodes), None);
    for order in [EpisodeOrder::Unwatched, EpisodeOrder::Sequential] {
        let resolved = resolve_series_next_up(&episodes, None, order);
        assert_eq!(resolved.item.map(|item| item.id), Some("e1".to_string()));
        assert_eq!(resolved.sequential_next, None);
    }
}

#[test]
fn bulk_watched_ties_and_missing_timestamps_pick_the_later_episode() {
    let same_time = vec![
        ep(
            "s1e1",
            Some(1),
            Some(1),
            true,
            0,
            Some("2026-03-10T10:00:00Z"),
        ),
        ep(
            "s1e2",
            Some(1),
            Some(2),
            true,
            0,
            Some("2026-03-10T10:00:00Z"),
        ),
        ep("s2e1", Some(2), Some(1), false, 0, None),
    ];
    assert_eq!(
        series_sequential_target(&same_time).map(|item| item.id),
        Some("s2e1".to_string())
    );

    let missing_time = vec![
        ep("s1e1", Some(1), Some(1), true, 0, None),
        ep("s1e2", Some(1), Some(2), true, 0, None),
        ep("s2e1", Some(2), Some(1), false, 0, None),
    ];
    assert_eq!(
        series_sequential_target(&missing_time).map(|item| item.id),
        Some("s2e1".to_string())
    );
}

#[test]
fn playback_unwatched_mode_skips_watched_falls_back_when_all_ahead_watched_and_never_wraps() {
    let episodes = vec![
        ep("e1", Some(1), Some(1), false, 0, None),
        ep("e2", Some(1), Some(2), true, 0, None),
        ep("e3", Some(1), Some(3), false, 0, None),
        ep("e4", Some(1), Some(4), true, 0, None),
        ep("e5", Some(1), Some(5), true, 0, None),
    ];
    assert_eq!(
        select_next_episode(&episodes, "e1", EpisodeOrder::Sequential).map(|item| item.id),
        Some("e2".to_string())
    );
    assert_eq!(
        select_next_episode(&episodes, "e1", EpisodeOrder::Unwatched).map(|item| item.id),
        Some("e3".to_string())
    );
    assert_eq!(
        select_next_episode(&episodes, "e3", EpisodeOrder::Unwatched).map(|item| item.id),
        Some("e4".to_string())
    );
    assert_eq!(
        select_next_episode(&episodes, "e4", EpisodeOrder::Unwatched).map(|item| item.id),
        Some("e5".to_string())
    );
    assert_eq!(
        select_next_episode(&episodes, "e5", EpisodeOrder::Unwatched),
        None
    );
}

#[test]
fn specials_stay_isolated_from_regular_seasons_but_work_for_specials_only_series() {
    let mixed = vec![
        ep(
            "sp1",
            Some(0),
            Some(1),
            true,
            0,
            Some("2026-04-01T10:00:00Z"),
        ),
        ep("sp2", Some(0), Some(2), false, 0, None),
        ep(
            "s1e1",
            Some(1),
            Some(1),
            true,
            0,
            Some("2026-03-01T10:00:00Z"),
        ),
        ep("s1e2", Some(1), Some(2), false, 0, None),
    ];
    assert_eq!(
        select_first_episode(&mixed).map(|item| item.id),
        Some("s1e1".to_string())
    );
    assert_eq!(
        series_sequential_target(&mixed).map(|item| item.id),
        Some("s1e2".to_string())
    );
    assert_eq!(select_previous_episode(&mixed, "s1e1"), None);
    assert_eq!(
        select_next_episode(&mixed, "s1e2", EpisodeOrder::Sequential),
        None
    );
    assert_eq!(
        select_next_episode(&mixed, "sp1", EpisodeOrder::Sequential).map(|item| item.id),
        Some("sp2".to_string())
    );
    assert_eq!(
        select_previous_episode(&mixed, "sp2").map(|item| item.id),
        Some("sp1".to_string())
    );
    assert_eq!(
        select_next_episode(&mixed, "sp2", EpisodeOrder::Sequential),
        None
    );

    let specials_only = vec![
        ep(
            "sp1",
            Some(0),
            Some(1),
            true,
            0,
            Some("2026-04-01T10:00:00Z"),
        ),
        ep("sp2", Some(0), Some(2), false, 0, None),
    ];
    assert_eq!(
        select_first_episode(&specials_only).map(|item| item.id),
        Some("sp1".to_string())
    );
    assert_eq!(
        series_sequential_target(&specials_only).map(|item| item.id),
        Some("sp2".to_string())
    );
}

#[test]
fn sqlite_series_episodes_excludes_virtual_rows_and_respects_local_played_timestamp() {
    let library = Library::open_in_memory().expect("library");
    let live = Live::for_test();
    library
        .upsert_page(
            &live,
            &[
                dto(r#"{"Id":"s1","Name":"Show","Type":"Series"}"#),
                dto(r#"{"Id":"e1","Name":"One","Type":"Episode","SeriesId":"s1",
                    "ParentIndexNumber":1,"IndexNumber":1,
                    "UserData":{"Played":true,"LastPlayedDate":"2020-01-01T00:00:00Z"}}"#),
                dto(r#"{"Id":"e2","Name":"Two","Type":"Episode","SeriesId":"s1",
                    "ParentIndexNumber":1,"IndexNumber":2,
                    "UserData":{"Played":true,"LastPlayedDate":"2025-01-01T00:00:00Z"}}"#),
                dto(
                    r#"{"Id":"e3","Name":"Three","Type":"Episode","SeriesId":"s1",
                    "ParentIndexNumber":1,"IndexNumber":3,
                    "UserData":{"Played":false}}"#,
                ),
                dto(
                    r#"{"Id":"v1","Name":"Missing","Type":"Episode","SeriesId":"s1",
                    "ParentIndexNumber":1,"IndexNumber":4,"LocationType":"Virtual"}"#,
                ),
            ],
        )
        .expect("seed");

    let episodes = library.series_episodes("s1").expect("episodes");
    assert_eq!(episodes.len(), 3);
    assert!(episodes.iter().all(|episode| episode.summary.id != "v1"));
    assert_eq!(
        library
            .first_episode("s1")
            .expect("first")
            .map(|item| item.id),
        Some("e1".to_string())
    );

    assert_eq!(
        library
            .next_episode_with_order("e1", EpisodeOrder::Unwatched)
            .expect("next")
            .map(|item| item.id),
        Some("e3".to_string())
    );
    assert_eq!(
        library
            .next_episode_with_order("e1", EpisodeOrder::Sequential)
            .expect("next")
            .map(|item| item.id),
        Some("e2".to_string())
    );

    library.set_local_played(&live, "e1", true).expect("played");
    let after_played = library.series_episodes("s1").expect("episodes");
    let target = series_sequential_target(&after_played).expect("sequential target");
    assert_eq!(target.id, "e2");

    library
        .set_local_played(&live, "e1", false)
        .expect("unplayed");
    let after_unplayed = library.series_episodes("s1").expect("episodes");
    let e1_row = after_unplayed
        .iter()
        .find(|episode| episode.summary.id == "e1")
        .expect("e1");
    assert!(!e1_row.summary.played);
    assert!(e1_row.last_played_date.is_some());
    let target_after_unplay = series_sequential_target(&after_unplayed).expect("target");
    assert_eq!(target_after_unplay.id, "e3");
}

proptest! {
    #[test]
    fn sequential_next_never_duplicates_primary_and_playback_never_wraps(
        episode_flags in prop::collection::vec((any::<bool>(), 0_i64..=2_i64, prop::option::of(0_u8..10_u8)), 1..12),
        server_idx in prop::option::of(0_usize..12_usize),
        order_flag in any::<bool>(),
    ) {
        let episodes = episode_flags
            .iter()
            .enumerate()
            .map(|(index, (played, pos, ts_bucket))| {
                let id = format!("ep-{index}");
                let timestamp = ts_bucket.map(|bucket| format!("2026-01-{:02}T10:00:00Z", bucket + 1));
                SeriesEpisode {
                    summary: summary(
                        &id,
                        Some(1),
                        Some(i64::try_from(index + 1).expect("index")),
                        *played,
                        *pos * 10_000_000,
                    ),
                    sort_name: None,
                    last_played_date: timestamp,
                }
            })
            .collect::<Vec<_>>();
        let server_next = server_idx
            .and_then(|idx| episodes.get(idx))
            .map(|episode| episode.summary.clone());
        let order = if order_flag { EpisodeOrder::Sequential } else { EpisodeOrder::Unwatched };

        let resolved = resolve_series_next_up(&episodes, server_next, order);
        prop_assert!(resolved.item.is_some());
        if let (Some(primary), Some(secondary)) = (&resolved.item, &resolved.sequential_next) {
            prop_assert_ne!(&primary.id, &secondary.id);
        }

        let last_id = &episodes[episodes.len() - 1].summary.id;
        prop_assert_eq!(select_next_episode(&episodes, last_id, order), None);

        for (index, episode) in episodes.iter().enumerate() {
            if let Some(next) = select_next_episode(&episodes, &episode.summary.id, order) {
                let next_index = episodes
                    .iter()
                    .position(|candidate| candidate.summary.id == next.id)
                    .expect("next in list");
                prop_assert!(next_index > index);
            }
        }
    }
}

#[test]
fn recently_added_episodes_leave_out_episodes_without_a_file() {
    let library = Library::open_in_memory().expect("library");
    let episode = |id: &str, series: &str, created: &str, location: &str| {
        dto(&format!(
            r#"{{"Id":"{id}","Name":"{id}","Type":"Episode","SeriesId":"{series}",
                "DateCreated":"{created}","LocationType":"{location}"}}"#
        ))
    };
    library
        .upsert_page(
            &Live::for_test(),
            &[
                episode("missing", "sev", "2026-11-10T12:00:00Z", "Virtual"),
                episode("on-disk", "sev", "2026-11-01T12:00:00Z", "FileSystem"),
                episode("announced", "silo", "2026-11-09T12:00:00Z", "Virtual"),
            ],
        )
        .expect("seed");

    let shown = library
        .recently_added_episodes(10, false)
        .expect("rows")
        .into_iter()
        .map(|row| row.id)
        .collect::<Vec<_>>();
    assert_eq!(shown, ["on-disk"]);
}

fn episode(id: &str, season: u32, number: u32, created: &str, played: bool) -> BaseItemDto {
    let series = id.split('-').next().expect("series");
    dto(&format!(
        r#"{{"Id":"{id}","Name":"{id}","Type":"Episode","SeriesId":"{series}",
            "IndexNumber":{number},"ParentIndexNumber":{season},
            "DateCreated":"{created}","UserData":{{"Played":{played}}}}}"#
    ))
}

fn recently_added_episode(episodes: &[BaseItemDto]) -> String {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(&Live::for_test(), episodes)
        .expect("seed");
    let mut rows = library.recently_added_episodes(10, false).expect("rows");
    assert_eq!(rows.len(), 1);
    rows.remove(0).id
}

#[test]
fn recently_added_episodes_start_a_batch_at_its_first_unwatched_episode() {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(
            &Live::for_test(),
            &[
                episode("weekly-1", 1, 1, "2026-11-04T02:49:06.4492783Z", false),
                episode("weekly-2", 1, 2, "2026-11-11T02:38:10.7919341Z", false),
                episode("new-3", 1, 3, "2026-10-26T13:24:34.2746131Z", false),
                episode("new-1", 1, 1, "2026-10-26T13:24:21.6752854Z", false),
                episode("new-2", 1, 2, "2026-10-26T13:24:22.307Z", false),
                episode("started-3", 1, 3, "2026-10-25T00:05:00Z", false),
                episode("started-1", 1, 1, "2026-10-24T23:50:00Z", true),
                episode("started-2", 1, 2, "2026-10-24T23:55:00Z", false),
                episode("seen-2", 1, 2, "2026-10-23T12:00:30Z", true),
                episode("seen-1", 1, 1, "2026-10-23T12:00:00Z", true),
                episode("box-s2e1", 2, 1, "2026-10-22T12:00:30Z", false),
                episode("box-s1e2", 1, 2, "2026-10-22T12:00:20Z", false),
                episode("box-s1e1", 1, 1, "2026-10-22T12:00:10Z", true),
                episode("box-special", 0, 1, "2026-10-22T12:00:00Z", false),
                episode("next-s2e2", 2, 2, "2026-10-21T12:00:10Z", false),
                episode("next-s2e1", 2, 1, "2026-10-21T12:00:00Z", false),
                episode("next-s1e1", 1, 1, "2025-10-21T12:00:00Z", false),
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
    let expected = [
        "weekly-2",
        "new-1",
        "started-2",
        "seen-1",
        "box-s1e2",
        "next-s2e1",
    ];
    assert_eq!(ids(10), expected);
    assert_eq!(ids(3), expected[..3]);
}

#[test]
fn recently_added_episodes_batch_episodes_added_just_under_a_day_apart() {
    let shown = recently_added_episode(&[
        episode("show-1", 1, 1, "2026-11-10T12:10:00Z", false),
        episode("show-2", 1, 2, "2026-11-11T12:00:00Z", false),
    ]);
    assert_eq!(shown, "show-1");
}

#[test]
fn recently_added_episodes_show_the_newest_when_added_just_over_a_day_apart() {
    let shown = recently_added_episode(&[
        episode("show-1", 1, 1, "2026-11-10T11:50:00Z", false),
        episode("show-2", 1, 2, "2026-11-11T12:00:00Z", false),
    ]);
    assert_eq!(shown, "show-2");
}

#[test]
fn recently_added_episodes_show_an_unwatched_special_once_the_regular_ones_are_watched() {
    let shown = recently_added_episode(&[
        episode("show-special", 0, 1, "2026-11-11T12:00:00Z", false),
        episode("show-1", 1, 1, "2026-11-11T12:00:10Z", true),
        episode("show-2", 1, 2, "2026-11-11T12:00:20Z", true),
    ]);
    assert_eq!(shown, "show-special");
}

fn unwatched_recently_added(episodes: &[BaseItemDto]) -> Vec<String> {
    let library = Library::open_in_memory().expect("library");
    library
        .upsert_page(&Live::for_test(), episodes)
        .expect("seed");
    library
        .recently_added_episodes(10, true)
        .expect("rows")
        .into_iter()
        .map(|row| row.id)
        .collect()
}

#[test]
fn recently_added_episodes_without_watched_ones_drop_a_series_with_only_a_missing_episode_left() {
    let shown = unwatched_recently_added(&[
        episode("seen-2", 1, 2, "2026-11-10T12:00:00Z", true),
        dto(
            r#"{"Id":"seen-1","Name":"seen-1","Type":"Episode","SeriesId":"seen",
                "IndexNumber":1,"ParentIndexNumber":1,"LocationType":"Virtual",
                "DateCreated":"2026-11-01T12:00:00Z","UserData":{"Played":false}}"#,
        ),
        episode("open-1", 1, 1, "2026-10-01T12:00:00Z", false),
    ]);
    assert_eq!(shown, ["open-1"]);
}

#[test]
fn recently_added_episodes_without_watched_ones_start_a_batch_at_its_first_unwatched_episode() {
    let shown = unwatched_recently_added(&[
        episode("partly-1", 1, 1, "2026-11-11T12:00:00Z", true),
        episode("partly-2", 1, 2, "2026-11-11T12:00:10Z", false),
        episode("partly-3", 1, 3, "2026-11-11T12:00:20Z", false),
        episode("partly-4", 1, 4, "2026-11-11T12:00:30Z", true),
        episode("seen-1", 1, 1, "2026-11-10T12:00:00Z", true),
        episode("seen-2", 1, 2, "2026-11-10T12:00:10Z", true),
        episode("earlier-s2e1", 2, 1, "2026-11-09T12:00:00Z", true),
        episode("earlier-s2e2", 2, 2, "2026-11-09T12:00:10Z", true),
        episode("earlier-s1e1", 1, 1, "2026-10-01T12:00:00Z", true),
        episode("earlier-s1e2", 1, 2, "2026-10-01T12:00:10Z", false),
        episode("earlier-s1e3", 1, 3, "2026-10-01T12:00:20Z", false),
    ]);
    assert_eq!(shown, ["partly-2", "earlier-s1e2"]);
}
