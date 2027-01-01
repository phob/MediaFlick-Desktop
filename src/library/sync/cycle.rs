use std::collections::HashSet;
use std::time::{Duration, Instant};

use crate::jellyfin::api::ApiError;
use crate::jellyfin::api::items::{self, PAGE_SIZE};
use crate::jellyfin::session::{Live, Session, SessionScope};
use crate::library::catalog_libraries::{META_SWEEP_OWED, MembershipReplaced};
use crate::library::{Library, LibraryChangeBatch, UserDataRecord};

use super::libraries::{catalog_library_ids, membership_pass, refresh_libraries};
use super::{
    IDENTITY_PAGE_SIZE, IDENTITY_SWEEP_INTERVAL, MAX_BOOTSTRAP_PAGES, MAX_CONFIRM_AGE,
    MAX_IDENTITY_PAGES, MAX_INCREMENTAL_PAGES, META_BOOTSTRAP_DONE, META_BOOTSTRAP_OFFSET,
    META_BOOTSTRAP_TOTAL, META_CATALOG_READY, META_EMPTY_SWEEP_AT, META_LAST_BOOTSTRAP,
    META_LAST_IDENTITY_SWEEP, META_LAST_SYNC, META_LATEST_FAILURE, META_WATERMARK,
    META_WATERMARK_IDS, MIN_CONFIRM_GAP, REBOOTSTRAP_INTERVAL, Step, SyncHandle, SyncPhase,
    SyncReport, Trigger, cancelled, commit, fetch_page, first_catalog_download, now_unix, optional,
};

pub fn run_cycle(
    library: &Library,
    session: &Session,
    trigger: Trigger,
) -> Result<SyncReport, ApiError> {
    run_cycle_inner(library, session, trigger, None)
}

pub(super) fn run_cycle_inner(
    library: &Library,
    session: &Session,
    trigger: Trigger,
    control: Option<&SyncHandle>,
) -> Result<SyncReport, ApiError> {
    let started = Instant::now();
    let scope = session.scope()?;
    let initial_catalog = first_catalog_download(library)?;
    let recovering_ownership = meta(library, META_LATEST_FAILURE)?.as_deref() == Some("1");
    let mut report = SyncReport::default();
    let mut walked = MembershipReplaced::default();

    let result = (|| -> Result<(), ApiError> {
        if let Some(control) = control {
            control.set_phase(if initial_catalog {
                SyncPhase::Catalog
            } else {
                SyncPhase::Reconciling
            });
        }
        let listed = list_libraries(library, session, &scope, control)?;
        if full_bootstrap_due(library)? {
            restart_bootstrap(library, session, &scope)?;
        }
        if initial_catalog {
            walk_membership(library, session, &scope, true, control, &mut walked)?;
        }
        report.bootstrapped = bootstrap(library, session, &scope, control)?;
        walked.walk_landed |= initial_catalog && !first_catalog_download(library)?;
        cancelled(control, session, &scope)?;
        if let Some(control) = control {
            control.set_phase(SyncPhase::Reconciling);
        }
        report.updated = incremental(library, session, &scope, &mut report.changes, control)?;
        let swept = if initial_catalog {
            commit(session, &scope, |live| {
                touch(library, live, META_LAST_IDENTITY_SWEEP)
            })?;
            false
        } else if trigger.forces_identity_sweep()
            || meta(library, META_SWEEP_OWED)?.as_deref() == Some("1")
            || due(library, META_LAST_IDENTITY_SWEEP, IDENTITY_SWEEP_INTERVAL)?
        {
            sweep_identity(
                library,
                session,
                &scope,
                listed.no_catalog_library,
                control,
                &mut report,
            )?
        } else {
            false
        };
        if !initial_catalog {
            let owe_all = report.changed() || swept || trigger == Trigger::Requested;
            walk_membership(library, session, &scope, owe_all, control, &mut walked)?;
        }
        Ok(())
    })();

    if !matches!(result, Ok(()) | Err(ApiError::Cancelled))
        && !control.is_some_and(SyncHandle::is_stopped)
    {
        record_failure(library, session, &scope);
    }
    let result = result.and_then(|()| {
        report.elapsed_ms = started.elapsed().as_millis() as u64;
        record_success(library, session, &scope, &report)
    });
    let succeeded = result.is_ok();
    let completed = succeeded
        && (initial_catalog
            || report.changed()
            || recovering_ownership
            || walked.membership_changed);
    announce_outcome(session, &scope, control, &result, |control| {
        if succeeded && recovering_ownership {
            control.shell().collections_changed();
        }
        if !report.changes.is_empty() {
            control.shell().library_changed(report.changes.clone());
        }
        if walked.walk_landed {
            tracing::debug!(target: "library.sync", "announced settled library memberships");
            control.shell().library_memberships_settled();
        }
        if completed {
            control.announce_cycle_completed();
        } else if walked.membership_changed {
            control.shell().library_sync_completed();
        }
    });
    result?;

    if (initial_catalog || report.changed())
        && let Err(error) = library.optimize()
    {
        tracing::warn!(target: "library.sync", "could not refresh query statistics: {error}");
    }
    Ok(report)
}

