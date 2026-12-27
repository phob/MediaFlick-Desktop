use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{DiscoveryTitle, TitleMedia};

pub const MAX_PROMPTS: usize = 12;
pub const MAX_PROMPT_CHARS: usize = 500;
pub const MAX_PICKS: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum DiscoveryScope {
    #[default]
    All,
    Library,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pick {
    pub title: String,
    pub original_title: String,
    pub year: i64,
    pub media_type: TitleMedia,
    pub fit: u8,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AskTitle {
    #[serde(flatten)]
    pub title: DiscoveryTitle,
    pub reason: String,
    #[serde(default = "default_fit")]
    pub fit: u8,
}

fn default_fit() -> u8 {
    4
}

pub fn check_prompt(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_PROMPT_CHARS {
        return Err(format!(
            "a prompt must be 1 to {MAX_PROMPT_CHARS} characters"
        ));
    }
    Ok(trimmed.to_string())
}

pub fn sanitize_search_term(raw: &str) -> String {
    raw.split_whitespace()
        .filter(|token| {
            let lower = token.to_ascii_lowercase();
            !lower.starts_with("tmdb:")
                && !lower.starts_with("imdb:")
                && !lower.starts_with("tvdb:")
                && !lower.starts_with("year:")
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn confirmed(pick: &Pick, candidates: Vec<DiscoveryTitle>) -> Option<DiscoveryTitle> {
    let wanted = [plain(&pick.title), plain(&pick.original_title)];
    let same_name = |candidate: &DiscoveryTitle| {
        std::iter::once(&candidate.title)
            .chain(&candidate.original_title)
            .map(|name| plain(name))
            .any(|name| !name.is_empty() && wanted.contains(&name))
    };
    candidates
        .into_iter()
        .filter(|candidate| candidate.media_type == pick.media_type && same_name(candidate))
        .filter_map(|candidate| {
            let distance = (candidate.year? - pick.year).abs();
            (distance <= 1).then_some((distance, candidate))
        })
        .min_by_key(|(distance, _)| *distance)
        .map(|(_, candidate)| candidate)
}

pub fn normalized_pick_key(pick: &Pick) -> (TitleMedia, String, i64) {
    (pick.media_type, plain(&pick.title), pick.year)
}

pub fn plain(name: &str) -> String {
    name.replace('&', " and ")
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::test_support::movie;

    fn pick(title: &str, original_title: &str, year: i64) -> Pick {
        Pick {
            title: title.to_string(),
            original_title: original_title.to_string(),
            year,
            media_type: TitleMedia::Movie,
            fit: 5,
            reason: "Fits".to_string(),
        }
    }

    fn asked(tmdb_id: i64, vote_average: Option<f64>) -> AskTitle {
        let mut title = movie(tmdb_id, "Title", 1989);
        title.vote_average = vote_average;
        AskTitle {
            title,
            reason: String::new(),
            fit: 4,
        }
    }

    #[test]
    fn a_pick_is_confirmed_by_name_and_year_even_when_the_catalog_is_translated() {
        let mut abyss = movie(2756, "Abyss - Abgrund des Todes", 1989);
        abyss.original_title = Some("The Abyss".to_string());
        let candidates = vec![movie(1, "The Abyss", 2002), abyss];

        let found = confirmed(&pick("The Abyss", "The Abyss", 1989), candidates);

        assert_eq!(found.map(|title| title.tmdb_id), Some(2756));
    }

    #[test]
    fn a_pick_the_catalog_does_not_know_is_dropped() {
        let mut series = movie(3, "Deep Quiet", 1987);
        series.media_type = TitleMedia::Tv;
        let candidates = vec![
            movie(1, "Deep Quiet Water", 1987),
            movie(2, "Deep Quiet", 1999),
            series,
        ];

        assert_eq!(
            confirmed(&pick("Deep Quiet", "Deep Quiet", 1987), candidates),
            None
        );
    }

    #[test]
    fn punctuation_does_not_hide_a_match() {
        let found = confirmed(
            &pick("Batteries Not Included", "*batteries not included", 1987),
            vec![movie(11548, "*batteries not included", 1987)],
        );

        assert_eq!(found.map(|title| title.tmdb_id), Some(11548));
    }

    #[test]
    fn results_are_sorted_by_rating_with_unrated_last() {
        let mut found = vec![
            asked(1, Some(6.4)),
            asked(2, None),
            asked(4, Some(7.9)),
            asked(5, Some(0.0)),
            asked(6, Some(7.9)),
            asked(7, Some(f64::NAN)),
            asked(8, Some(8.2)),
        ];

        crate::discovery::rank::sort_by_rating(&mut found);

        assert_eq!(
            found
                .iter()
                .map(|found| found.title.tmdb_id)
                .collect::<Vec<_>>(),
            [8, 4, 6, 1, 2, 5, 7]
        );
    }

    #[test]
    fn search_sanitization_strips_seerr_query_operators() {
        assert_eq!(
            sanitize_search_term("The Abyss year:1989 tmdb:2756 imdb:tt0096754"),
            "The Abyss"
        );
    }
}
