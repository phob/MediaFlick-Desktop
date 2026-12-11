use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, params_from_iter};

use super::{ItemSql, SUMMARY_COLUMNS, fts_match_expression, summary_row, summary_row_at};
use crate::library::{
    CatalogKind, ItemPage, ItemQuery, ItemSort, ItemSummary, SortDirection, WatchFilter,
};

pub(super) fn uses_single_pass_query(query: &ItemQuery) -> bool {
    query
        .search
        .as_deref()
        .and_then(fts_match_expression)
        .is_some()
        || matches!(query.watched, Some(WatchFilter::InProgress))
        || matches!(
            query.sort,
            ItemSort::Random { .. } | ItemSort::EpisodeAdded | ItemSort::DatePlayed
        )
}

pub(super) fn query_and_count_single_pass(
    connection: &Connection,
    query: &ItemQuery,
) -> rusqlite::Result<ItemPage> {
    let limit = query.limit.clamp(1, 500);
    let offset = query.offset.max(0);
    let mut page = query_single_pass_inner(connection, query, limit, offset)?;
    if page.items.is_empty() && offset > 0 {
        page.total = super::count_items(connection, query)?;
    }
    Ok(page)
}

fn query_single_pass_inner(
    connection: &Connection,
    query: &ItemQuery,
    limit: i64,
    offset: i64,
) -> rusqlite::Result<ItemPage> {
    if let Some(search) = query.search.as_deref().and_then(fts_match_expression)
        && let Some(result) =
            try_unfiltered_fts_page_with_count(connection, query, &search, limit, offset)?
    {
        return Ok(result);
    }
    if let Some(items) = try_date_played_desc_fast(connection, query)? {
        let total = super::count_items(connection, query)?;
        return Ok(ItemPage { items, total });
    }
    let plan = super::page_query_plan(query);
    let ItemSql {
        from_clause,
        where_clause,
        order,
        has_search,
        mut arguments,
    } = super::query_base(query, plan);
    if has_search {
        arguments.push(SqlValue::Integer(limit));
        arguments.push(SqlValue::Integer(offset));
        let sql = format!(
            "WITH matched AS MATERIALIZED (
                 SELECT i.id AS page_id, bm25({}) AS score
                 {from_clause}{where_clause}
             ),
             counted AS (SELECT count(*) AS total FROM matched),
             page AS (
                 SELECT page_id, score FROM matched
                 ORDER BY score ASC, page_id ASC
                 LIMIT ? OFFSET ?
             )
             SELECT (SELECT total FROM counted), {SUMMARY_COLUMNS}
             FROM page
             JOIN items i ON i.id = page.page_id
             LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
             LEFT JOIN series_aggregates sa ON sa.series_id = i.jellyfin_id
             ORDER BY page.score ASC, page.page_id ASC",
            fts_table_for(query)
        );
        return read_counted_page(connection, &sql, &arguments);
    }
    if let ItemSort::Random { seed } = query.sort
        && !plan.user_data
        && !plan.series_aggregates
    {
        return query_single_pass_random(
            connection,
            &from_clause,
            &where_clause,
            arguments,
            seed,
            limit,
            offset,
        );
    }
    arguments.push(SqlValue::Integer(limit));
    arguments.push(SqlValue::Integer(offset));
    let sql = format!(
        "WITH matched AS MATERIALIZED (
             SELECT i.id AS page_id
             {from_clause}{where_clause}
         ),
         counted AS (SELECT count(*) AS total FROM matched),
         page AS (
             SELECT i.id AS page_id
             FROM matched m
             JOIN items i ON i.id = m.page_id
             {}
             {}
             ORDER BY {order}
             LIMIT ? OFFSET ?
         )
         SELECT (SELECT total FROM counted), {SUMMARY_COLUMNS}
         FROM page
         JOIN items i ON i.id = page.page_id
         LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
         LEFT JOIN series_aggregates sa ON sa.series_id = i.jellyfin_id
         ORDER BY {order}",
        if plan.user_data {
            "LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id"
        } else {
            ""
        },
        if plan.series_aggregates {
            "LEFT JOIN series_aggregates sa ON sa.series_id = i.jellyfin_id"
        } else {
            ""
        },
    );
    read_counted_page(connection, &sql, &arguments)
}