fn restart_bootstrap(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
) -> Result<(), ApiError> {
    let has_bootstrap_at = meta(library, META_LAST_BOOTSTRAP)?.is_some();
    commit(session, scope, |live| {
        if !has_bootstrap_at {
            library.set_meta(live, META_LAST_BOOTSTRAP, "0")?;
        }
        library.set_meta(live, META_BOOTSTRAP_DONE, "0")?;
        library.set_meta(live, META_BOOTSTRAP_OFFSET, "0")?;
        library.set_meta(live, META_BOOTSTRAP_TOTAL, "")?;
        Ok(())
    })
}

fn record_failure(library: &Library, session: &Session, scope: &SessionScope) {
    let recorded = commit(session, scope, |live| {
        Ok(library.set_meta(live, META_LATEST_FAILURE, "1")?)
    });
    match recorded {
        Ok(()) | Err(ApiError::Cancelled) => {}
        Err(error) => {
            tracing::warn!(target: "library.sync", "could not record the failed sync: {error}");
        }
    }
}

fn record_success(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    report: &SyncReport,
) -> Result<(), ApiError> {
    let serialized_report = encoded(report)?;
    commit(session, scope, |live| {
        library.set_meta(live, META_LATEST_FAILURE, "0")?;
        touch(library, live, META_LAST_SYNC)?;
        library.set_meta(live, "sync.last_report", &serialized_report)?;
        Ok(())
    })
}

fn sweep_identity(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    no_catalog_library: bool,
    control: Option<&SyncHandle>,
    report: &mut SyncReport,
) -> Result<bool, ApiError> {
    let (walk, failure) = match walk_identity(library, session, scope, control, &mut report.changes)
    {
        Ok(walk) => (walk, None),
        Err(error) => (
            IdentityWalk {
                refreshed: 0,
                seen: HashSet::new(),
                answer: IdentityAnswer::Incomplete,
            },
            Some(error),
        ),
    };
    let observed_at = meta(library, META_EMPTY_SWEEP_AT)?.and_then(|at| at.parse::<u64>().ok());
    let verdict = sweep_verdict(walk.answer, no_catalog_library, observed_at, now_unix());
    let deletion_changes = commit(session, scope, |live| {
        apply_sweep_verdict(library, live, verdict, &walk.seen)
    })?;
    report.user_data_refreshed = walk.refreshed;
    let deletion_ran = deletion_changes.is_some();
    if let Some(deletion_changes) = deletion_changes {
        report.deleted = deletion_changes.item_ids.len();
        report.changes.merge(deletion_changes);
    }
    if let Some(error) = failure {
        return Err(error);
    }
    commit(session, scope, |live| {
        touch(library, live, META_LAST_IDENTITY_SWEEP)
    })?;
    Ok(deletion_ran)
}

fn list_libraries(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    control: Option<&SyncHandle>,
) -> Result<ListedLibraries, ApiError> {
    let refreshed = refresh_libraries(library, session, scope).map(Step::Settled);
    let listed = match optional("the library list", refreshed)? {
        Step::Settled(listed) => listed,
        Step::Skipped | Step::Failed => {
            return Ok(ListedLibraries {
                no_catalog_library: false,
            });
        }
    };
    if listed.changed {
        announce(session, scope, control, |control| {
            tracing::debug!(target: "library.sync", "announced a changed library list");
            control.shell().libraries_changed();
        });
    }
    Ok(ListedLibraries {
        no_catalog_library: listed.lists_no_catalog_library(),
    })
}

struct ListedLibraries {
    no_catalog_library: bool,
}

