use std::collections::{HashMap, HashSet};
use std::num::TryFromIntError;

use rusqlite::types::Type;
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::app::ids::valid_opaque_id;
use crate::library::Library;
use crate::preferences::AccountKey;

use super::franchises::{FranchiseMembership, FranchiseSnapshot};
use super::{CanonicalIdentity, CollectionSnapshot, MediaType, NormalizedTitle};

const FRANCHISE_REFRESH_KEY: &str = "movie-franchises";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct RefreshState {
    pub last_attempt: Option<i64>,
    pub last_success: Option<i64>,
    pub latest_failure: Option<String>,
    pub next_due: Option<i64>,
    pub initialized: bool,
}

pub struct SnapshotRepository<'a> {
    library: &'a Library,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct FranchiseResolutionPlan {
    pub stale_movie_ids: Vec<u64>,
    pub known_collection_ids: Vec<u64>,
}

impl<'a> SnapshotRepository<'a> {
    pub fn new(library: &'a Library) -> Self {
        Self { library }
    }

    pub fn commit_profile(
        &self,
        account: &AccountKey,
        snapshot: &CollectionSnapshot,
    ) -> rusqlite::Result<()> {
        validate_snapshot(snapshot)?;
        let items = normalized_items(&snapshot.items);
        self.library.with_transaction(|transaction| {
            transaction.execute(
                "DELETE FROM collection_snapshots
                 WHERE server_id = ?1 AND user_id = ?2
                   AND profile_id = ?3 AND revision = ?4",
                params![
                    account.server_id(),
                    account.user_id(),
                    snapshot.profile_id,
                    snapshot.revision
                ],
            )?;
            transaction.execute(
                "INSERT INTO collection_snapshots (
                    server_id, user_id, profile_id, revision, committed_at, item_count
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    account.server_id(),
                    account.user_id(),
                    snapshot.profile_id,
                    snapshot.revision,
                    snapshot.committed_at,
                    items.len() as i64
                ],
            )?;
            let mut insert_item = transaction.prepare_cached(
                "INSERT INTO collection_snapshot_items (
                    server_id, user_id, profile_id, revision, media_type, tmdb_id, title,
                    original_title, year, overview, release_date, source_order, poster_path,
                    backdrop_path, adult
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 0)",
            )?;
            for item in &items {
                insert_item.execute(params![
                    account.server_id(),
                    account.user_id(),
                    snapshot.profile_id,
                    snapshot.revision,
                    item.identity.media_type.identity_name(),
                    i64_from_id(item.identity.tmdb_id)?,
                    item.title,
                    item.original_title,
                    item.year,
                    item.overview,
                    item.release_date,
                    item.source_order,
                    item.poster_path,
                    item.backdrop_path
                ])?;
            }
            Ok(())
        })
    }

    pub fn profile(
        &self,
        account: &AccountKey,
        profile_id: &str,
        revision: &str,
    ) -> rusqlite::Result<Option<CollectionSnapshot>> {
        self.library.with_connection(|connection| {
            let committed_at = connection
                .query_row(
                    "SELECT committed_at FROM collection_snapshots
                     WHERE server_id = ?1 AND user_id = ?2
                       AND profile_id = ?3 AND revision = ?4",
                    params![account.server_id(), account.user_id(), profile_id, revision],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(committed_at) = committed_at else {
                return Ok(None);
            };
            let mut statement = connection.prepare(
                "SELECT media_type, tmdb_id, title, original_title, year, overview,
                        release_date, source_order, poster_path, backdrop_path, adult
                 FROM collection_snapshot_items
                 WHERE server_id = ?1 AND user_id = ?2
                   AND profile_id = ?3 AND revision = ?4
                 ORDER BY source_order ASC",
            )?;
            let items = statement
                .query_map(
                    params![account.server_id(), account.user_id(), profile_id, revision],
                    title_from_row,
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(Some(CollectionSnapshot {
                profile_id: profile_id.to_string(),
                revision: revision.to_string(),
                committed_at,
                items,
            }))
        })
    }

    pub fn has_account_results(&self, account: &AccountKey) -> rusqlite::Result<bool> {
        self.library.with_connection(|connection| {
            connection.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM collection_snapshots
                    WHERE server_id = ?1 AND user_id = ?2
                    UNION ALL
                    SELECT 1 FROM franchise_snapshots
                    WHERE server_id = ?1 AND user_id = ?2
                 )",
                params![account.server_id(), account.user_id()],
                |row| row.get(0),
            )
        })
    }

    pub fn title(
        &self,
        account: &AccountKey,
        media_type: MediaType,
        tmdb_id: u64,
    ) -> rusqlite::Result<Option<NormalizedTitle>> {
        let tmdb_id = i64_from_id(tmdb_id)?;
        self.library.with_connection(|connection| {
            connection
                .query_row(
                    "SELECT media_type, tmdb_id, title, original_title, year, overview,
                            release_date, source_order, poster_path, backdrop_path, adult
                     FROM (
                         SELECT media_type, tmdb_id, title, original_title, year, overview,
                                release_date, source_order, poster_path, backdrop_path, adult,
                                0 AS source_kind
                         FROM collection_snapshot_items
                         WHERE server_id = ?1 AND user_id = ?2
                           AND media_type = ?3 AND tmdb_id = ?4
                         UNION ALL
                         SELECT media_type, tmdb_id, title, original_title, year, overview,
                                release_date, source_order, poster_path, backdrop_path, adult,
                                1 AS source_kind
                         FROM franchise_snapshot_items
                         WHERE server_id = ?1 AND user_id = ?2
                           AND media_type = ?3 AND tmdb_id = ?4
                     )
                     ORDER BY source_kind, source_order
                     LIMIT 1",
                    params![
                        account.server_id(),
                        account.user_id(),
                        media_type.identity_name(),
                        tmdb_id
                    ],
                    title_from_row,
                )
                .optional()
        })
    }

    pub fn remove_profile(&self, account: &AccountKey, profile_id: &str) -> rusqlite::Result<()> {
        self.library.with_transaction(|transaction| {
            transaction.execute(
                "DELETE FROM collection_snapshots
                 WHERE server_id = ?1 AND user_id = ?2 AND profile_id = ?3",
                params![account.server_id(), account.user_id(), profile_id],
            )?;
            transaction.execute(
                "DELETE FROM collection_refresh_state
                 WHERE server_id = ?1 AND user_id = ?2 AND profile_id = ?3",
                params![account.server_id(), account.user_id(), profile_id],
            )?;
            Ok(())
        })
    }

    pub fn remove_revision(
        &self,
        account: &AccountKey,
        profile_id: &str,
        revision: &str,
    ) -> rusqlite::Result<()> {
        self.library.with_connection(|connection| {
            connection.execute(
                "DELETE FROM collection_snapshots
                 WHERE server_id = ?1 AND user_id = ?2
                   AND profile_id = ?3 AND revision = ?4",
                params![account.server_id(), account.user_id(), profile_id, revision],
            )?;
            Ok(())
        })
    }

    pub fn remove_unreferenced_revisions(
        &self,
        account: &AccountKey,
        active: &HashMap<String, String>,
    ) -> rusqlite::Result<usize> {
        self.library.with_transaction(|transaction| {
            let mut statement = transaction.prepare(
                "SELECT profile_id, revision FROM collection_snapshots
                 WHERE server_id = ?1 AND user_id = ?2",
            )?;
            let rows = statement
                .query_map(params![account.server_id(), account.user_id()], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            drop(statement);
            let mut removed = 0;
            let mut delete_stmt = transaction.prepare_cached(
                "DELETE FROM collection_snapshots
                 WHERE server_id = ?1 AND user_id = ?2
                   AND profile_id = ?3 AND revision = ?4",
            )?;
            for (profile_id, revision) in rows {
                if active.get(&profile_id) == Some(&revision) {
                    continue;
                }
                removed += delete_stmt.execute(params![
                    account.server_id(),
                    account.user_id(),
                    profile_id,
                    revision
                ])?;
            }
            Ok(removed)
        })
    }

    pub fn refresh_state(
        &self,
        account: &AccountKey,
        profile_id: &str,
    ) -> rusqlite::Result<RefreshState> {
        self.library.with_connection(|connection| {
            connection
                .query_row(
                    "SELECT last_attempt, last_success, latest_failure, next_due, initialized
                     FROM collection_refresh_state
                     WHERE server_id = ?1 AND user_id = ?2 AND profile_id = ?3",
                    params![account.server_id(), account.user_id(), profile_id],
                    |row| {
                        Ok(RefreshState {
                            last_attempt: row.get(0)?,
                            last_success: row.get(1)?,
                            latest_failure: row.get(2)?,
                            next_due: row.get(3)?,
                            initialized: row.get(4)?,
                        })
                    },
                )
                .optional()
                .map(Option::unwrap_or_default)
        })
    }

    pub fn save_refresh_state(
        &self,
        account: &AccountKey,
        profile_id: &str,
        state: &RefreshState,
    ) -> rusqlite::Result<()> {
        self.library.with_connection(|connection| {
            upsert_refresh_state(connection, account, profile_id, state)
        })
    }

    pub fn franchise_refresh_state(&self, account: &AccountKey) -> rusqlite::Result<RefreshState> {
        self.refresh_state(account, FRANCHISE_REFRESH_KEY)
    }

    pub fn save_franchise_refresh_failure(
        &self,
        account: &AccountKey,
        attempted_at: i64,
    ) -> rusqlite::Result<bool> {
        const FAILURE: &str = "Results unavailable";
        let mut state = self.franchise_refresh_state(account)?;
        let status_changed = !state.initialized && state.latest_failure.as_deref() != Some(FAILURE);
        state.last_attempt = Some(attempted_at);
        state.latest_failure = Some(FAILURE.to_string());
        self.save_refresh_state(account, FRANCHISE_REFRESH_KEY, &state)?;
        Ok(status_changed)
    }

    pub fn clear_failure_backoff(&self, account: &AccountKey) -> rusqlite::Result<()> {
        self.library.with_connection(|connection| {
            connection.execute(
                "UPDATE collection_refresh_state
                 SET last_attempt = NULL
                 WHERE server_id = ?1 AND user_id = ?2 AND latest_failure IS NOT NULL",
                params![account.server_id(), account.user_id()],
            )?;
            Ok(())
        })
    }

    pub fn franchise_resolution_plan(
        &self,
        account: &AccountKey,
        owned_tmdb_ids: &[u64],
        stale_before: i64,
    ) -> rusqlite::Result<FranchiseResolutionPlan> {
        self.library.with_connection(|connection| {
            let mut statement = connection.prepare(
                "SELECT tmdb_id, collection_id, resolved_at
                 FROM franchise_movie_membership
                 WHERE server_id = ?1 AND user_id = ?2",
            )?;
            let mapped =
                statement.query_map(params![account.server_id(), account.user_id()], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })?;
            let mut rows = HashMap::new();
            for row in mapped {
                let (tmdb_id, collection_id, resolved_at) = row?;
                rows.insert(tmdb_id, (collection_id, resolved_at));
            }
            let mut plan = FranchiseResolutionPlan::default();
            let mut known = HashSet::new();
            for tmdb_id in owned_tmdb_ids {
                let sql_id = i64_from_id(*tmdb_id)?;
                match rows.get(&sql_id) {
                    Some((collection_id, resolved_at)) if *resolved_at > stale_before => {
                        if let Some(collection_id) = collection_id {
                            known.insert(u64_from_sql(*collection_id)?);
                        }
                    }
                    _ => plan.stale_movie_ids.push(*tmdb_id),
                }
            }
            plan.known_collection_ids = known.into_iter().collect();
            plan.known_collection_ids.sort_unstable();
            Ok(plan)
        })
    }

    pub fn commit_franchise_resolution(
        &self,
        account: &AccountKey,
        snapshots: &[FranchiseSnapshot],
        memberships: &[FranchiseMembership],
        refreshed_at: i64,
    ) -> rusqlite::Result<()> {
        self.library.with_transaction(|transaction| {
            {
                let mut membership_stmt = transaction.prepare_cached(
                    "INSERT INTO franchise_movie_membership (
                         server_id, user_id, tmdb_id, collection_id, resolved_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(server_id, user_id, tmdb_id) DO UPDATE SET
                         collection_id = excluded.collection_id,
                         resolved_at = excluded.resolved_at",
                )?;
                for membership in memberships {
                    membership_stmt.execute(params![
                        account.server_id(),
                        account.user_id(),
                        i64_from_id(membership.tmdb_id)?,
                        membership.collection_id.map(i64_from_id).transpose()?,
                        refreshed_at,
                    ])?;
                }
            }
            transaction
                .prepare_cached(
                    "DELETE FROM franchise_snapshots WHERE server_id = ?1 AND user_id = ?2",
                )?
                .execute(params![account.server_id(), account.user_id()])?;
            {
                let mut header_stmt = transaction.prepare_cached(
                    "INSERT INTO franchise_snapshots (
                        server_id, user_id, tmdb_collection_id, name, poster_path,
                        backdrop_path, committed_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )?;
                let mut item_stmt = transaction.prepare_cached(
                    "INSERT INTO franchise_snapshot_items (
                        server_id, user_id, tmdb_collection_id, media_type, tmdb_id, title,
                        original_title, year, overview, release_date, source_order, poster_path,
                        backdrop_path, adult
                     ) VALUES (?1, ?2, ?3, 'movie', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0)",
                )?;
                for snapshot in snapshots {
                    let collection_id = i64_from_id(snapshot.collection_id)?;
                    header_stmt.execute(params![
                        account.server_id(),
                        account.user_id(),
                        collection_id,
                        snapshot.name,
                        snapshot.poster_path,
                        snapshot.backdrop_path,
                        snapshot.committed_at
                    ])?;
                    for item in normalized_items(&snapshot.items) {
                        item_stmt.execute(params![
                            account.server_id(),
                            account.user_id(),
                            collection_id,
                            i64_from_id(item.identity.tmdb_id)?,
                            item.title,
                            item.original_title,
                            item.year,
                            item.overview,
                            item.release_date,
                            item.source_order,
                            item.poster_path,
                            item.backdrop_path
                        ])?;
                    }
                }
            }
            upsert_refresh_state(
                transaction,
                account,
                FRANCHISE_REFRESH_KEY,
                &RefreshState {
                    last_attempt: Some(refreshed_at),
                    last_success: Some(refreshed_at),
                    latest_failure: None,
                    next_due: None,
                    initialized: true,
                },
            )?;
            Ok(())
        })
    }

    pub fn franchise_for_movie(
        &self,
        account: &AccountKey,
        tmdb_id: u64,
    ) -> rusqlite::Result<Option<(u64, String)>> {
        let tmdb_id = i64_from_id(tmdb_id)?;
        self.library.with_connection(|connection| {
            let mut stmt = connection.prepare_cached(
                "SELECT f.tmdb_collection_id, f.name
                 FROM franchise_snapshot_items fi
                 JOIN franchise_snapshots f
                   ON f.server_id = fi.server_id
                  AND f.user_id = fi.user_id
                  AND f.tmdb_collection_id = fi.tmdb_collection_id
                 WHERE fi.server_id = ?1
                   AND fi.user_id = ?2
                   AND fi.media_type = 'movie'
                   AND fi.tmdb_id = ?3
                 ORDER BY f.name COLLATE NOCASE, f.tmdb_collection_id
                 LIMIT 1",
            )?;
            let found = stmt
                .query_row(
                    params![account.server_id(), account.user_id(), tmdb_id],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()?;
            found
                .map(|(collection_id, name)| Ok((u64_from_sql(collection_id)?, name)))
                .transpose()
        })
    }

    pub fn franchises(&self, account: &AccountKey) -> rusqlite::Result<Vec<FranchiseSnapshot>> {
        self.library.with_connection(|connection| {
            let mut headers = connection.prepare(
                "SELECT tmdb_collection_id, name, poster_path, backdrop_path, committed_at
                 FROM franchise_snapshots
                 WHERE server_id = ?1 AND user_id = ?2 ORDER BY name COLLATE NOCASE",
            )?;
            let rows = headers
                .query_map(params![account.server_id(), account.user_id()], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            drop(headers);

            let mut statement = connection.prepare(
                "SELECT tmdb_collection_id, media_type, tmdb_id, title, original_title,
                        year, overview, release_date, source_order, poster_path,
                        backdrop_path, adult
                 FROM franchise_snapshot_items
                 WHERE server_id = ?1 AND user_id = ?2
                 ORDER BY tmdb_collection_id, source_order ASC",
            )?;
            let mut items_by_collection = HashMap::<i64, Vec<NormalizedTitle>>::new();
            let items = statement
                .query_map(params![account.server_id(), account.user_id()], |row| {
                    Ok((row.get::<_, i64>(0)?, title_from_row_at(row, 1)?))
                })?;
            for item in items {
                let (collection_id, item) = item?;
                items_by_collection
                    .entry(collection_id)
                    .or_default()
                    .push(item);
            }
            drop(statement);

            rows.into_iter()
                .map(|(id, name, poster_path, backdrop_path, committed_at)| {
                    Ok(FranchiseSnapshot {
                        collection_id: u64_from_sql(id)?,
                        name,
                        poster_path,
                        backdrop_path,
                        committed_at,
                        items: items_by_collection.remove(&id).unwrap_or_default(),
                    })
                })
                .collect()
        })
    }

    pub fn franchise(
        &self,
        account: &AccountKey,
        collection_id: u64,
    ) -> rusqlite::Result<Option<FranchiseSnapshot>> {
        let collection_id = i64_from_id(collection_id)?;
        self.library.with_connection(|connection| {
            let header = connection
                .query_row(
                    "SELECT name, poster_path, backdrop_path, committed_at
                     FROM franchise_snapshots
                     WHERE server_id = ?1 AND user_id = ?2 AND tmdb_collection_id = ?3",
                    params![account.server_id(), account.user_id(), collection_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, Option<String>>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, i64>(3)?,
                        ))
                    },
                )
                .optional()?;
            let Some((name, poster_path, backdrop_path, committed_at)) = header else {
                return Ok(None);
            };
            let mut statement = connection.prepare(
                "SELECT media_type, tmdb_id, title, original_title, year, overview,
                        release_date, source_order, poster_path, backdrop_path, adult
                 FROM franchise_snapshot_items
                 WHERE server_id = ?1 AND user_id = ?2 AND tmdb_collection_id = ?3
                 ORDER BY source_order ASC",
            )?;
            let items = statement
                .query_map(
                    params![account.server_id(), account.user_id(), collection_id],
                    title_from_row,
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(Some(FranchiseSnapshot {
                collection_id: u64_from_sql(collection_id)?,
                name,
                poster_path,
                backdrop_path,
                committed_at,
                items,
            }))
        })
    }

    pub fn remove_account(&self, account: &AccountKey) -> rusqlite::Result<()> {
        self.library.with_transaction(|transaction| {
            for table in [
                "collection_snapshots",
                "collection_refresh_state",
                "franchise_snapshots",
                "franchise_movie_membership",
            ] {
                transaction.execute(
                    &format!("DELETE FROM {table} WHERE server_id = ?1 AND user_id = ?2"),
                    params![account.server_id(), account.user_id()],
                )?;
            }
            Ok(())
        })
    }
}

