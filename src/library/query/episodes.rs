use rusqlite::{OptionalExtension, params};

use crate::library::{ItemSummary, Library};
use crate::preferences::EpisodeOrder;

use super::{SUMMARY_COLUMNS, summary_row_at};

#[derive(Debug, Clone, PartialEq)]
pub struct SeriesEpisode {
    pub summary: ItemSummary,
    pub sort_name: Option<String>,
    pub last_played_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SeriesNextUp {
    pub item: Option<ItemSummary>,
    pub sequential_next: Option<ItemSummary>,
}

fn is_regular_episode(episode: &SeriesEpisode) -> bool {
    episode
        .summary
        .parent_index_number
        .is_some_and(|season| season >= 1)
}

fn broadcast_sort_key(episode: &SeriesEpisode) -> (i64, i64, String, &str) {
    let title = episode
        .sort_name
        .as_deref()
        .unwrap_or(episode.summary.name.as_str())
        .to_lowercase();
    (
        episode.summary.parent_index_number.unwrap_or(i64::MAX),
        episode.summary.index_number.unwrap_or(i64::MAX),
        title,
        episode.summary.id.as_str(),
    )
}

fn series_progression(episodes: &[SeriesEpisode]) -> Vec<&SeriesEpisode> {
    let has_regular = episodes.iter().any(is_regular_episode);
    let mut ordered = episodes
        .iter()
        .filter(|episode| !has_regular || is_regular_episode(episode))
        .collect::<Vec<_>>();
    ordered.sort_by_cached_key(|episode| broadcast_sort_key(episode));
    ordered
}

fn episode_partition<'a>(
    episodes: &'a [SeriesEpisode],
    current_id: &str,
) -> Option<(Vec<&'a SeriesEpisode>, usize)> {
    let current = episodes
        .iter()
        .find(|episode| episode.summary.id == current_id)?;
    let regular = is_regular_episode(current);
    let mut partition = episodes
        .iter()
        .filter(|episode| is_regular_episode(episode) == regular)
        .collect::<Vec<_>>();
    partition.sort_by_cached_key(|episode| broadcast_sort_key(episode));
    let position = partition
        .iter()
        .position(|episode| episode.summary.id == current_id)?;
    Some((partition, position))
}

fn parse_digits(bytes: &[u8]) -> Option<u32> {
    let mut value = 0_u32;
    for &byte in bytes {
        if !byte.is_ascii_digit() {
            return None;
        }
        value = value.checked_mul(10)?.checked_add(u32::from(byte - b'0'))?;
    }
    Some(value)
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: u32) -> Option<u32> {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => Some(31),
        4 | 6 | 9 | 11 => Some(30),
        2 => Some(if is_leap_year(year) { 29 } else { 28 }),
        _ => None,
    }
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let adjusted_year = year - i64::from(month <= 2);
    let era = adjusted_year.div_euclid(400);
    let year_of_era = adjusted_year - era * 400;
    let shifted_month = i64::from(month) + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + i64::from(day) - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn parse_fractional_nanos(rest: &[u8]) -> Option<(u32, &[u8])> {
    let Some(after_dot) = rest.strip_prefix(b".") else {
        return Some((0, rest));
    };
    let digit_count = after_dot
        .iter()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    if digit_count == 0 {
        return None;
    }
    let mut nanos = 0_u32;
    let mut scale = 100_000_000_u32;
    for &byte in after_dot.iter().take(digit_count.min(9)) {
        nanos += u32::from(byte - b'0') * scale;
        scale /= 10;
    }
    Some((nanos, after_dot.get(digit_count..)?))
}

fn parse_timezone_offset(rest: &[u8]) -> Option<i64> {
    if matches!(rest, [b'Z'] | [b'z']) {
        return Some(0);
    }
    let sign = match *rest.first()? {
        b'+' => 1_i64,
        b'-' => -1_i64,
        _ => return None,
    };
    if rest.len() != 6 || rest.get(3) != Some(&b':') {
        return None;
    }
    let hours = parse_digits(rest.get(1..3)?)?;
    let minutes = parse_digits(rest.get(4..6)?)?;
    if hours > 23 || minutes > 59 {
        return None;
    }
    Some(sign * (i64::from(hours) * 3_600 + i64::from(minutes) * 60))
}

