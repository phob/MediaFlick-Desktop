use std::cmp::Ordering;
use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::{DiscoveryTitle, TitleMedia, TitleRef};

const MAX_PROMPTS: usize = 12;
const MAX_PROMPT_CHARS: usize = 500;
const MAX_PREVIOUS: usize = 100;
const MAX_PREVIOUS_CHARS: usize = 200;
pub const MAX_PICKS: usize = 100;

pub const INSTRUCTIONS: &str = "You help one person find movies and TV series to watch. They describe a mood, a setting, an era, a memory or titles they like, in any language.

Suggest up to 100 real, released titles that fit, best match first. Treat years, genres, settings and format as requirements when they are stated. Read mood words as a feeling the whole title should leave: for \"cozy\", a bleak or frightening title does not fit even when its setting does. Mix well-known titles with lesser-known ones that fit just as well. Include both movies and series unless they ask for one. Suggest fewer titles when few fit.

When they follow up, keep what they asked for before and apply the change. Do not repeat titles already suggested unless they still fit the changed request.

For each title give its English title, its original title, the year it was first released, whether it is a movie or a tv series, and a reason. The reason is one spoiler-free sentence of at most 15 words, in the language of their latest message, that says why this title fits this request.";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ts_rs::TS)]
pub struct Question {
    pub prompts: Vec<String>,
    pub previous: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub title: String,
    pub original_title: String,
    pub year: i64,
    pub media_type: TitleMedia,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, ts_rs::TS)]
pub struct AskTitle {
    #[serde(flatten)]
    pub title: DiscoveryTitle,
    pub reason: String,
}

impl Question {
    pub fn checked(self) -> Result<Self, String> {
        let prompts = self
            .prompts
            .iter()
            .map(|prompt| prompt.trim().to_string())
            .collect::<Vec<_>>();
        if prompts.is_empty() || prompts.len() > MAX_PROMPTS {
            return Err(format!("ask 1 to {MAX_PROMPTS} questions in a row"));
        }
        if prompts
            .iter()
            .any(|prompt| prompt.is_empty() || prompt.chars().count() > MAX_PROMPT_CHARS)
        {
            return Err(format!(
                "a question must be 1 to {MAX_PROMPT_CHARS} characters"
            ));
        }
        if self.previous.len() > MAX_PREVIOUS
            || self
                .previous
                .iter()
                .any(|title| title.chars().count() > MAX_PREVIOUS_CHARS)
        {
            return Err("too many earlier suggestions".to_string());
        }
        Ok(Self {
            prompts,
            previous: self.previous,
        })
    }

    pub fn message(&self) -> String {
        let mut message = String::new();
        for (index, prompt) in self.prompts.iter().enumerate() {
            message.push_str(if index == 0 {
                "Request: "
            } else {
                "Follow-up: "
            });
            message.push_str(prompt);
            message.push('\n');
        }
        if !self.previous.is_empty() {
            message.push_str("Already suggested: ");
            message.push_str(&self.previous.join("; "));
        }
        message
    }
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

fn plain(name: &str) -> String {
    name.replace('&', " and ")
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

pub fn arrange(found: Vec<AskTitle>, hidden: &HashSet<TitleRef>) -> Vec<AskTitle> {
    let mut seen = hidden.clone();
    let mut titles = found
        .into_iter()
        .filter(|found| seen.insert(found.title.key()))
        .collect::<Vec<_>>();
    titles.sort_by(|left, right| compare_rating(&left.title, &right.title));
    titles
}

fn rating(title: &DiscoveryTitle) -> Option<f64> {
    title
        .vote_average
        .filter(|value| value.is_finite() && *value > 0.0)
}

fn compare_rating(left: &DiscoveryTitle, right: &DiscoveryTitle) -> Ordering {
    match (rating(left), rating(right)) {
        (Some(left), Some(right)) => right.total_cmp(&left),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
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
            reason: "Fits".to_string(),
        }
    }

    fn asked(tmdb_id: i64, vote_average: Option<f64>) -> AskTitle {
        let mut title = movie(tmdb_id, "Title", 1989);
        title.vote_average = vote_average;
        AskTitle {
            title,
            reason: String::new(),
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
    fn results_are_sorted_by_rating_with_unrated_last_and_hidden_removed() {
        let found = vec![
            asked(1, Some(6.4)),
            asked(2, None),
            asked(3, Some(8.5)),
            asked(4, Some(7.9)),
            asked(5, Some(0.0)),
            asked(6, Some(7.9)),
            asked(7, Some(f64::NAN)),
            asked(8, Some(8.2)),
            asked(4, Some(9.5)),
        ];
        let key = |id| movie(id, "", 0).key();

        let arranged = arrange(found, &HashSet::from([key(3)]));

        assert_eq!(
            arranged
                .iter()
                .map(|found| found.title.tmdb_id)
                .collect::<Vec<_>>(),
            [8, 4, 6, 1, 2, 5, 7]
        );
    }

    #[test]
    fn instructions_ask_for_up_to_100_titles_and_follow_ups_accept_100_previous() {
        assert!(INSTRUCTIONS.contains("up to 100"));
        let make = |count| {
            Question {
                prompts: vec!["cozy 80s sci-fi".to_string()],
                previous: (0..count).map(|index| format!("Title {index}")).collect(),
            }
            .checked()
        };

        assert!(make(MAX_PREVIOUS).is_ok());
        assert!(make(MAX_PREVIOUS + 1).is_err());
    }

    #[test]
    fn a_follow_up_keeps_the_first_request_and_names_what_was_shown() {
        let question = Question {
            prompts: vec![" cozy 80s sci-fi ".to_string(), "less comedy".to_string()],
            previous: vec!["Cocoon (1985)".to_string()],
        }
        .checked()
        .expect("valid question");

        assert_eq!(
            question.message(),
            "Request: cozy 80s sci-fi\nFollow-up: less comedy\nAlready suggested: Cocoon (1985)"
        );
    }

    #[test]
    fn empty_and_oversized_questions_are_refused() {
        let ask = |prompts: Vec<String>| {
            Question {
                prompts,
                previous: Vec::new(),
            }
            .checked()
        };

        assert!(ask(Vec::new()).is_err());
        assert!(ask(vec!["  ".to_string()]).is_err());
        assert!(ask(vec!["a".repeat(MAX_PROMPT_CHARS + 1)]).is_err());
        assert!(ask(vec!["a".to_string(); MAX_PROMPTS + 1]).is_err());
    }
}
