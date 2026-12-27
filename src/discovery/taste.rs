use std::collections::{HashMap, HashSet};

use serde::Serialize;

use super::{DiscoveryTitle, TitleRef};

const MAX_LIKED_SEEDS: usize = 5;
const MAX_SEEDS: usize = 8;
const ROW_LIMIT: usize = 20;
const MIN_ROW: usize = 4;
const REWATCH_PLAYS: i64 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryTitle {
    pub title: TitleRef,
    pub name: String,
    pub year: Option<i64>,
    pub favorite: bool,
    pub played: bool,
    pub play_count: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum ForYouReason {
    Picked,
    Liked,
    Watched,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seed {
    pub title: TitleRef,
    pub name: String,
    pub reason: ForYouReason,
}

#[derive(Debug, Clone, PartialEq, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ForYouRow {
    pub reason: ForYouReason,
    pub because: Option<String>,
    pub titles: Vec<DiscoveryTitle>,
}

pub fn seeds(newest_first: &[HistoryTitle], dismissed: &HashSet<TitleRef>, day: u64) -> Vec<Seed> {
    let known = newest_first
        .iter()
        .filter(|entry| !dismissed.contains(&entry.title));
    let (mut liked, mut watched): (Vec<_>, Vec<_>) = known.partition(|entry| entry.favorite);
    if !liked.is_empty() {
        let turn = usize::try_from(day).unwrap_or(0) % liked.len();
        liked.rotate_left(turn);
        liked.truncate(MAX_LIKED_SEEDS);
    }
    watched.retain(|entry| entry.played);
    watched.sort_by_key(|entry| entry.play_count < REWATCH_PLAYS);
    watched.truncate(MAX_SEEDS - liked.len());
    let seed = |reason| {
        move |entry: &HistoryTitle| Seed {
            title: entry.title,
            name: entry.name.clone(),
            reason,
        }
    };
    liked
        .into_iter()
        .map(seed(ForYouReason::Liked))
        .chain(watched.into_iter().map(seed(ForYouReason::Watched)))
        .collect()
}

pub fn hidden(history: &[HistoryTitle], dismissed: &HashSet<TitleRef>) -> HashSet<TitleRef> {
    history
        .iter()
        .filter(|entry| entry.played)
        .map(|entry| entry.title)
        .chain(dismissed.iter().copied())
        .collect()
}

pub fn votes(answers: &[(Seed, Vec<DiscoveryTitle>)]) -> HashMap<TitleRef, usize> {
    let mut votes = HashMap::new();
    for (_, titles) in answers {
        for key in titles
            .iter()
            .map(DiscoveryTitle::key)
            .collect::<HashSet<_>>()
        {
            *votes.entry(key).or_default() += 1;
        }
    }
    votes
}

pub fn rows(
    answers: Vec<(Seed, Vec<DiscoveryTitle>)>,
    hidden: &HashSet<TitleRef>,
) -> Vec<ForYouRow> {
    let votes = votes(&answers);
    let mut shown = hidden.clone();
    shown.extend(answers.iter().map(|(seed, _)| seed.title));

    let mut unique = HashSet::new();
    let mut picked = answers
        .iter()
        .flat_map(|(_, titles)| titles)
        .filter(|title| votes.get(&title.key()).is_some_and(|count| *count > 1))
        .filter(|title| !shown.contains(&title.key()) && unique.insert(title.key()))
        .cloned()
        .collect::<Vec<_>>();
    picked.sort_by_key(|title| std::cmp::Reverse(votes.get(&title.key()).copied()));

    let mut rows = Vec::new();
    push_row(&mut rows, &mut shown, ForYouReason::Picked, None, picked);
    for (seed, titles) in answers {
        push_row(&mut rows, &mut shown, seed.reason, Some(seed.name), titles);
    }
    rows
}

fn push_row(
    rows: &mut Vec<ForYouRow>,
    shown: &mut HashSet<TitleRef>,
    reason: ForYouReason,
    because: Option<String>,
    mut titles: Vec<DiscoveryTitle>,
) {
    titles.retain(|title| !shown.contains(&title.key()));
    titles.truncate(ROW_LIMIT);
    if titles.len() < MIN_ROW {
        return;
    }
    shown.extend(titles.iter().map(DiscoveryTitle::key));
    rows.push(ForYouRow {
        reason,
        because,
        titles,
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::TitleMedia;
    use crate::discovery::test_support::movie;

    fn title(tmdb_id: i64) -> TitleRef {
        TitleRef {
            media_type: TitleMedia::Movie,
            tmdb_id,
        }
    }

    fn entry(tmdb_id: i64, favorite: bool, play_count: i64) -> HistoryTitle {
        HistoryTitle {
            title: title(tmdb_id),
            name: format!("Movie {tmdb_id}"),
            year: Some(1989),
            favorite,
            played: play_count > 0,
            play_count,
        }
    }

    fn answer(seed: i64, titles: &[i64]) -> (Seed, Vec<DiscoveryTitle>) {
        (
            Seed {
                title: title(seed),
                name: format!("Movie {seed}"),
                reason: ForYouReason::Liked,
            },
            titles.iter().map(|id| movie(*id, "Title", 1989)).collect(),
        )
    }

    fn ids(row: &ForYouRow) -> Vec<i64> {
        row.titles.iter().map(|title| title.tmdb_id).collect()
    }

    #[test]
    fn only_favorites_count_as_liked_and_repeated_plays_lead_the_watched_ones() {
        let history = [
            entry(1, false, 1),
            entry(2, true, 1),
            entry(3, false, 4),
            entry(4, true, 0),
            entry(5, false, 1),
        ];

        let picked = seeds(&history, &HashSet::from([title(5)]), 0);

        assert_eq!(
            picked
                .iter()
                .map(|seed| (seed.title.tmdb_id, seed.reason))
                .collect::<Vec<_>>(),
            [
                (2, ForYouReason::Liked),
                (4, ForYouReason::Liked),
                (3, ForYouReason::Watched),
                (1, ForYouReason::Watched),
            ]
        );
    }

    #[test]
    fn many_favorites_take_turns_from_day_to_day() {
        let history = (1..=7).map(|id| entry(id, true, 1)).collect::<Vec<_>>();
        let on = |day| {
            seeds(&history, &HashSet::new(), day)
                .iter()
                .map(|seed| seed.title.tmdb_id)
                .collect::<Vec<_>>()
        };

        assert_eq!(on(0), [1, 2, 3, 4, 5]);
        assert_eq!(on(5), [6, 7, 1, 2, 3]);
        assert_eq!(on(7), on(0));
    }

    #[test]
    fn titles_several_favorites_agree_on_come_first_and_never_repeat() {
        let answers = vec![
            answer(1, &[10, 11, 12, 13, 20, 21, 22, 23, 99, 2]),
            answer(2, &[13, 12, 11, 10, 30, 31, 32, 33]),
            answer(3, &[10, 40, 41, 42]),
        ];

        let rows = rows(answers, &HashSet::from([title(99)]));

        assert_eq!(
            rows.iter()
                .map(|row| (row.reason, row.because.as_deref()))
                .collect::<Vec<_>>(),
            [
                (ForYouReason::Picked, None),
                (ForYouReason::Liked, Some("Movie 1")),
                (ForYouReason::Liked, Some("Movie 2")),
            ]
        );
        assert_eq!(ids(&rows[0]), [10, 11, 12, 13]);
        assert_eq!(ids(&rows[1]), [20, 21, 22, 23]);
        assert_eq!(ids(&rows[2]), [30, 31, 32, 33]);
    }

    #[test]
    fn a_movie_and_a_series_with_one_tmdb_id_stay_apart() {
        let mut series = movie(10, "Series", 1990);
        series.media_type = TitleMedia::Tv;
        let first = (answer(1, &[10]).0, vec![movie(10, "Movie", 1990)]);
        let second = (answer(2, &[]).0, vec![series]);

        assert!(votes(&[first, second]).values().all(|count| *count == 1));
    }
}
