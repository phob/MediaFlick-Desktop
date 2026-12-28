use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension, params, params_from_iter};

use crate::jellyfin::api::model::BaseItemDto;
use crate::jellyfin::session::Live;

use super::model::{CatalogKind, is_synced_kind};
use super::session_store::save_meta;
use super::{
    ItemRecord, Library, LibraryChangeBatch, UserDataRecord, format_utc_timestamp, normalize_ids,
    now_unix,
};

const MAX_EPISODE_SPAN: i64 = 50;
const SQL_ID_CHUNK: usize = 400;

pub struct SeriesProviderIds {
    pub item_id: String,
    pub tvdb_id: Option<String>,
    pub tmdb_id: Option<String>,
}

fn record_change(changes: &mut LibraryChangeBatch, dto: &BaseItemDto) {
    record_change_identity(
        changes,
        &dto.id,
        [
            dto.parent_id.as_deref(),
            dto.series_id.as_deref(),
            dto.season_id.as_deref(),
        ],
    );
}

fn record_change_identity(
    changes: &mut LibraryChangeBatch,
    item_id: &str,
    contexts: [Option<&str>; 3],
) {
    changes.item_ids.push(item_id.to_string());
    for context in contexts.into_iter().flatten() {
        if !context.trim().is_empty() {
            changes.context_ids.push(context.to_string());
        }
    }
}

impl Library {
    pub fn ingest_page(
        &self,
        live: &Live,
        dtos: &[BaseItemDto],
    ) -> rusqlite::Result<LibraryChangeBatch> {
        self.ingest_page_with_meta(live, dtos, &[])
    }

    pub(crate) fn ingest_page_with_meta(
        &self,
        _live: &Live,
        dtos: &[BaseItemDto],
        meta: &[(&str, &str)],
    ) -> rusqlite::Result<LibraryChangeBatch> {
        self.db.with_transaction(|transaction| {
            let mut changes = LibraryChangeBatch::default();
            for dto in dtos {
                let kind = dto.item_type.as_deref().unwrap_or_default();
                if dto.id.trim().is_empty() || !is_synced_kind(kind) {
                    continue;
                }
                let mut moved = upsert_item_if_changed(transaction, &ItemRecord::from_dto(dto))?;
                if let Some(user_data) = &dto.user_data {
                    moved |= upsert_user_data(
                        transaction,
                        &UserDataRecord::from_dto(&dto.id, user_data),
                    )?;
                }
                if moved {
                    record_change(&mut changes, dto);
                }
            }
            for (key, value) in meta {
                save_meta(transaction, key, value)?;
            }
            normalize_ids(&mut changes.item_ids);
            normalize_ids(&mut changes.context_ids);
            Ok(changes)
        })
    }

    pub fn upsert_page(&self, live: &Live, items: &[BaseItemDto]) -> rusqlite::Result<usize> {
        self.ingest_page(live, items)
            .map(|changes| changes.item_ids.len())
    }

    pub fn apply_user_data(
        &self,
        _live: &Live,
        records: &[UserDataRecord],
    ) -> rusqlite::Result<LibraryChangeBatch> {
        self.db.with_transaction(|transaction| {
            let mut changes = LibraryChangeBatch::default();
            let now = now_unix();
            let mut exists_stmt =
                transaction.prepare_cached("SELECT 1 FROM items WHERE jellyfin_id = ?1")?;
            let mut upsert_stmt = transaction.prepare_cached(UPSERT_USER_DATA_SQL)?;
            let mut context_stmt = transaction.prepare_cached(
                "SELECT parent_id, series_id, season_id FROM items WHERE jellyfin_id = ?1",
            )?;
            for record in records {
                if exists_stmt
                    .query_row(params![record.jellyfin_id], |_| Ok(()))
                    .optional()?
                    .is_none()
                {
                    continue;
                }
                let written = upsert_stmt.execute(params![
                    record.jellyfin_id,
                    record.played,
                    record.play_count,
                    record.playback_position_ticks,
                    record.is_favorite,
                    record.played_percentage,
                    record.last_played_date,
                    now,
                ])?;
                if written > 0
                    && let Some((parent_id, series_id, season_id)) = context_stmt
                        .query_row(params![record.jellyfin_id], |row| {
                            Ok((
                                row.get::<_, Option<String>>(0)?,
                                row.get::<_, Option<String>>(1)?,
                                row.get::<_, Option<String>>(2)?,
                            ))
                        })
                        .optional()?
                {
                    record_change_identity(
                        &mut changes,
                        &record.jellyfin_id,
                        [
                            parent_id.as_deref(),
                            series_id.as_deref(),
                            season_id.as_deref(),
                        ],
                    );
                }
            }
            normalize_ids(&mut changes.item_ids);
            normalize_ids(&mut changes.context_ids);
            Ok(changes)
        })
    }