fn validate_snapshot(snapshot: &CollectionSnapshot) -> rusqlite::Result<()> {
    if !valid_opaque_id(&snapshot.profile_id) || !valid_opaque_id(&snapshot.revision) {
        return Err(rusqlite::Error::InvalidParameterName(
            "invalid collection profile or revision id".to_string(),
        ));
    }
    Ok(())
}

fn upsert_refresh_state(
    connection: &rusqlite::Connection,
    account: &AccountKey,
    profile_id: &str,
    state: &RefreshState,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO collection_refresh_state (
            server_id, user_id, profile_id, last_attempt, last_success,
            latest_failure, next_due, initialized
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(server_id, user_id, profile_id) DO UPDATE SET
            last_attempt = excluded.last_attempt,
            last_success = excluded.last_success,
            latest_failure = excluded.latest_failure,
            next_due = excluded.next_due,
            initialized = excluded.initialized",
        params![
            account.server_id(),
            account.user_id(),
            profile_id,
            state.last_attempt,
            state.last_success,
            state.latest_failure,
            state.next_due,
            state.initialized
        ],
    )?;
    Ok(())
}

fn normalized_items(items: &[NormalizedTitle]) -> Vec<NormalizedTitle> {
    let mut identities = HashSet::new();
    let mut items = items
        .iter()
        .filter(|item| !item.adult && identities.insert(item.identity.clone()))
        .cloned()
        .collect::<Vec<_>>();
    items.sort_by_key(|item| item.source_order);
    items
}