pub fn parse_rfc3339_nanos(raw: &str) -> Option<i128> {
    let bytes = raw.trim().as_bytes();
    if bytes.len() < 20
        || bytes.get(4) != Some(&b'-')
        || bytes.get(7) != Some(&b'-')
        || !matches!(bytes.get(10), Some(b'T' | b't' | b' '))
        || bytes.get(13) != Some(&b':')
        || bytes.get(16) != Some(&b':')
    {
        return None;
    }
    let year = i64::from(parse_digits(bytes.get(0..4)?)?);
    let month = parse_digits(bytes.get(5..7)?)?;
    let day = parse_digits(bytes.get(8..10)?)?;
    let max_day = days_in_month(year, month)?;
    if day == 0 || day > max_day {
        return None;
    }
    let hour = parse_digits(bytes.get(11..13)?)?;
    let minute = parse_digits(bytes.get(14..16)?)?;
    let second = parse_digits(bytes.get(17..19)?)?;
    if hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let (nanos, tz_rest) = parse_fractional_nanos(bytes.get(19..)?)?;
    let offset_seconds = parse_timezone_offset(tz_rest)?;
    let days = days_from_civil(year, month, day);
    let utc_seconds = days * 86_400
        + i64::from(hour) * 3_600
        + i64::from(minute) * 60
        + i64::from(second.min(59))
        - offset_seconds;
    Some(i128::from(utc_seconds) * 1_000_000_000 + i128::from(nanos))
}

fn most_recently_played_index(ordered: &[&SeriesEpisode]) -> Option<usize> {
    ordered
        .iter()
        .enumerate()
        .filter(|(_, episode)| episode.summary.played || episode.summary.position_ticks > 0)
        .max_by(|(left_index, left), (right_index, right)| {
            recency_key(left, *left_index).cmp(&recency_key(right, *right_index))
        })
        .map(|(index, _)| index)
}

fn recency_key(
    episode: &SeriesEpisode,
    broadcast_index: usize,
) -> (bool, Option<i128>, &str, usize) {
    let raw = episode
        .last_played_date
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let parsed = raw.and_then(parse_rfc3339_nanos);
    let raw_fallback = if parsed.is_some() {
        ""
    } else {
        raw.unwrap_or("")
    };
    (raw.is_some(), parsed, raw_fallback, broadcast_index)
}

fn sequential_target_from_ordered(ordered: &[&SeriesEpisode]) -> Option<ItemSummary> {
    let position = most_recently_played_index(ordered)?;
    let recent = ordered.get(position)?;
    if recent.summary.position_ticks > 0 {
        Some(recent.summary.clone())
    } else {
        ordered
            .get(position + 1)
            .map(|episode| episode.summary.clone())
    }
}

pub fn series_sequential_target(episodes: &[SeriesEpisode]) -> Option<ItemSummary> {
    let ordered = series_progression(episodes);
    sequential_target_from_ordered(&ordered)
}

pub fn resolve_series_next_up(
    episodes: &[SeriesEpisode],
    server_next_up: Option<ItemSummary>,
    order: EpisodeOrder,
) -> SeriesNextUp {
    let ordered = series_progression(episodes);
    let Some(first) = ordered.first().map(|episode| episode.summary.clone()) else {
        return SeriesNextUp {
            item: server_next_up,
            sequential_next: None,
        };
    };
    let sequential_target = sequential_target_from_ordered(&ordered);
    let item = match order {
        EpisodeOrder::Unwatched => server_next_up
            .or_else(|| sequential_target.clone())
            .or(Some(first)),
        EpisodeOrder::Sequential => sequential_target.clone().or(server_next_up).or(Some(first)),
    };
    let sequential_next = sequential_target.filter(|sequential| {
        item.as_ref()
            .is_none_or(|primary| primary.id != sequential.id)
    });
    SeriesNextUp {
        item,
        sequential_next,
    }
}

