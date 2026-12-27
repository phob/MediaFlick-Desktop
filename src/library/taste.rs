use super::{CatalogKind, Library};
use crate::discovery::taste::HistoryTitle;
use crate::discovery::{TitleMedia, TitleRef};

impl Library {
    pub fn taste_history(&self) -> rusqlite::Result<Vec<HistoryTitle>> {
        self.db.with_connection(|connection| {
            let mut statement = connection.prepare_cached(
                "SELECT i.kind, CAST(i.tmdb_id AS INTEGER), i.name, u.is_favorite, u.played,
                        u.play_count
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
                    favorite: row.get(3)?,
                    played: row.get(4)?,
                    play_count: row.get(5)?,
                })
            })?;
            rows.collect()
        })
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