fn title_from_row(row: &Row<'_>) -> rusqlite::Result<NormalizedTitle> {
    title_from_row_at(row, 0)
}

fn title_from_row_at(row: &Row<'_>, offset: usize) -> rusqlite::Result<NormalizedTitle> {
    let media_type = match row.get::<_, String>(offset)?.as_str() {
        "movie" => MediaType::Movie,
        "series" => MediaType::Series,
        value => return Err(text_conversion_error(value)),
    };
    Ok(NormalizedTitle {
        identity: CanonicalIdentity::new(media_type, u64_from_sql(row.get(offset + 1)?)?)
            .ok_or_else(|| text_conversion_error("mixed"))?,
        title: row.get(offset + 2)?,
        original_title: row.get(offset + 3)?,
        year: row.get(offset + 4)?,
        overview: row.get(offset + 5)?,
        release_date: row.get(offset + 6)?,
        source_order: row.get(offset + 7)?,
        poster_path: row.get(offset + 8)?,
        backdrop_path: row.get(offset + 9)?,
        adult: row.get(offset + 10)?,
    })
}

fn i64_from_id(id: u64) -> rusqlite::Result<i64> {
    i64::try_from(id).map_err(integer_conversion_error)
}

fn u64_from_sql(id: i64) -> rusqlite::Result<u64> {
    u64::try_from(id).map_err(integer_conversion_error)
}