    pub fn retain_ids_setting_meta(
        &self,
        _live: &Live,
        keep: &HashSet<String>,
        meta: &[(&str, &str)],
    ) -> rusqlite::Result<LibraryChangeBatch> {
        let existing = self.all_ids()?;
        self.db.with_transaction(|transaction| {
            let mut changes = LibraryChangeBatch::default();
            delete_missing_from_transaction(transaction, &existing, keep, &mut changes)?;
            for (key, value) in meta {
                save_meta(transaction, key, value)?;
            }
            normalize_ids(&mut changes.item_ids);
            normalize_ids(&mut changes.context_ids);
            Ok(changes)
        })
    }

    pub fn reconcile_children(
        &self,
        _live: &Live,
        parent_id: &str,
        dtos: &[BaseItemDto],
    ) -> rusqlite::Result<LibraryChangeBatch> {
        self.db.with_transaction(|transaction| {
            let existing = child_ids_from_connection(transaction, parent_id)?;
            let mut keep = HashSet::new();
            let mut changes = LibraryChangeBatch::default();

            for dto in dtos {
                let kind = dto.item_type.as_deref().unwrap_or_default();
                if dto.id.trim().is_empty() || !is_synced_kind(kind) {
                    continue;
                }
                keep.insert(dto.id.clone());
                let mut moved = upsert_item_if_changed(transaction, &ItemRecord::from_dto(dto))?;
                if let Some(user_data) = &dto.user_data {
                    moved |= upsert_user_data(
                        transaction,
                        &UserDataRecord::from_dto(&dto.id, user_data),
                    )?;
                }
                if moved {
                    record_change(&mut changes, dto);
                }
            }

            delete_missing_from_transaction(transaction, &existing, &keep, &mut changes)?;
            normalize_ids(&mut changes.item_ids);
            normalize_ids(&mut changes.context_ids);
            Ok(changes)
        })
    }

    pub fn technical_stream_sources(
        &self,
        ids: &[String],
    ) -> rusqlite::Result<Vec<(String, String)>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        self.db.with_connection(|connection| {
            let mut seen = HashSet::new();
            let unique = ids
                .iter()
                .filter(|id| seen.insert(id.as_str()))
                .collect::<Vec<_>>();
            let mut kinds = HashMap::with_capacity(unique.len());
            for chunk in unique.chunks(SQL_ID_CHUNK) {
                let placeholders = vec!["?"; chunk.len()].join(", ");
                let mut stmt = connection.prepare(&format!(
                    "SELECT jellyfin_id, kind FROM items WHERE jellyfin_id IN ({placeholders})"
                ))?;
                let rows = stmt.query_map(params_from_iter(chunk.iter()), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for row in rows {
                    let (item_id, kind) = row?;
                    kinds.insert(item_id, kind);
                }
            }
            let mut series_regular = connection.prepare_cached(
                "SELECT jellyfin_id FROM items INDEXED BY items_series
                 WHERE series_id = ?1 AND kind = 'Episode' AND parent_index_number >= 1
                 ORDER BY parent_index_number ASC, index_number ASC
                 LIMIT 1",
            )?;
            let mut series_fallback = connection.prepare_cached(
                "SELECT jellyfin_id FROM items
                 WHERE kind = 'Episode' AND series_id = ?1
                 ORDER BY parent_index_number IS NULL OR parent_index_number < 1,
                          parent_index_number, index_number
                 LIMIT 1",
            )?;
            let mut season_stmt = connection.prepare_cached(
                "SELECT jellyfin_id FROM items
                 WHERE kind = 'Episode' AND (parent_id = ?1 OR season_id = ?1)
                 ORDER BY index_number LIMIT 1",
            )?;
            let mut sources = Vec::with_capacity(ids.len());
            for id in ids {
                let source = match kinds.get(id).map(String::as_str) {
                    Some("Series") => match series_regular
                        .query_row(params![id], |row| row.get::<_, String>(0))
                        .optional()?
                    {
                        Some(episode_id) => Some(episode_id),
                        None => series_fallback
                            .query_row(params![id], |row| row.get::<_, String>(0))
                            .optional()?,
                    },
                    Some("Season") => season_stmt
                        .query_row(params![id], |row| row.get::<_, String>(0))
                        .optional()?,
                    _ => Some(id.clone()),
                };
                if let Some(source) = source {
                    sources.push((id.clone(), source));
                }
            }
            Ok(sources)
        })
    }

