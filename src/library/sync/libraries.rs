use std::collections::HashSet;

use crate::jellyfin::api::{ApiError, items};
use crate::jellyfin::session::{Session, SessionScope};
use crate::library::catalog_libraries::MembershipReplaced;
use crate::library::libraries::{LibraryId, LibraryRegistry, MediaLibrary, Membership};
use crate::library::{Library, TitleKind};

use super::{
    IDENTITY_PAGE_SIZE, MAX_IDENTITY_PAGES, Step, SyncHandle, cancelled, commit, fetch_page,
    opened, optional,
};

pub(super) struct LibraryList {
    pub(super) libraries: Vec<MediaLibrary>,
    pub(super) changed: bool,
}

impl LibraryList {
    pub(super) fn lists_no_catalog_library(&self) -> bool {
        self.libraries
            .iter()
            .all(|entry| entry.catalog_title().is_none())
    }
}

pub(super) fn refresh_libraries(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
) -> Result<LibraryList, ApiError> {
    let views = scope.fetch(items::fetch_user_views)?;
    let (libraries, replaced, unusable) = commit(session, scope, |live| {
        let views = opened(live, views)?;
        let mut seen = HashSet::new();
        let mut unusable = Vec::new();
        let libraries = views
            .iter()
            .filter_map(|view| {
                let parsed = MediaLibrary::from_view(view);
                if parsed.is_none() {
                    unusable.push(view.id.clone());
                }
                parsed
            })
            .filter(|parsed| seen.insert(parsed.id.clone()))
            .collect::<Vec<_>>();
        let replaced = library.replace_libraries(live, &libraries)?;
        Ok((libraries, replaced, unusable))
    })?;
    for id in unusable {
        tracing::warn!(target: "library.sync", id, "skipped a library with an unusable id");
    }
    Ok(LibraryList {
        libraries,
        changed: replaced.listing_changed,
    })
}

pub(super) fn catalog_library_ids(library: &Library) -> Result<Vec<String>, ApiError> {
    let registry = library.libraries()?;
    let LibraryRegistry::Known(libraries) = registry else {
        return Ok(Vec::new());
    };
    Ok(libraries
        .iter()
        .filter(|entry| entry.catalog_title().is_some())
        .map(|entry| entry.id.as_str().to_string())
        .collect())
}

pub(super) fn membership_pass(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    control: Option<&SyncHandle>,
    walked_so_far: &mut MembershipReplaced,
) -> Result<(), ApiError> {
    let registry = library.libraries()?;
    let LibraryRegistry::Known(libraries) = registry else {
        return Ok(());
    };
    let due = libraries
        .into_iter()
        .filter(|entry| entry.membership != Membership::Current)
        .filter_map(|entry| Some((entry.catalog_title()?, entry.id)));
    for (title, id) in due {
        let walk = refresh_membership(library, session, scope, &id, title, control);
        let rate_limited = matches!(walk, Err(ApiError::RateLimited { .. }));
        let step = format!("the membership of library {}", id.as_str());
        if let Step::Settled(walked) = optional(&step, walk)? {
            walked_so_far.merge(walked);
        }
        if rate_limited {
            break;
        }
    }
    Ok(())
}

fn refresh_membership(
    library: &Library,
    session: &Session,
    scope: &SessionScope,
    library_id: &LibraryId,
    title: TitleKind,
    control: Option<&SyncHandle>,
) -> Result<Step<MembershipReplaced>, ApiError> {
    let Some(ids) = member_ids(session, scope, library_id, title, control)? else {
        return Ok(Step::Skipped);
    };
    if ids.is_empty() {
        tracing::debug!(target: "library.sync", library = library_id.as_str(), "the server listed no titles in a library; keeping its membership");
    }
    commit(session, scope, |live| {
        Ok(Step::Settled(
            library.replace_membership(live, library_id, &ids)?,
        ))
    })
}

fn member_ids(
    session: &Session,
    scope: &SessionScope,
    library_id: &LibraryId,
    title: TitleKind,
    control: Option<&SyncHandle>,
) -> Result<Option<HashSet<String>>, ApiError> {
    let mut ids = HashSet::new();
    let mut offset = 0;
    let mut server_count = None;
    for _ in 0..MAX_IDENTITY_PAGES {
        cancelled(control, session, scope)?;
        let page = fetch_page(session, scope, |client, user_id| {
            items::fetch_library_member_ids(
                client,
                user_id,
                library_id.as_str(),
                title.into(),
                offset,
                IDENTITY_PAGE_SIZE,
            )
        })?;
        let counted = *server_count.get_or_insert(page.total_record_count);
        let received = page.items.len() as i64;
        offset += received;
        ids.extend(
            page.items
                .into_iter()
                .map(|item| item.id)
                .filter(|id| !id.trim().is_empty()),
        );
        if received == 0
            || items::is_last_page(
                received,
                IDENTITY_PAGE_SIZE,
                offset,
                page.total_record_count,
            )
        {
            if let Some(counted) = counted
                && (ids.len() as i64) < counted
            {
                tracing::warn!(
                    target: "library.sync",
                    library = library_id.as_str(),
                    listed = ids.len(),
                    counted,
                    "a library membership walk listed fewer titles than the server counted; keeping its membership"
                );
                return Ok(None);
            }
            return Ok(Some(ids));
        }
    }
    tracing::warn!(
        target: "library.sync",
        library = library_id.as_str(),
        offset,
        "stopped a library membership walk at the page cap; keeping its membership"
    );
    Ok(None)
}