fn announce(
    session: &Session,
    scope: &SessionScope,
    control: Option<&SyncHandle>,
    send: impl FnOnce(&SyncHandle),
) {
    if let Some(control) = control
        && session.scope_is_current(scope)
    {
        send(control);
    }
}

fn announce_outcome<T>(
    session: &Session,
    scope: &SessionScope,
    control: Option<&SyncHandle>,
    result: &Result<T, ApiError>,
    send: impl FnOnce(&SyncHandle),
) {
    announce(session, scope, control, send);
    if let Err(error) = result {
        session.note_scoped_error(scope, error);
    }
}

fn walk_membership(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    owe_all: bool,
    control: Option<&SyncHandle>,
    walked_so_far: &mut MembershipReplaced,
) -> Result<(), ApiError> {
    let owed = if owe_all {
        commit(session, scope, |live| {
            library.owe_every_membership(live).map_err(ApiError::from)
        })
    } else {
        Ok(())
    };
    let pass = owed
        .and_then(|()| membership_pass(library, session, scope, control, walked_so_far))
        .map(Step::Settled);
    optional("library membership", pass)?;
    Ok(())
}

fn bootstrap(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    control: Option<&SyncHandle>,
) -> Result<usize, ApiError> {
    if meta(library, META_BOOTSTRAP_DONE)?.as_deref() == Some("1") {
        return Ok(0);
    }

    let catalog_libraries = catalog_library_ids(library)?;
    let phase_started = Instant::now();
    let mut offset = meta(library, META_BOOTSTRAP_OFFSET)?
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0)
        .max(0);
    let mut written = 0;
    let mut watermark = meta(library, META_WATERMARK)?;
    let mut watermark_ids = read_watermark_ids(library)?;

    let mut pages = 0;
    let truncated = loop {
        cancelled(control, session, scope)?;
        if pages >= MAX_BOOTSTRAP_PAGES {
            break true;
        }
        let fetch_started = Instant::now();
        let page = fetch_page(session, scope, |client, user_id| {
            items::fetch_items_page(client, user_id, offset, "DateCreated", "Ascending")
        })?;
        let fetch_ms = fetch_started.elapsed().as_millis() as u64;
        if page.items.is_empty() {
            commit_empty_bootstrap_page(
                library,
                session,
                scope,
                page.total_record_count,
                offset,
                phase_started.elapsed(),
            )?;
            break false;
        }
        advance_watermark_with_ids(&mut watermark, &mut watermark_ids, &page.items);
        let next_offset = offset + page.items.len() as i64;
        let ingest_started = Instant::now();
        let page_changes = commit_catalog_page(library, session, scope, &page, offset)?;
        written += page.items.len();
        offset = next_offset;
        pages += 1;
        if pages == 1 {
            tracing::info!(
                target: "library.sync",
                items = page.items.len(),
                total = page.total_record_count,
                ready_ms = phase_started.elapsed().as_millis() as u64,
                "first catalog page committed; library is ready"
            );
        }
        if !page_changes.is_empty()
            && let Some(control) = control
        {
            control
                .shell()
                .catalog_changed(page_changes, catalog_libraries.clone());
        }
        tracing::debug!(
            target: "library.sync",
            offset,
            total = page.total_record_count,
            fetch_ms,
            ingest_ms = ingest_started.elapsed().as_millis() as u64,
            "bootstrapped a library page"
        );
        if page
            .total_record_count
            .is_some_and(|total| total > 0 && offset >= total)
        {
            break false;
        }
        let received = page.items.len() as i64;
        if items::is_last_page(received, PAGE_SIZE, offset, page.total_record_count) {
            break false;
        }
    };

    commit_bootstrap_watermark(
        library,
        session,
        scope,
        watermark.as_deref(),
        &watermark_ids,
    )?;
    if truncated {
        tracing::warn!(
            target: "library.sync",
            pages,
            offset,
            "stopped bootstrapping at the page cap; resuming next cycle"
        );
        return Ok(written);
    }
    finish_bootstrap(library, session, scope, written)
}