fn query_single_pass_random(
    connection: &Connection,
    from_clause: &str,
    where_clause: &str,
    mut arguments: Vec<SqlValue>,
    seed: u32,
    limit: i64,
    offset: i64,
) -> rusqlite::Result<ItemPage> {
    let seed_value = SqlValue::Integer(i64::from(seed));
    arguments.push(seed_value.clone());
    arguments.push(SqlValue::Integer(limit));
    arguments.push(SqlValue::Integer(offset));
    arguments.push(seed_value);
    let sql = format!(
        "WITH matched AS MATERIALIZED (
             SELECT i.id AS page_id
             {from_clause}{where_clause}
         ),
         counted AS (SELECT count(*) AS total FROM matched),
         page AS (
             SELECT m.page_id
             FROM matched m
             ORDER BY mediaflick_shuffle(m.page_id, ?), m.page_id ASC
             LIMIT ? OFFSET ?
         )
         SELECT (SELECT total FROM counted), {SUMMARY_COLUMNS}
         FROM page
         JOIN items i ON i.id = page.page_id
         LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
         LEFT JOIN series_aggregates sa ON sa.series_id = i.jellyfin_id
         ORDER BY mediaflick_shuffle(i.id, ?), i.id ASC"
    );
    read_counted_page(connection, &sql, &arguments)
}

fn try_unfiltered_fts_page_with_count(
    connection: &Connection,
    query: &ItemQuery,
    search: &str,
    limit: i64,
    offset: i64,
) -> rusqlite::Result<Option<ItemPage>> {
    if !is_unfiltered_top_level_all(query) {
        return Ok(None);
    }
    let sql = format!(
        "WITH hits AS MATERIALIZED (
             SELECT rowid AS page_id, bm25(catalog_search_fts) AS score
             FROM catalog_search_fts
             WHERE catalog_search_fts MATCH ?1
         ),
         counted AS (SELECT count(*) AS total FROM hits),
         page AS (
             SELECT page_id, score FROM hits
             ORDER BY score ASC, page_id ASC
             LIMIT ?2 OFFSET ?3
         )
         SELECT (SELECT total FROM counted), {SUMMARY_COLUMNS}
         FROM page
         JOIN items i ON i.id = page.page_id
         LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
         LEFT JOIN series_aggregates sa ON sa.series_id = i.jellyfin_id
         ORDER BY page.score ASC, page.page_id ASC"
    );
    let args = [
        SqlValue::Text(search.to_string()),
        SqlValue::Integer(limit),
        SqlValue::Integer(offset),
    ];
    read_counted_page(connection, &sql, &args).map(Some)
}

fn read_counted_page(
    connection: &Connection,
    sql: &str,
    arguments: &[SqlValue],
) -> rusqlite::Result<ItemPage> {
    let mut statement = connection.prepare_cached(sql)?;
    let mut rows = statement.query(params_from_iter(arguments.iter()))?;
    let mut total = 0_i64;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        total = row.get(0)?;
        items.push(summary_row_at(row, 1)?);
    }
    Ok(ItemPage { items, total })
}

pub(super) fn is_unfiltered_top_level_all(query: &ItemQuery) -> bool {
    let kinds = query.kinds.kinds();
    let has_both = kinds.contains(&CatalogKind::Movie)
        && kinds.contains(&CatalogKind::Series)
        && kinds.len() == 2;
    has_both
        && query.library.is_none()
        && query.genre.is_none()
        && query.studio.is_none()
        && query.tag.is_none()
        && query.release_decade.is_none()
        && query.watched.is_none()
        && query.official_rating.is_none()
        && query.series_status.is_none()
        && query.favorite.is_none()
}

pub(super) fn fts_table_for(query: &ItemQuery) -> &'static str {
    let kinds = query.kinds.kinds();
    if kinds
        .iter()
        .all(|kind| matches!(kind, CatalogKind::Movie | CatalogKind::Series))
    {
        "catalog_search_fts"
    } else {
        "items_fts"
    }
}

fn has_no_extra_filters(query: &ItemQuery) -> bool {
    query.search.is_none()
        && query.genre.is_none()
        && query.studio.is_none()
        && query.tag.is_none()
        && query.release_decade.is_none()
        && query.watched.is_none()
        && query.official_rating.is_none()
        && query.series_status.is_none()
        && query.favorite.is_none()
}

fn kind_literals_sql(kinds: &[CatalogKind]) -> String {
    kinds
        .iter()
        .map(|kind| format!("'{}'", kind.as_str()))
        .collect::<Vec<_>>()
        .join(", ")
}