    pub fn catalog_kind(&self, item_id: &str) -> rusqlite::Result<Option<CatalogKind>> {
        let kind = self.db.with_connection(|connection| {
            connection
                .query_row(
                    "SELECT kind FROM items WHERE jellyfin_id = ?1",
                    params![item_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()
        })?;
        Ok(kind.as_deref().and_then(CatalogKind::parse))
    }

    pub fn ids_by_tmdb(
        &self,
        kind: CatalogKind,
        tmdb_ids: &[String],
    ) -> rusqlite::Result<HashMap<String, String>> {
        self.ids_by_provider(kind, "tmdb_id", tmdb_ids)
    }

    pub fn ids_by_tvdb(
        &self,
        kind: CatalogKind,
        tvdb_ids: &[String],
    ) -> rusqlite::Result<HashMap<String, String>> {
        self.ids_by_provider(kind, "tvdb_id", tvdb_ids)
    }

    pub fn series_provider_ids(&self) -> rusqlite::Result<Vec<SeriesProviderIds>> {
        self.db.with_connection(|connection| {
            connection
                .prepare("SELECT jellyfin_id, tvdb_id, tmdb_id FROM items WHERE kind = ?1")?
                .query_map([CatalogKind::Series.as_str()], |row| {
                    Ok(SeriesProviderIds {
                        item_id: row.get(0)?,
                        tvdb_id: row.get(1)?,
                        tmdb_id: row.get(2)?,
                    })
                })?
                .collect()
        })
    }

    pub fn played_by_tmdb(
        &self,
        kind: CatalogKind,
        tmdb_ids: &[String],
    ) -> rusqlite::Result<HashMap<String, bool>> {
        if tmdb_ids.is_empty() {
            return Ok(HashMap::new());
        }
        self.db.with_connection(|connection| {
            let placeholders = vec!["?"; tmdb_ids.len()].join(", ");
            let mut statement = connection.prepare(&format!(
                "SELECT i.tmdb_id, COALESCE(u.played, 0) FROM items i
                 LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
                 WHERE i.kind = ?1 AND i.tmdb_id IN ({placeholders})"
            ))?;
            let arguments = std::iter::once(kind.as_str())
                .chain(tmdb_ids.iter().map(String::as_str))
                .collect::<Vec<_>>();
            let rows = statement
                .query_map(params_from_iter(arguments), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
                })?
                .collect::<rusqlite::Result<HashMap<_, _>>>()?;
            Ok(rows)
        })
    }

    pub fn episode_ids_by_number(
        &self,
        series_ids: &[String],
    ) -> rusqlite::Result<HashMap<(String, i64, i64), String>> {
        if series_ids.is_empty() {
            return Ok(HashMap::new());
        }
        self.db.with_connection(|connection| {
            let mut episodes = HashMap::new();
            for chunk in series_ids.chunks(SQL_ID_CHUNK) {
                let placeholders = vec!["?"; chunk.len()].join(", ");
                let mut statement = connection.prepare(&format!(
                    "SELECT series_id, parent_index_number, index_number, index_number_end, jellyfin_id
                     FROM items INDEXED BY items_series_episodes
                     WHERE kind = 'Episode' AND is_virtual = 0
                       AND parent_index_number IS NOT NULL AND index_number IS NOT NULL
                       AND series_id IN ({placeholders})"
                ))?;
                let rows = statement
                    .query_map(params_from_iter(chunk), |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, Option<i64>>(3)?,
                            row.get::<_, String>(4)?,
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                for (series_id, season, first, end, id) in rows {
                    let last = end
                        .filter(|end| *end > first)
                        .map_or(first, |end| end.min(first + MAX_EPISODE_SPAN));
                    for number in first..=last {
                        episodes.insert((series_id.clone(), season, number), id.clone());
                    }
                }
            }
            Ok(episodes)
        })
    }

    fn ids_by_provider(
        &self,
        kind: CatalogKind,
        column: &str,
        provider_ids: &[String],
    ) -> rusqlite::Result<HashMap<String, String>> {
        if provider_ids.is_empty() {
            return Ok(HashMap::new());
        }
        debug_assert!(matches!(column, "tmdb_id" | "tvdb_id"));
        self.db.with_connection(|connection| {
            let placeholders = vec!["?"; provider_ids.len()].join(", ");
            let mut statement = connection.prepare(&format!(
                "SELECT {column}, jellyfin_id FROM items
                 WHERE kind = ?1 AND {column} IN ({placeholders})"
            ))?;
            let arguments = std::iter::once(kind.as_str())
                .chain(provider_ids.iter().map(String::as_str))
                .collect::<Vec<_>>();
            let rows = statement
                .query_map(params_from_iter(arguments), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<HashMap<_, _>>>()?;
            Ok(rows)
        })
    }

    pub fn forget(&self, _live: &Live, item_id: &str) -> rusqlite::Result<LibraryChangeBatch> {
        self.db.with_transaction(|transaction| {
            let mut changes = LibraryChangeBatch::default();
            delete_items_from_transaction(transaction, &[item_id.to_string()], &mut changes)?;
            normalize_ids(&mut changes.item_ids);
            normalize_ids(&mut changes.context_ids);
            Ok(changes)
        })
    }

    pub fn all_ids(&self) -> rusqlite::Result<HashSet<String>> {
        self.db.with_connection(|connection| {
            let mut statement = connection.prepare("SELECT jellyfin_id FROM items")?;
            let ids = statement
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<HashSet<_>>>()?;
            Ok(ids)
        })
    }

    pub fn set_local_played(
        &self,
        _live: &Live,
        item_id: &str,
        played: bool,
    ) -> rusqlite::Result<()> {
        let now = now_unix();
        let last_played_date = played.then(|| format_utc_timestamp(now));
        self.db.with_connection(|connection| {
            connection.execute(
                SET_LOCAL_PLAYED_SQL,
                params![item_id, played, i64::from(played), last_played_date, now],
            )?;
            Ok(())
        })
    }

    pub fn set_local_favorite(
        &self,
        _live: &Live,
        item_id: &str,
        favorite: bool,
    ) -> rusqlite::Result<()> {
        self.db.with_connection(|connection| {
            connection.execute(
                "INSERT INTO user_data (jellyfin_id, is_favorite, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(jellyfin_id) DO UPDATE SET
                     is_favorite = excluded.is_favorite, updated_at = excluded.updated_at",
                params![item_id, favorite, now_unix()],
            )?;
            Ok(())
        })
    }
}

fn child_ids_from_connection(
    connection: &Connection,
    parent_id: &str,
) -> rusqlite::Result<HashSet<String>> {
    let mut statement = connection.prepare(
        "SELECT jellyfin_id FROM items
         WHERE parent_id = ?1 OR (season_id = ?1 AND kind = 'Episode')",
    )?;
    statement
        .query_map(params![parent_id], |row| row.get::<_, String>(0))?
        .collect()
}

fn delete_missing_from_transaction(
    connection: &Connection,
    existing: &HashSet<String>,
    keep: &HashSet<String>,
    changes: &mut LibraryChangeBatch,
) -> rusqlite::Result<()> {
    let stale = existing.difference(keep).cloned().collect::<Vec<_>>();
    delete_items_from_transaction(connection, &stale, changes)
}

fn delete_items_from_transaction(
    connection: &Connection,
    item_ids: &[String],
    changes: &mut LibraryChangeBatch,
) -> rusqlite::Result<()> {
    for item_id in item_ids {
        let contexts = connection
            .query_row(
                "SELECT parent_id, series_id, season_id FROM items WHERE jellyfin_id = ?1",
                params![item_id],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        let removed =
            connection.execute("DELETE FROM items WHERE jellyfin_id = ?1", params![item_id])?;
        connection.execute(
            "DELETE FROM user_data WHERE jellyfin_id = ?1",
            params![item_id],
        )?;
        if removed > 0 {
            let (parent_id, series_id, season_id) = contexts.unwrap_or_default();
            record_change_identity(
                changes,
                item_id,
                [
                    parent_id.as_deref(),
                    series_id.as_deref(),
                    season_id.as_deref(),
                ],
            );
        }
    }
    Ok(())
}

const SET_LOCAL_PLAYED_SQL: &str =
    "INSERT INTO user_data (jellyfin_id, played, play_count, playback_position_ticks, last_played_date, updated_at)
     VALUES (?1, ?2, ?3, 0, ?4, ?5)
     ON CONFLICT(jellyfin_id) DO UPDATE SET
         played = excluded.played,
         play_count = CASE WHEN excluded.played = 1
             THEN max(user_data.play_count, 1) ELSE 0 END,
         playback_position_ticks = 0,
         last_played_date = CASE WHEN excluded.played = 1
             THEN excluded.last_played_date ELSE user_data.last_played_date END,
         updated_at = excluded.updated_at";

pub(crate) const UPSERT_USER_DATA_SQL: &str =
    "INSERT INTO user_data (jellyfin_id, played, play_count, playback_position_ticks,
         is_favorite, played_percentage, last_played_date, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(jellyfin_id) DO UPDATE SET
         played = excluded.played, play_count = excluded.play_count,
         playback_position_ticks = excluded.playback_position_ticks,
         is_favorite = excluded.is_favorite,
         played_percentage = excluded.played_percentage,
         last_played_date = excluded.last_played_date,
         updated_at = excluded.updated_at
     WHERE played IS NOT excluded.played
         OR play_count IS NOT excluded.play_count
         OR playback_position_ticks IS NOT excluded.playback_position_ticks
         OR is_favorite IS NOT excluded.is_favorite
         OR played_percentage IS NOT excluded.played_percentage
         OR last_played_date IS NOT excluded.last_played_date";

const UPSERT_ITEM_FULL_SQL: &str = "INSERT INTO items (
        jellyfin_id, kind, name, original_title, sort_name, year, premiere_date,
        runtime_ticks, community_rating, official_rating, parent_id, series_id,
        series_name, season_id, index_number, index_number_end, parent_index_number,
        child_count, tmdb_id, imdb_id, tvdb_id, genres, studios, tags, image_tags,
        primary_image_tag, backdrop_image_tag, search_genres, date_created,
        date_last_saved, series_status, is_virtual, synced_at
    ) VALUES (
        ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
        ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33
    )
    ON CONFLICT(jellyfin_id) DO UPDATE SET
        kind = excluded.kind,
        name = excluded.name,
        original_title = excluded.original_title,
        sort_name = excluded.sort_name,
        year = excluded.year,
        premiere_date = excluded.premiere_date,
        runtime_ticks = excluded.runtime_ticks,
        community_rating = excluded.community_rating,
        official_rating = excluded.official_rating,
        parent_id = excluded.parent_id,
        series_id = excluded.series_id,
        series_name = excluded.series_name,
        season_id = excluded.season_id,
        index_number = excluded.index_number,
        index_number_end = excluded.index_number_end,
        parent_index_number = excluded.parent_index_number,
        child_count = excluded.child_count,
        tmdb_id = excluded.tmdb_id,
        imdb_id = excluded.imdb_id,
        tvdb_id = excluded.tvdb_id,
        genres = excluded.genres,
        studios = excluded.studios,
        tags = excluded.tags,
        image_tags = excluded.image_tags,
        primary_image_tag = excluded.primary_image_tag,
        backdrop_image_tag = excluded.backdrop_image_tag,
        search_genres = excluded.search_genres,
        date_created = excluded.date_created,
        date_last_saved = excluded.date_last_saved,
        series_status = excluded.series_status,
        is_virtual = excluded.is_virtual,
        synced_at = excluded.synced_at
    WHERE kind IS NOT excluded.kind
        OR name IS NOT excluded.name
        OR original_title IS NOT excluded.original_title
        OR sort_name IS NOT excluded.sort_name
        OR year IS NOT excluded.year
        OR premiere_date IS NOT excluded.premiere_date
        OR runtime_ticks IS NOT excluded.runtime_ticks
        OR community_rating IS NOT excluded.community_rating
        OR official_rating IS NOT excluded.official_rating
        OR parent_id IS NOT excluded.parent_id
        OR series_id IS NOT excluded.series_id
        OR series_name IS NOT excluded.series_name
        OR season_id IS NOT excluded.season_id
        OR index_number IS NOT excluded.index_number
        OR index_number_end IS NOT excluded.index_number_end
        OR parent_index_number IS NOT excluded.parent_index_number
        OR child_count IS NOT excluded.child_count
        OR tmdb_id IS NOT excluded.tmdb_id
        OR imdb_id IS NOT excluded.imdb_id
        OR tvdb_id IS NOT excluded.tvdb_id
        OR genres IS NOT excluded.genres
        OR studios IS NOT excluded.studios
        OR tags IS NOT excluded.tags
        OR image_tags IS NOT excluded.image_tags
        OR primary_image_tag IS NOT excluded.primary_image_tag
        OR backdrop_image_tag IS NOT excluded.backdrop_image_tag
        OR search_genres IS NOT excluded.search_genres
        OR date_created IS NOT excluded.date_created
        OR date_last_saved IS NOT excluded.date_last_saved
        OR series_status IS NOT excluded.series_status
        OR is_virtual IS NOT excluded.is_virtual";

fn upsert_item_if_changed(connection: &Connection, record: &ItemRecord) -> rusqlite::Result<bool> {
    let written = connection
        .prepare_cached(UPSERT_ITEM_FULL_SQL)?
        .execute(params![
            record.jellyfin_id,
            record.kind,
            record.name,
            record.original_title,
            record.sort_name,
            record.year,
            record.premiere_date,
            record.runtime_ticks,
            record.community_rating,
            record.official_rating,
            record.parent_id,
            record.series_id,
            record.series_name,
            record.season_id,
            record.index_number,
            record.index_number_end,
            record.parent_index_number,
            record.child_count,
            record.tmdb_id,
            record.imdb_id,
            record.tvdb_id,
            record.genres,
            record.studios,
            record.tags,
            record.image_tags,
            record.primary_image_tag,
            record.backdrop_image_tag,
            record.search_genres,
            record.date_created,
            record.date_last_saved,
            record.series_status,
            record.is_virtual,
            now_unix(),
        ])?;
    Ok(written > 0)
}

fn upsert_user_data(connection: &Connection, record: &UserDataRecord) -> rusqlite::Result<bool> {
    let written = connection
        .prepare_cached(UPSERT_USER_DATA_SQL)?
        .execute(params![
            record.jellyfin_id,
            record.played,
            record.play_count,
            record.playback_position_ticks,
            record.is_favorite,
            record.played_percentage,
            record.last_played_date,
            now_unix(),
        ])?;
    Ok(written > 0)
}

#[cfg(test)]
mod tests {
    use super::{CatalogKind, Library};
    use crate::library::test_support::{dto, seeded};

    #[test]
    fn tmdb_ids_resolve_only_within_the_kind_they_were_asked_for() {
        let library = Library::open_in_memory().expect("library");
        library
            .upsert_page(
                &crate::jellyfin::session::Live::for_test(),
                &[
                    dto(r#"{"Id":"m1","Name":"The Matrix","Type":"Movie",
                        "ProviderIds":{"Tmdb":"603"}}"#),
                    dto(r#"{"Id":"s1","Name":"Not The Matrix","Type":"Series",
                        "ProviderIds":{"Tmdb":"603"}}"#),
                    dto(r#"{"Id":"m2","Name":"Arrival","Type":"Movie",
                        "ProviderIds":{"Tmdb":"329865"}}"#),
                ],
            )
            .expect("seed");

        let ids = ["603".to_string(), "329865".to_string(), "1".to_string()];
        let movies = library
            .ids_by_tmdb(CatalogKind::Movie, &ids)
            .expect("movies");
        assert_eq!(movies.get("603").map(String::as_str), Some("m1"));
        assert_eq!(movies.get("329865").map(String::as_str), Some("m2"));
        assert_eq!(movies.get("1"), None);

        let series = library
            .ids_by_tmdb(CatalogKind::Series, &ids)
            .expect("series");
        assert_eq!(series.get("603").map(String::as_str), Some("s1"));
        assert_eq!(series.get("329865"), None);
    }

    #[test]
    fn tvdb_episode_ids_resolve_for_calendar_entries() {
        let library = Library::open_in_memory().expect("library");
        library
            .upsert_page(
                &crate::jellyfin::session::Live::for_test(),
                &[dto(r#"{"Id":"e1","Name":"Half Loop","Type":"Episode",
                    "ProviderIds":{"Tvdb":"5161348"}}"#)],
            )
            .expect("seed");

        let ids = ["5161348".to_string()];
        let episodes = library
            .ids_by_tvdb(CatalogKind::Episode, &ids)
            .expect("episodes");
        assert_eq!(episodes.get("5161348").map(String::as_str), Some("e1"));
        assert!(
            library
                .ids_by_tvdb(CatalogKind::Movie, &ids)
                .expect("movies")
                .is_empty()
        );
    }

    #[test]
    fn episode_ids_resolve_by_series_season_and_number_for_real_files_only() {
        let library = Library::open_in_memory().expect("library");
        library
            .upsert_page(
                &crate::jellyfin::session::Live::for_test(),
                &[
                    dto(r#"{"Id":"e1","Name":"One","Type":"Episode","SeriesId":"s1",
                        "IndexNumber":1,"ParentIndexNumber":1}"#),
                    dto(r#"{"Id":"e2","Name":"Two","Type":"Episode","SeriesId":"s1",
                        "IndexNumber":2,"ParentIndexNumber":2}"#),
                    dto(
                        r#"{"Id":"virtual","Name":"Missing","Type":"Episode","SeriesId":"s1",
                        "IndexNumber":3,"ParentIndexNumber":1,"LocationType":"Virtual"}"#,
                    ),
                    dto(
                        r#"{"Id":"other","Name":"Other","Type":"Episode","SeriesId":"s2",
                        "IndexNumber":1,"ParentIndexNumber":1}"#,
                    ),
                    dto(r#"{"Id":"m1","Name":"Movie","Type":"Movie","SeriesId":"s1",
                        "IndexNumber":4,"ParentIndexNumber":1}"#),
                ],
            )
            .expect("seed");

        let episodes = library
            .episode_ids_by_number(&["s1".to_string()])
            .expect("episodes");
        assert_eq!(
            episodes.get(&("s1".to_string(), 1, 1)).map(String::as_str),
            Some("e1")
        );
        assert_eq!(
            episodes.get(&("s1".to_string(), 2, 2)).map(String::as_str),
            Some("e2")
        );
        assert_eq!(episodes.len(), 2, "{episodes:?}");
        assert!(library.episode_ids_by_number(&[]).expect("none").is_empty());
    }

    #[test]
    fn a_double_episode_answers_for_every_number_it_holds() {
        let library = Library::open_in_memory().expect("library");
        library
            .upsert_page(
                &crate::jellyfin::session::Live::for_test(),
                &[
                    dto(
                        r#"{"Id":"e12","Name":"Pilot","Type":"Episode","SeriesId":"s1",
                        "IndexNumber":1,"IndexNumberEnd":2,"ParentIndexNumber":1}"#,
                    ),
                    dto(
                        r#"{"Id":"e3","Name":"Three","Type":"Episode","SeriesId":"s1",
                        "IndexNumber":3,"IndexNumberEnd":1,"ParentIndexNumber":1}"#,
                    ),
                ],
            )
            .expect("seed");

        let episodes = library
            .episode_ids_by_number(&["s1".to_string()])
            .expect("episodes");
        let number = |episode: i64| {
            episodes
                .get(&("s1".to_string(), 1, episode))
                .map(String::as_str)
        };
        assert_eq!(number(1), Some("e12"));
        assert_eq!(number(2), Some("e12"));
        assert_eq!(number(3), Some("e3"));
        assert_eq!(episodes.len(), 3, "{episodes:?}");
    }