fn commit_catalog_page(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    page: &crate::jellyfin::api::model::ItemsResponse,
    offset: i64,
) -> Result<LibraryChangeBatch, ApiError> {
    let next_offset = (offset + page.items.len() as i64).to_string();
    let total = page
        .total_record_count
        .filter(|total| *total > 0 || offset == 0)
        .map(|total| total.max(0).to_string());
    let mut meta = Vec::with_capacity(3);
    if let Some(total) = total.as_deref() {
        meta.push((META_BOOTSTRAP_TOTAL, total));
    }
    meta.push((META_CATALOG_READY, "1"));
    meta.push((META_BOOTSTRAP_OFFSET, next_offset.as_str()));
    commit(session, scope, |live| {
        Ok(library.ingest_page_with_meta(live, &page.items, &meta)?)
    })
}

fn finish_bootstrap(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    written: usize,
) -> Result<usize, ApiError> {
    commit(session, scope, |live| {
        library.set_meta(live, META_BOOTSTRAP_DONE, "1")?;
        touch(library, live, META_LAST_BOOTSTRAP)
    })?;
    tracing::info!(target: "library.sync", items = written, "library bootstrap complete");
    Ok(written)
}

fn commit_bootstrap_watermark(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    watermark: Option<&str>,
    watermark_ids: &HashSet<String>,
) -> Result<(), ApiError> {
    let Some(watermark) = watermark else {
        return Ok(());
    };
    commit(session, scope, |live| {
        library.set_meta(live, META_WATERMARK, watermark)?;
        write_watermark_ids(library, live, watermark_ids)
    })
}

fn commit_empty_bootstrap_page(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    total_record_count: Option<i64>,
    offset: i64,
    elapsed: Duration,
) -> Result<(), ApiError> {
    commit(session, scope, |live| {
        store_bootstrap_total(library, live, total_record_count, offset)?;
        library.set_meta(live, META_CATALOG_READY, "1")?;
        Ok(())
    })?;
    if offset == 0 {
        tracing::info!(
            target: "library.sync",
            ready_ms = elapsed.as_millis() as u64,
            counted = total_record_count.is_some(),
            "empty catalog page; library is ready"
        );
    }
    Ok(())
}

fn store_bootstrap_total(
    library: &Library,
    live: &Live,
    total: Option<i64>,
    offset: i64,
) -> rusqlite::Result<()> {
    match total {
        Some(total) if total > 0 || offset == 0 => {
            library.set_meta(live, META_BOOTSTRAP_TOTAL, &total.max(0).to_string())
        }
        Some(_) | None => Ok(()),
    }
}

fn incremental(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    changes: &mut LibraryChangeBatch,
    control: Option<&SyncHandle>,
) -> Result<usize, ApiError> {
    let watermark = meta(library, META_WATERMARK)?;
    let known_watermark_ids = read_watermark_ids(library)?;
    let mut offset = 0;
    let mut written = 0;
    let mut newest = watermark.clone();
    let mut newest_ids = known_watermark_ids.clone();

    let mut pages = 0;
    let truncated = loop {
        cancelled(control, session, scope)?;
        if pages >= MAX_INCREMENTAL_PAGES {
            break true;
        }
        let page = fetch_page(session, scope, |client, user_id| {
            items::fetch_items_page(client, user_id, offset, "DateCreated", "Descending")
        })?;
        if page.items.is_empty() {
            break false;
        }
        advance_watermark_with_ids(&mut newest, &mut newest_ids, &page.items);

        let fresh = page
            .items
            .iter()
            .filter(|item| {
                is_incremental_candidate(item, watermark.as_deref(), &known_watermark_ids)
            })
            .cloned()
            .collect::<Vec<_>>();
        let reached_watermark = page.items.iter().any(|item| {
            item.date_created
                .as_deref()
                .zip(watermark.as_deref())
                .is_some_and(|(candidate, watermark)| candidate < watermark)
                || item.date_created.is_none()
        });
        let page_changes = commit(session, scope, |live| {
            library.ingest_page(live, &fresh).map_err(ApiError::from)
        })?;
        written += fresh.len();
        changes.merge(page_changes);
        pages += 1;

        let received = page.items.len() as i64;
        offset += received;
        if reached_watermark
            || items::is_last_page(received, PAGE_SIZE, offset, page.total_record_count)
        {
            break false;
        }
    };

    if truncated {
        commit(session, scope, |live| {
            library
                .set_meta(live, META_LAST_BOOTSTRAP, "0")
                .map_err(ApiError::from)
        })?;
        tracing::warn!(
            target: "library.sync",
            pages,
            offset,
            "stopped incremental sync at the page cap; keeping the previous watermark and scheduling a full catalog refresh"
        );
        return Ok(written);
    }

    if let Some(newest) = newest {
        commit(session, scope, |live| {
            library.set_meta(live, META_WATERMARK, &newest)?;
            write_watermark_ids(library, live, &newest_ids)
        })?;
    }
    Ok(written)
}

