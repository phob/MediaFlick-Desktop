use std::collections::HashSet;

use super::{CatalogKind, Library};
use crate::discovery::ask::AskTitle;
use crate::discovery::taste::HistoryTitle;
use crate::discovery::{DiscoveryTitle, TitleMedia, TitleRef, TitleStatus};

impl Library {
    pub fn taste_history(&self) -> rusqlite::Result<Vec<HistoryTitle>> {
        self.db.with_connection(|connection| {
            let mut statement = connection.prepare_cached(
                "SELECT i.kind, CAST(i.tmdb_id AS INTEGER), i.name, i.year, u.is_favorite,
                        u.played, u.play_count
                 FROM user_data u JOIN items i ON i.jellyfin_id = u.jellyfin_id
                 WHERE i.kind IN ('Movie', 'Series') AND (u.is_favorite = 1 OR u.played = 1)
                   AND CAST(i.tmdb_id AS INTEGER) > 0
                 ORDER BY u.last_played_date DESC, i.name",
            )?;
            let rows = statement.query_map([], |row| {
                let kind = row.get::<_, String>(0)?;
                let media_type = if CatalogKind::parse(&kind) == Some(CatalogKind::Series) {
                    TitleMedia::Tv
                } else {
                    TitleMedia::Movie
                };
                Ok(HistoryTitle {
                    title: TitleRef {
                        media_type,
                        tmdb_id: row.get(1)?,
                    },
                    name: row.get(2)?,
                    year: row.get(3)?,
                    favorite: row.get(4)?,
                    played: row.get(5)?,
                    play_count: row.get(6)?,
                })
            })?;
            rows.collect()
        })
    }

    pub fn taste_shortlist(
        &self,
        limit: usize,
    ) -> rusqlite::Result<Vec<(String, Option<i64>, TitleMedia)>> {
        let history = self.taste_history()?;
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for entry in history.iter().filter(|entry| entry.favorite) {
            if seen.insert(entry.title) {
                out.push((entry.name.clone(), entry.year, entry.title.media_type));
                if out.len() >= limit {
                    return Ok(out);
                }
            }
        }
        for entry in history
            .iter()
            .filter(|entry| !entry.favorite && entry.play_count >= 3)
        {
            if seen.insert(entry.title) {
                out.push((entry.name.clone(), entry.year, entry.title.media_type));
                if out.len() >= limit {
                    return Ok(out);
                }
            }
        }
        Ok(out)
    }

    pub fn unwatched_library_titles(&self, limit: usize) -> rusqlite::Result<Vec<DiscoveryTitle>> {
        self.db.with_connection(|connection| {
            let mut statement = connection.prepare_cached(
                "SELECT i.kind, CAST(i.tmdb_id AS INTEGER), i.jellyfin_id, i.name,
                        i.original_title, i.year, i.community_rating
                 FROM items i
                 LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
                 WHERE i.kind IN ('Movie', 'Series')
                   AND CAST(i.tmdb_id AS INTEGER) > 0
                   AND COALESCE(u.played, 0) = 0
                 ORDER BY COALESCE(i.community_rating, 0) DESC, i.name ASC
                 LIMIT ?1",
            )?;
            let rows = statement.query_map([limit as i64], |row| {
                let kind = row.get::<_, String>(0)?;
                let media_type = if CatalogKind::parse(&kind) == Some(CatalogKind::Series) {
                    TitleMedia::Tv
                } else {
                    TitleMedia::Movie
                };
                Ok(DiscoveryTitle {
                    media_type,
                    tmdb_id: row.get(1)?,
                    library_item_id: Some(row.get(2)?),
                    title: row.get(3)?,
                    original_title: row.get(4)?,
                    year: row.get(5)?,
                    overview: None,
                    poster_path: None,
                    backdrop_path: None,
                    vote_average: row.get(6)?,
                    vote_count: None,
                    status: TitleStatus::Available,
                    status_4k: TitleStatus::Unknown,
                    activity: None,
                    activity_4k: None,
                    played: false,
                })
            })?;
            rows.collect()
        })
    }

    pub fn rejoin_discovery_titles(&self, titles: &mut [AskTitle]) -> rusqlite::Result<()> {
        if titles.is_empty() {
            return Ok(());
        }
        let movies = titles
            .iter()
            .filter(|item| item.title.media_type == TitleMedia::Movie)
            .map(|item| item.title.tmdb_id.to_string())
            .collect::<Vec<_>>();
        let series = titles
            .iter()
            .filter(|item| item.title.media_type == TitleMedia::Tv)
            .map(|item| item.title.tmdb_id.to_string())
            .collect::<Vec<_>>();
        let movie_ids = self.ids_by_tmdb(CatalogKind::Movie, &movies)?;
        let series_ids = self.ids_by_tmdb(CatalogKind::Series, &series)?;
        let movie_played = self.played_by_tmdb(CatalogKind::Movie, &movies)?;
        let series_played = self.played_by_tmdb(CatalogKind::Series, &series)?;
        for item in titles.iter_mut() {
            let key = item.title.tmdb_id.to_string();
            match item.title.media_type {
                TitleMedia::Movie => {
                    item.title.library_item_id = movie_ids.get(&key).cloned();
                    item.title.played = movie_played.get(&key).copied().unwrap_or(false);
                }
                TitleMedia::Tv => {
                    item.title.library_item_id = series_ids.get(&key).cloned();
                    item.title.played = series_played.get(&key).copied().unwrap_or(false);
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::jellyfin::session::Live;
    use crate::library::test_support::dto;
    use crate::library::{Library, UserDataRecord};

    #[test]
    fn history_lists_watched_and_favorite_titles_with_a_tmdb_id_newest_first() {
        let library = Library::open_in_memory().expect("library");
        let live = Live::for_test();
        let item = |id: &str, kind: &str, tmdb: &str| {
            dto(&format!(
                r#"{{"Id":"{id}","Name":"{id}","Type":"{kind}","ProviderIds":{{"Tmdb":"{tmdb}"}}}}"#
            ))
        };
        library
            .upsert_page(
                &live,
                &[
                    item("older", "Movie", "1"),
                    item("newer", "Movie", "2"),
                    item("favorite", "Series", "3"),
                    item("unseen", "Movie", "4"),
                    item("unmatched", "Movie", ""),
                    item("episode", "Episode", "5"),
                ],
            )
            .expect("seed");
        let record = |id: &str, played, is_favorite, date: Option<&str>| UserDataRecord {
            jellyfin_id: id.to_string(),
            played,
            is_favorite,
            last_played_date: date.map(str::to_string),
            ..Default::default()
        };
        library
            .apply_user_data(
                &live,
                &[
                    record("older", true, false, Some("2024-01-01T00:00:00Z")),
                    record("newer", true, false, Some("2026-01-01T00:00:00Z")),
                    record("favorite", false, true, None),
                    record("unseen", false, false, None),
                    record("unmatched", true, false, None),
                    record("episode", true, false, None),
                ],
            )
            .expect("user data");

        let history = library.taste_history().expect("history");

        assert_eq!(
            history
                .iter()
                .map(|entry| (
                    entry.title.media_type.id(),
                    entry.title.tmdb_id,
                    entry.favorite
                ))
                .collect::<Vec<_>>(),
            [("movie", 2, false), ("movie", 1, false), ("tv", 3, true)]
        );
    }
}