    #[test]
    fn a_double_episode_keeps_its_last_number_and_an_older_row_gains_it() {
        let library = Library::open_in_memory().expect("library");
        let live = crate::jellyfin::session::Live::for_test();
        library
            .upsert_page(
                &live,
                &[dto(
                    r#"{"Id":"e1","Name":"Pilot","Type":"Episode","SeriesId":"s1",
                    "SeasonId":"season1","ParentId":"season1",
                    "IndexNumber":1,"ParentIndexNumber":1}"#,
                )],
            )
            .expect("seed");
        let single = library.children("season1").expect("children");
        assert_eq!(single[0].index_number_end, None);

        library
            .upsert_page(
                &live,
                &[dto(
                    r#"{"Id":"e1","Name":"Pilot","Type":"Episode","SeriesId":"s1",
                    "SeasonId":"season1","ParentId":"season1",
                    "IndexNumber":1,"IndexNumberEnd":2,"ParentIndexNumber":1}"#,
                )],
            )
            .expect("range");

        let ranged = library.children("season1").expect("children");
        assert_eq!(ranged[0].index_number, Some(1));
        assert_eq!(ranged[0].index_number_end, Some(2));
    }

    #[test]
    fn only_movies_series_seasons_and_episodes_enter_the_catalog() {
        let library = Library::open_in_memory().expect("library");
        let changes = library
            .ingest_page(
                &crate::jellyfin::session::Live::for_test(),
                &[
                    dto(r#"{"Id":"person","Name":"Keanu Reeves","Type":"Person"}"#),
                    dto(r#"{"Id":"folder","Name":"Movies","Type":"CollectionFolder"}"#),
                    dto(r#"{"Id":"song","Name":"Song","Type":"Audio"}"#),
                    dto(r#"{"Id":"untyped","Name":"Untyped"}"#),
                    dto(r#"{"Id":"m1","Name":"The Matrix","Type":"Movie"}"#),
                ],
            )
            .expect("ingest");

        assert_eq!(changes.item_ids, ["m1"]);
        assert_eq!(library.stats().total, 1);
        for id in ["person", "folder", "song", "untyped"] {
            assert!(
                library.item(id).expect("query").is_none(),
                "{id} was cached"
            );
        }
    }

    #[test]
    fn child_reconcile_drops_only_the_episodes_the_server_dropped() {
        let library = seeded();
        let live = [dto(
            r#"{"Id":"e2","Name":"Half Loop","Type":"Episode","SeriesId":"s1",
                "ParentId":"season1","SeasonId":"season1",
                "IndexNumber":2,"ParentIndexNumber":1}"#,
        )];

        let changes = library
            .reconcile_children(
                &crate::jellyfin::session::Live::for_test(),
                "season1",
                &live,
            )
            .expect("reconcile");
        assert_eq!(changes.item_ids, ["e1"]);
        let remaining = library.children("season1").expect("children");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, "e2");
        assert!(library.item("m1").expect("query").is_some());
    }

    #[test]
    fn a_local_played_toggle_is_mirrored_and_clears_the_resume_position() {
        let library = seeded();
        library
            .set_local_played(&crate::jellyfin::session::Live::for_test(), "m1", true)
            .expect("played");
        let item = library.item("m1").expect("query").expect("item");
        assert!(item.summary.played);
        assert_eq!(item.summary.position_ticks, 0);
    }

    #[test]
    fn local_played_sets_and_preserves_last_played_date_and_updates_series_aggregates() {
        let library = seeded();
        let live = crate::jellyfin::session::Live::for_test();
        library.set_local_played(&live, "e1", true).expect("played");

        let (played, play_count, position_ticks, played_date): (i64, i64, i64, Option<String>) =
            library
                .with_connection(|conn| {
                    conn.query_row(
                        "SELECT played, play_count, playback_position_ticks, last_played_date
                         FROM user_data WHERE jellyfin_id = 'e1'",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                    )
                })
                .expect("user_data after played");
        assert_eq!(played, 1);
        assert_eq!(play_count, 1);
        assert_eq!(position_ticks, 0);
        let stamped = played_date.expect("last_played_date set");
        assert!(stamped.ends_with('Z'), "{stamped}");

        let (latest_played, unplayed_count): (Option<String>, i64) = library
            .with_connection(|conn| {
                conn.query_row(
                    "SELECT latest_episode_played, unplayed_present_count
                     FROM series_aggregates WHERE series_id = 's1'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
            })
            .expect("series_aggregates after played");
        assert_eq!(latest_played.as_deref(), Some(stamped.as_str()));
        assert_eq!(unplayed_count, 1);

        library
            .set_local_played(&live, "e1", false)
            .expect("unplayed");
        let (unplayed_flag, unplayed_count_row, kept_date): (i64, i64, Option<String>) = library
            .with_connection(|conn| {
                conn.query_row(
                    "SELECT played, play_count, last_played_date
                     FROM user_data WHERE jellyfin_id = 'e1'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
            })
            .expect("user_data after unplayed");
        assert_eq!(unplayed_flag, 0);
        assert_eq!(unplayed_count_row, 0);
        assert_eq!(kept_date.as_deref(), Some(stamped.as_str()));

        let unplayed_after: i64 = library
            .with_connection(|conn| {
                conn.query_row(
                    "SELECT unplayed_present_count FROM series_aggregates WHERE series_id = 's1'",
                    [],
                    |row| row.get(0),
                )
            })
            .expect("series_aggregates after unplayed");
        assert_eq!(unplayed_after, 2);
    }
}