struct IdentityWalk {
    refreshed: usize,
    seen: HashSet<String>,
    answer: IdentityAnswer,
}

#[derive(Clone, Copy)]
enum IdentityAnswer {
    Incomplete,
    Listed,
    EmptyCountingZero,
    EmptyNotCountedZero,
}

#[derive(Clone, Copy)]
enum SweepVerdict {
    Delete,
    ObserveEmpty(u64),
    ForgetEmpty,
    Wait,
}

fn sweep_verdict(
    answer: IdentityAnswer,
    no_catalog_library: bool,
    observed_at: Option<u64>,
    now: u64,
) -> SweepVerdict {
    match answer {
        IdentityAnswer::Incomplete | IdentityAnswer::EmptyNotCountedZero => {
            SweepVerdict::ForgetEmpty
        }
        IdentityAnswer::Listed => SweepVerdict::Delete,
        IdentityAnswer::EmptyCountingZero if no_catalog_library => SweepVerdict::Delete,
        IdentityAnswer::EmptyCountingZero => match observed_at.and_then(|at| now.checked_sub(at)) {
            Some(age) if age < MIN_CONFIRM_GAP.as_secs() => SweepVerdict::Wait,
            Some(age) if age <= MAX_CONFIRM_AGE.as_secs() => SweepVerdict::Delete,
            _ => SweepVerdict::ObserveEmpty(now),
        },
    }
}

fn apply_sweep_verdict(
    library: &Library,
    live: &Live,
    verdict: SweepVerdict,
    seen: &HashSet<String>,
) -> Result<Option<LibraryChangeBatch>, ApiError> {
    let written = match verdict {
        SweepVerdict::Wait => return Ok(None),
        SweepVerdict::ObserveEmpty(at) => library
            .set_meta(live, META_EMPTY_SWEEP_AT, &at.to_string())
            .map(|()| None),
        SweepVerdict::ForgetEmpty => library
            .set_meta(live, META_EMPTY_SWEEP_AT, "")
            .map(|()| None),
        SweepVerdict::Delete => library
            .retain_ids_setting_meta(
                live,
                seen,
                &[(META_SWEEP_OWED, "0"), (META_EMPTY_SWEEP_AT, "")],
            )
            .map(Some),
    };
    written.map_err(ApiError::from)
}

fn walk_identity(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    control: Option<&SyncHandle>,
    changes: &mut LibraryChangeBatch,
) -> Result<IdentityWalk, ApiError> {
    let mut offset = 0;
    let mut refreshed = 0;
    let mut seen = HashSet::new();
    let mut pages = 0;
    let mut counted_zero = false;
    let mut expected_total: Option<i64> = None;
    let truncated = loop {
        cancelled(control, session, scope)?;
        if pages >= MAX_IDENTITY_PAGES {
            break true;
        }
        let page = fetch_page(session, scope, |client, user_id| {
            items::fetch_identity_page(client, user_id, offset, IDENTITY_PAGE_SIZE)
        })?;
        if let Some(total) = page.total_record_count {
            expected_total = Some(expected_total.map_or(total, |current| current.max(total)));
        }
        if page.items.is_empty() {
            counted_zero = page.total_record_count == Some(0);
            break false;
        }
        seen.extend(
            page.items
                .iter()
                .map(|item| item.id.clone())
                .filter(|id| !id.trim().is_empty()),
        );
        let records = page
            .items
            .iter()
            .filter_map(|item| {
                item.user_data
                    .as_ref()
                    .map(|user_data| UserDataRecord::from_dto(&item.id, user_data))
            })
            .collect::<Vec<_>>();
        let changed = commit(session, scope, |live| {
            library
                .apply_user_data(live, &records)
                .map_err(ApiError::from)
        })?;
        refreshed += changed.item_ids.len();
        changes.merge(changed);
        let received = page.items.len() as i64;
        offset += received;
        pages += 1;
        if items::is_last_page(
            received,
            IDENTITY_PAGE_SIZE,
            offset,
            page.total_record_count,
        ) {
            break false;
        }
    };
    let answer = identity_answer(
        truncated,
        seen.len(),
        expected_total,
        counted_zero,
        pages,
        offset,
    );
    Ok(IdentityWalk {
        refreshed,
        seen,
        answer,
    })
}