pub(super) fn try_play_count_desc_fast(
    connection: &Connection,
    query: &ItemQuery,
) -> rusqlite::Result<Option<Vec<ItemSummary>>> {
    let descending = matches!(
        query
            .direction
            .unwrap_or_else(|| query.sort.natural_direction()),
        SortDirection::Descending
    );
    if !matches!(query.sort, ItemSort::PlayCount) || !descending || !has_no_extra_filters(query) {
        return Ok(None);
    }
    let limit = query.limit.clamp(1, 500);
    let offset = query.offset.max(0);
    let end = offset.saturating_add(limit);
    if end <= 0 || end > 2000 {
        return Ok(None);
    }
    let kinds = query.kinds.kinds();
    let kind_literals = kind_literals_sql(&kinds);
    let lib_join = if query.library.is_some() {
        "JOIN item_libraries l ON l.item_id = i.jellyfin_id AND l.library_id = ?1"
    } else {
        ""
    };
    let Some(cutoff) = fetch_play_count_cutoff(connection, query, &kind_literals, lib_join, end)?
    else {
        return Ok(None);
    };
    fetch_play_count_page(
        connection,
        query,
        &kind_literals,
        lib_join,
        cutoff,
        limit,
        offset,
    )
    .map(Some)
}

pub(super) fn try_date_played_desc_fast(
    connection: &Connection,
    query: &ItemQuery,
) -> rusqlite::Result<Option<Vec<ItemSummary>>> {
    let descending = matches!(
        query
            .direction
            .unwrap_or_else(|| query.sort.natural_direction()),
        SortDirection::Descending
    );
    let kinds = query.kinds.kinds();
    if !matches!(query.sort, ItemSort::DatePlayed)
        || !descending
        || !has_no_extra_filters(query)
        || kinds.contains(&CatalogKind::Series)
    {
        return Ok(None);
    }
    let limit = query.limit.clamp(1, 500);
    let offset = query.offset.max(0);
    let end = offset.saturating_add(limit);
    if end <= 0 || end > 2000 {
        return Ok(None);
    }
    let kind_literals = kind_literals_sql(&kinds);
    let lib_join = if query.library.is_some() {
        "JOIN item_libraries l ON l.item_id = i.jellyfin_id AND l.library_id = ?1"
    } else {
        ""
    };
    let Some(cutoff) = fetch_date_played_cutoff(connection, query, &kind_literals, lib_join, end)?
    else {
        return Ok(None);
    };
    fetch_date_played_page(
        connection,
        query,
        &kind_literals,
        lib_join,
        &cutoff,
        limit,
        offset,
    )
    .map(Some)
}

fn fetch_date_played_cutoff(
    connection: &Connection,
    query: &ItemQuery,
    kind_literals: &str,
    lib_join: &str,
    end: i64,
) -> rusqlite::Result<Option<String>> {
    let mut cutoff_args = Vec::new();
    if let Some(library) = &query.library {
        cutoff_args.push(SqlValue::Text(library.as_str().to_string()));
    }
    cutoff_args.push(SqlValue::Integer(end - 1));
    let cutoff_param = if query.library.is_some() { "?2" } else { "?1" };
    let cutoff_sql = format!(
        "SELECT u.last_played_date
         FROM user_data u INDEXED BY user_data_last_played_desc
         JOIN items i ON i.jellyfin_id = u.jellyfin_id
         {lib_join}
         WHERE u.last_played_date IS NOT NULL AND i.kind IN ({kind_literals})
         ORDER BY u.last_played_date DESC
         LIMIT 1 OFFSET {cutoff_param}"
    );
    let mut stmt = connection.prepare_cached(&cutoff_sql)?;
    let mut rows = stmt.query(params_from_iter(cutoff_args.iter()))?;
    match rows.next()? {
        Some(row) => row.get::<_, Option<String>>(0),
        None => Ok(None),
    }
}

