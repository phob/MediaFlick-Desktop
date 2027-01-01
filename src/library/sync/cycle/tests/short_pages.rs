use super::*;
use crate::library::CatalogKind;
use crate::library::sync::title_children;

fn titles(ids: &[&str], total: usize) -> Reply {
    let items = ids
        .iter()
        .map(|id| {
            json!({ "Id": id, "Name": id, "Type": "Movie", "DateCreated": "2024-01-01T00:00:00Z" })
        })
        .collect::<Vec<_>>();
    ok(&json!({ "Items": items, "TotalRecordCount": total }).to_string())
}

#[test]
fn the_first_download_goes_on_after_a_short_page() {
    let library = Arc::new(Library::open_in_memory().expect("library"));

    let (result, requests) = cycle(
        &library,
        Trigger::Requested,
        vec![
            ok(EMPTY_PAGE),
            titles(&["m1", "m2"], 3),
            titles(&["m3"], 3),
            ok(EMPTY_PAGE),
        ],
    );

    result.expect("the first sync");
    assert_eq!(
        steps(&requests),
        ["views", "bootstrap", "bootstrap", "incremental"]
    );
    assert!(requests[2].contains("StartIndex=2"), "{}", requests[2]);
    assert_eq!(library.stats().total, 3);
    assert!(bootstrap_progress(&library).complete);
}

#[test]
fn a_server_that_counts_more_than_it_lists_still_finishes_the_first_download() {
    let library = Arc::new(Library::open_in_memory().expect("library"));

    let (result, requests) = cycle(
        &library,
        Trigger::Requested,
        vec![
            ok(EMPTY_PAGE),
            titles(&["m1"], 5),
            titles(&[], 5),
            ok(EMPTY_PAGE),
        ],
    );

    result.expect("the first sync");
    assert_eq!(
        steps(&requests),
        ["views", "bootstrap", "bootstrap", "incremental"]
    );
    assert!(bootstrap_progress(&library).complete);
}

#[test]
fn new_titles_behind_a_short_page_are_added() {
    let library = settled_library(&[]);

    let (result, requests) = cycle(
        &library,
        Trigger::Scheduled,
        vec![ok(EMPTY_PAGE), titles(&["m1"], 2), titles(&["m2"], 2)],
    );

    result.expect("cycle");
    assert_eq!(steps(&requests), ["views", "incremental", "incremental"]);
    assert_eq!(library.stats().total, 2);
}

#[test]
fn a_sweep_and_a_membership_walk_go_on_after_a_short_page() {
    let library = settled_library(&[("m1", "Movie"), ("m2", "Movie"), ("gone", "Movie")]);

    let (result, requests) = cycle(
        &library,
        Trigger::Requested,
        vec![
            views(&[(MOVIES, "movies")]),
            ok(EMPTY_PAGE),
            members(&["m1"], 2),
            members(&["m2"], 2),
            members(&["m1"], 2),
            members(&["m2"], 2),
        ],
    );

    assert_eq!(result.expect("cycle").deleted, 1);
    assert_eq!(
        steps(&requests),
        [
            "views",
            "incremental",
            "sweep",
            "sweep",
            "walk movies",
            "walk movies"
        ]
    );
    assert!(library.item("gone").expect("query").is_none());
    assert_eq!(grid(&library, MOVIES), ["m1", "m2"]);
}

#[test]
fn a_season_lists_the_episodes_behind_a_short_page() {
    let library = settled_library(&[("short-pages-season", "Season")]);
    let episodes = |id: &str| {
        ok(&json!({
            "Items": [{ "Id": id, "Name": id, "Type": "Episode", "ParentId": "short-pages-season", "SeasonId": "short-pages-season" }],
            "TotalRecordCount": 2,
        })
        .to_string())
    };
    let server = serve(vec![episodes("e1"), episodes("e2")]);
    let session = Arc::new(authenticated_session(&library, &server.url));

    let children = title_children(
        &library,
        &session,
        &Arc::new(ShellBridge::default()),
        "short-pages-season",
        CatalogKind::Season,
    )
    .expect("children");

    assert_eq!(server.requests().len(), 2);
    assert_eq!(children.len(), 2);
}