#[cfg(test)]
pub(crate) fn select_first_episode(episodes: &[SeriesEpisode]) -> Option<ItemSummary> {
    series_progression(episodes)
        .first()
        .map(|episode| episode.summary.clone())
}

pub(crate) fn select_previous_episode(
    episodes: &[SeriesEpisode],
    current_id: &str,
) -> Option<ItemSummary> {
    let (partition, position) = episode_partition(episodes, current_id)?;
    let previous = position.checked_sub(1)?;
    partition
        .get(previous)
        .map(|episode| episode.summary.clone())
}

pub(crate) fn select_next_episode(
    episodes: &[SeriesEpisode],
    current_id: &str,
    order: EpisodeOrder,
) -> Option<ItemSummary> {
    let (partition, position) = episode_partition(episodes, current_id)?;
    let upcoming = partition.get(position + 1..)?;
    let chosen = match order {
        EpisodeOrder::Sequential => upcoming.first(),
        EpisodeOrder::Unwatched => upcoming
            .iter()
            .find(|episode| !episode.summary.played)
            .or_else(|| upcoming.first()),
    };
    chosen.map(|episode| episode.summary.clone())
}

impl Library {
    pub fn series_episodes(&self, series_id: &str) -> rusqlite::Result<Vec<SeriesEpisode>> {
        self.db.with_connection(|connection| {
            let mut statement = connection.prepare(&format!(
                "SELECT {SUMMARY_COLUMNS}, i.sort_name, u.last_played_date
                 FROM items i
                 LEFT JOIN user_data u ON u.jellyfin_id = i.jellyfin_id
                 LEFT JOIN series_aggregates sa ON sa.series_id = i.jellyfin_id
                 WHERE i.kind = 'Episode' AND i.series_id = ?1 AND i.is_virtual = 0"
            ))?;
            let rows = statement
                .query_map(params![series_id], |row| {
                    Ok(SeriesEpisode {
                        summary: summary_row_at(row, 0)?,
                        sort_name: row.get(23)?,
                        last_played_date: row.get(24)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
    }

    fn episode_series_id(&self, item_id: &str) -> rusqlite::Result<Option<String>> {
        self.db.with_connection(|connection| {
            connection
                .query_row(
                    "SELECT series_id FROM items
                     WHERE jellyfin_id = ?1 AND kind = 'Episode' AND is_virtual = 0",
                    params![item_id],
                    |row| row.get::<_, Option<String>>(0),
                )
                .optional()
                .map(Option::flatten)
        })
    }

    #[cfg(test)]
    pub fn first_episode(&self, series_id: &str) -> rusqlite::Result<Option<ItemSummary>> {
        let episodes = self.series_episodes(series_id)?;
        Ok(select_first_episode(&episodes))
    }

    pub fn previous_episode(&self, item_id: &str) -> rusqlite::Result<Option<ItemSummary>> {
        let Some(series_id) = self.episode_series_id(item_id)? else {
            return Ok(None);
        };
        let episodes = self.series_episodes(&series_id)?;
        Ok(select_previous_episode(&episodes, item_id))
    }

    #[cfg(test)]
    pub fn next_episode(&self, item_id: &str) -> rusqlite::Result<Option<ItemSummary>> {
        self.next_episode_with_order(item_id, EpisodeOrder::Sequential)
    }

    pub fn next_episode_with_order(
        &self,
        item_id: &str,
        order: EpisodeOrder,
    ) -> rusqlite::Result<Option<ItemSummary>> {
        let Some(series_id) = self.episode_series_id(item_id)? else {
            return Ok(None);
        };
        let episodes = self.series_episodes(&series_id)?;
        Ok(select_next_episode(&episodes, item_id, order))
    }
}

#[cfg(test)]
mod tests;