fn fetch_date_played_page(
    connection: &Connection,
    query: &ItemQuery,
    kind_literals: &str,
    lib_join: &str,
    cutoff: &str,
    limit: i64,
    offset: i64,
) -> rusqlite::Result<Vec<ItemSummary>> {
    let mut page_args = Vec::new();
    if let Some(library) = &query.library {
        page_args.push(SqlValue::Text(library.as_str().to_string()));
    }
    page_args.push(SqlValue::Text(cutoff.to_string()));
    page_args.push(SqlValue::Integer(limit));
    page_args.push(SqlValue::Integer(offset));
    let (c_idx, l_idx, o_idx) = if query.library.is_some() {
        ("?2", "?3", "?4")
    } else {
        ("?1", "?2", "?3")
    };
    let page_sql = format!(
        "WITH page AS (
             SELECT i.id AS page_id
             FROM user_data u INDEXED BY user_data_last_played_desc
             JOIN items i ON i.jellyfin_id = u.jellyfin_id
             {lib_join}
             WHERE u.last_played_date IS NOT NULL AND u.last_played_date >= {c_idx}
               AND i.kind IN ({kind_literals})
             ORDER BY u.last_played_date DESC NULLS LAST, i.sort_name COLLATE NOCASE ASC, i.id ASC
             LIMIT {l_idx} OFFSET {o_idx}
         )
         SELECT {SUMMARY_COLUMNS}
         FROM page
         JOIN items i ON i.id = page.page_id
         LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
         LEFT JOIN series_aggregates sa ON sa.series_id = i.jellyfin_id
         ORDER BY u.last_played_date DESC NULLS LAST, i.sort_name COLLATE NOCASE ASC, i.id ASC"
    );
    let mut stmt = connection.prepare_cached(&page_sql)?;
    stmt.query_map(params_from_iter(page_args.iter()), summary_row)?
        .collect()
}

fn reverse_indexed_spec(sort: ItemSort) -> Option<(&'static str, &'static str)> {
    match sort {
        ItemSort::ReleaseDate => Some(("items_kind_year", "year")),
        ItemSort::CommunityRating => Some(("items_kind_rating", "community_rating")),
        ItemSort::Runtime => Some(("items_kind_runtime", "runtime_ticks")),
        ItemSort::DateAdded => Some(("items_kind_added", "date_created")),
        _ => None,
    }
}

struct ReverseSortQuery<'a> {
    library: Option<&'a str>,
    index_name: &'static str,
    kind: &'static str,
    column: &'static str,
    lib_filter: &'static str,
    order: String,
}

impl ReverseSortQuery<'_> {
    fn fetch_slice(
        &self,
        connection: &Connection,
        null_predicate: &str,
        limit: i64,
        offset: i64,
    ) -> rusqlite::Result<Vec<ItemSummary>> {
        let mut args = Vec::new();
        let (l_idx, o_idx) = if let Some(library) = self.library {
            args.push(SqlValue::Text(library.to_string()));
            ("?2", "?3")
        } else {
            ("?1", "?2")
        };
        args.push(SqlValue::Integer(limit));
        args.push(SqlValue::Integer(offset));
        let sql = format!(
            "WITH page AS (
                 SELECT i.id AS page_id
                 FROM items i INDEXED BY {}
                 WHERE i.kind = '{}' AND {null_predicate}{}
                 ORDER BY {}
                 LIMIT {l_idx} OFFSET {o_idx}
             )
             SELECT {SUMMARY_COLUMNS}
             FROM page
             JOIN items i ON i.id = page.page_id
             LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
             LEFT JOIN series_aggregates sa ON sa.series_id = i.jellyfin_id
             ORDER BY {}",
            self.index_name, self.kind, self.lib_filter, self.order, self.order
        );
        let mut stmt = connection.prepare_cached(&sql)?;
        stmt.query_map(params_from_iter(args.iter()), summary_row)?
            .collect()
    }

    fn count_non_null(&self, connection: &Connection) -> rusqlite::Result<i64> {
        let mut args = Vec::new();
        if let Some(library) = self.library {
            args.push(SqlValue::Text(library.to_string()));
        }
        let sql = format!(
            "SELECT count(*)
             FROM items i INDEXED BY {}
             WHERE i.kind = '{}' AND i.{} IS NOT NULL{}",
            self.index_name, self.kind, self.column, self.lib_filter
        );
        connection
            .prepare_cached(&sql)?
            .query_row(params_from_iter(args.iter()), |row| row.get(0))
    }
}