fn identity_answer(
    truncated: bool,
    seen_count: usize,
    expected_total: Option<i64>,
    counted_zero: bool,
    pages: usize,
    offset: i64,
) -> IdentityAnswer {
    if truncated {
        tracing::warn!(
            target: "library.sync",
            pages,
            offset,
            "stopped the identity sweep at the page cap; skipping the deletion pass"
        );
        return IdentityAnswer::Incomplete;
    }
    if let Some(counted) = expected_total
        && (seen_count as i64) < counted
    {
        tracing::warn!(
            target: "library.sync",
            listed = seen_count,
            counted,
            "the identity sweep listed fewer titles than the server counted; skipping the deletion pass"
        );
        return IdentityAnswer::Incomplete;
    }
    if seen_count > 0 {
        IdentityAnswer::Listed
    } else if counted_zero {
        IdentityAnswer::EmptyCountingZero
    } else {
        IdentityAnswer::EmptyNotCountedZero
    }
}

fn advance_watermark_with_ids(
    watermark: &mut Option<String>,
    ids: &mut HashSet<String>,
    items: &[crate::jellyfin::api::model::BaseItemDto],
) {
    for item in items {
        match (item.date_created.as_deref(), watermark.as_deref()) {
            (Some(candidate), Some(current)) if candidate > current => {
                *watermark = Some(candidate.to_string());
                ids.clear();
                ids.insert(item.id.clone());
            }
            (Some(candidate), Some(current)) if candidate == current => {
                ids.insert(item.id.clone());
            }
            (Some(candidate), None) => {
                *watermark = Some(candidate.to_string());
                ids.clear();
                ids.insert(item.id.clone());
            }
            _ => {}
        }
    }
}

fn read_watermark_ids(library: &Library) -> Result<HashSet<String>, ApiError> {
    Ok(meta(library, META_WATERMARK_IDS)?
        .and_then(|value| serde_json::from_str::<Vec<String>>(&value).ok())
        .unwrap_or_default()
        .into_iter()
        .collect())
}

fn write_watermark_ids(
    library: &Library,
    live: &Live,
    ids: &HashSet<String>,
) -> Result<(), ApiError> {
    let mut ids = ids.iter().cloned().collect::<Vec<_>>();
    ids.sort_unstable();
    Ok(library.set_meta(live, META_WATERMARK_IDS, &encoded(&ids)?)?)
}

fn encoded(value: &impl serde::Serialize) -> Result<String, ApiError> {
    serde_json::to_string(value)
        .map_err(|error| ApiError::Storage(format!("could not encode a sync marker: {error}")))
}

fn is_newer(candidate: Option<&str>, watermark: Option<&str>) -> bool {
    match (candidate, watermark) {
        (Some(candidate), Some(watermark)) => candidate > watermark,
        (Some(_), None) => true,
        (None, _) => false,
    }
}

fn is_incremental_candidate(
    item: &crate::jellyfin::api::model::BaseItemDto,
    watermark: Option<&str>,
    known_watermark_ids: &HashSet<String>,
) -> bool {
    is_newer(item.date_created.as_deref(), watermark)
        || (item.date_created.as_deref() == watermark && !known_watermark_ids.contains(&item.id))
}

fn due(library: &Library, key: &str, interval: Duration) -> Result<bool, ApiError> {
    let Some(last) = meta(library, key)?.and_then(|value| value.parse::<u64>().ok()) else {
        return Ok(true);
    };
    Ok(now_unix().saturating_sub(last) >= interval.as_secs())
}

fn full_bootstrap_due(library: &Library) -> Result<bool, ApiError> {
    Ok(meta(library, META_BOOTSTRAP_DONE)?.as_deref() == Some("1")
        && due(library, META_LAST_BOOTSTRAP, REBOOTSTRAP_INTERVAL)?)
}

fn meta(library: &Library, key: &str) -> Result<Option<String>, ApiError> {
    library.meta(key).map_err(ApiError::from)
}

fn touch(library: &Library, live: &Live, key: &str) -> Result<(), ApiError> {
    library
        .set_meta(live, key, &now_unix().to_string())
        .map_err(ApiError::from)
}

#[cfg(test)]
mod tests;