fn integer_conversion_error(error: TryFromIntError) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(error))
}

fn text_conversion_error(value: &str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        0,
        Type::Text,
        format!("unsupported media type {value}").into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account() -> AccountKey {
        AccountKey::new("server", "user").expect("account")
    }

    fn title(id: u64, order: u32, adult: bool) -> NormalizedTitle {
        NormalizedTitle {
            identity: CanonicalIdentity::new(MediaType::Movie, id).expect("identity"),
            title: format!("Movie {id}"),
            original_title: None,
            year: Some(2020),
            overview: String::new(),
            release_date: Some("2020-01-01".to_string()),
            source_order: order,
            poster_path: None,
            backdrop_path: None,
            adult,
        }
    }

    #[test]
    fn complete_snapshots_commit_atomically_and_drop_duplicates_and_adult_rows() {
        let library = Library::open_in_memory().expect("library");
        let repository = SnapshotRepository::new(&library);
        let snapshot = CollectionSnapshot {
            profile_id: "a".repeat(16),
            revision: "b".repeat(16),
            committed_at: 10,
            items: vec![
                title(2, 2, false),
                title(1, 1, false),
                title(1, 3, false),
                title(3, 4, true),
            ],
        };
        repository
            .commit_profile(&account(), &snapshot)
            .expect("commit");
        let loaded = repository
            .profile(&account(), &snapshot.profile_id, &snapshot.revision)
            .expect("load")
            .expect("snapshot");
        assert_eq!(
            loaded
                .items
                .iter()
                .map(|item| item.identity.tmdb_id)
                .collect::<Vec<_>>(),
            vec![1, 2]
        );
        assert_eq!(
            repository
                .title(&account(), MediaType::Movie, 1)
                .expect("title lookup")
                .expect("matching title")
                .title,
            "Movie 1"
        );
        assert!(
            repository
                .title(
                    &AccountKey::new("server", "other").expect("other account"),
                    MediaType::Movie,
                    1,
                )
                .expect("isolated lookup")
                .is_none()
        );
    }

    #[test]
    fn franchise_for_movie_matches_full_scan_and_account_isolation() {
        let library = Library::open_in_memory().expect("library");
        let repository = SnapshotRepository::new(&library);
        let snapshots = vec![
            FranchiseSnapshot {
                collection_id: 20,
                name: "Zulu Collection".to_string(),
                poster_path: None,
                backdrop_path: None,
                committed_at: 10,
                items: vec![title(603, 0, false), title(604, 1, false)],
            },
            FranchiseSnapshot {
                collection_id: 10,
                name: "alpha collection".to_string(),
                poster_path: None,
                backdrop_path: None,
                committed_at: 10,
                items: vec![title(603, 0, false)],
            },
        ];
        repository
            .commit_franchise_resolution(
                &account(),
                &snapshots,
                &[
                    FranchiseMembership {
                        tmdb_id: 603,
                        collection_id: Some(10),
                    },
                    FranchiseMembership {
                        tmdb_id: 999,
                        collection_id: None,
                    },
                ],
                10,
            )
            .expect("commit franchises");

        assert_eq!(
            repository
                .franchise_for_movie(&account(), 603)
                .expect("shared movie"),
            Some((10, "alpha collection".to_string()))
        );
        assert_eq!(
            repository
                .franchise_for_movie(&account(), 604)
                .expect("second movie"),
            Some((20, "Zulu Collection".to_string()))
        );
        assert_eq!(
            repository
                .franchise_for_movie(&account(), 999)
                .expect("unmatched"),
            None
        );
        assert_eq!(
            repository
                .franchise_for_movie(&AccountKey::new("server", "other").expect("other"), 603)
                .expect("other account"),
            None
        );
    }
}