pub(super) fn try_reverse_indexed_sort_fast(
    connection: &Connection,
    query: &ItemQuery,
) -> rusqlite::Result<Option<Vec<ItemSummary>>> {
    let Some((index_name, column)) = reverse_indexed_spec(query.sort) else {
        return Ok(None);
    };
    let ascending = matches!(
        query
            .direction
            .unwrap_or_else(|| query.sort.natural_direction()),
        SortDirection::Ascending
    );
    let kinds = query.kinds.kinds();
    if !ascending || kinds.len() != 1 || !has_no_extra_filters(query) {
        return Ok(None);
    }
    let limit = query.limit.clamp(1, 500);
    let offset = query.offset.max(0);
    let spec = ReverseSortQuery {
        library: query
            .library
            .as_ref()
            .map(crate::library::libraries::LibraryId::as_str),
        index_name,
        kind: kinds[0].as_str(),
        column,
        lib_filter: if query.library.is_some() {
            " AND EXISTS (SELECT 1 FROM item_libraries l WHERE l.library_id = ?1 AND l.item_id = i.jellyfin_id)"
        } else {
            ""
        },
        order: query.sort.order_clause(SortDirection::Ascending),
    };
    let mut items = spec.fetch_slice(
        connection,
        &format!("i.{column} IS NOT NULL"),
        limit,
        offset,
    )?;
    let received = i64::try_from(items.len()).unwrap_or(limit);
    if received < limit {
        let null_offset = if received > 0 || offset == 0 {
            0
        } else {
            offset.saturating_sub(spec.count_non_null(connection)?)
        };
        let remaining = limit - received;
        items.extend(spec.fetch_slice(
            connection,
            &format!("i.{column} IS NULL"),
            remaining,
            null_offset,
        )?);
    }
    Ok(Some(items))
}

fn fetch_play_count_cutoff(
    connection: &Connection,
    query: &ItemQuery,
    kind_literals: &str,
    lib_join: &str,
    end: i64,
) -> rusqlite::Result<Option<i64>> {
    let mut cutoff_args = Vec::new();
    if let Some(library) = &query.library {
        cutoff_args.push(SqlValue::Text(library.as_str().to_string()));
    }
    cutoff_args.push(SqlValue::Integer(end - 1));
    let cutoff_param = if query.library.is_some() { "?2" } else { "?1" };
    let cutoff_sql = format!(
        "SELECT u.play_count
         FROM user_data u INDEXED BY user_data_play_count_desc
         JOIN items i ON i.jellyfin_id = u.jellyfin_id
         {lib_join}
         WHERE u.play_count > 0 AND i.kind IN ({kind_literals})
         ORDER BY u.play_count DESC
         LIMIT 1 OFFSET {cutoff_param}"
    );
    let mut stmt = connection.prepare_cached(&cutoff_sql)?;
    let mut rows = stmt.query(params_from_iter(cutoff_args.iter()))?;
    match rows.next()? {
        Some(row) => Ok(Some(row.get::<_, i64>(0)?).filter(|count| *count > 0)),
        None => Ok(None),
    }
}

fn fetch_play_count_page(
    connection: &Connection,
    query: &ItemQuery,
    kind_literals: &str,
    lib_join: &str,
    cutoff: i64,
    limit: i64,
    offset: i64,
) -> rusqlite::Result<Vec<ItemSummary>> {
    let mut page_args = Vec::new();
    if let Some(library) = &query.library {
        page_args.push(SqlValue::Text(library.as_str().to_string()));
    }
    page_args.push(SqlValue::Integer(cutoff));
    page_args.push(SqlValue::Integer(limit));
    page_args.push(SqlValue::Integer(offset));
    let (c_idx, l_idx, o_idx) = if query.library.is_some() {
        ("?2", "?3", "?4")
    } else {
        ("?1", "?2", "?3")
    };
    let page_sql = format!(
        "WITH page AS (
             SELECT i.id AS page_id
             FROM user_data u INDEXED BY user_data_play_count_desc
             JOIN items i ON i.jellyfin_id = u.jellyfin_id
             {lib_join}
             WHERE u.play_count > 0 AND u.play_count >= {c_idx} AND i.kind IN ({kind_literals})
             ORDER BY u.play_count DESC NULLS LAST, i.sort_name COLLATE NOCASE ASC, i.id ASC
             LIMIT {l_idx} OFFSET {o_idx}
         )
         SELECT {SUMMARY_COLUMNS}
         FROM page
         JOIN items i ON i.id = page.page_id
         LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
         LEFT JOIN series_aggregates sa ON sa.series_id = i.jellyfin_id
         ORDER BY COALESCE(u.play_count, 0) DESC NULLS LAST, i.sort_name COLLATE NOCASE ASC, i.id ASC"
    );
    let mut stmt = connection.prepare_cached(&page_sql)?;
    stmt.query_map(params_from_iter(page_args.iter()), summary_row)?
        .collect()
}
