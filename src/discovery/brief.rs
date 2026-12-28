use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{DiscoveryTitle, TitleMedia};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum BriefMedia {
    #[default]
    Any,
    Movie,
    Tv,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryBrief {
    pub name: String,
    pub year_from: Option<i64>,
    pub year_to: Option<i64>,
    #[serde(default)]
    pub media: BriefMedia,
    #[serde(default)]
    pub flavor: String,
}

impl DiscoveryBrief {
    pub fn normalized(mut self, fallback_name: &str) -> Self {
        self.name = self.name.trim().chars().take(80).collect();
        if self.name.is_empty() {
            self.name = fallback_name.trim().chars().take(80).collect();
        }
        self.flavor = self.flavor.trim().chars().take(240).collect();
        self.year_from = self.year_from.filter(|year| (1880..=2100).contains(year));
        self.year_to = self.year_to.filter(|year| (1880..=2100).contains(year));
        if let (Some(from), Some(to)) = (self.year_from, self.year_to)
            && from > to
        {
            self.year_from = Some(to);
            self.year_to = Some(from);
        }
        self
    }

    pub fn matches(&self, title: &DiscoveryTitle) -> bool {
        match self.media {
            BriefMedia::Any => {}
            BriefMedia::Movie if title.media_type != TitleMedia::Movie => return false,
            BriefMedia::Tv if title.media_type != TitleMedia::Tv => return false,
            BriefMedia::Movie | BriefMedia::Tv => {}
        }
        if self.year_from.is_some() || self.year_to.is_some() {
            let Some(year) = title.year else {
                return false;
            };
            if self.year_from.is_some_and(|from| year < from) {
                return false;
            }
            if self.year_to.is_some_and(|to| year > to) {
                return false;
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::test_support::movie;

    #[test]
    fn brief_rejects_titles_outside_requested_years_or_media_type() {
        let brief = DiscoveryBrief {
            name: "Cozy 80s & 90s sci-fi".to_string(),
            year_from: Some(1980),
            year_to: Some(1999),
            media: BriefMedia::Movie,
            flavor: "warm".to_string(),
        };

        assert!(!brief.matches(&movie(1, "Alien", 1979)));
        assert!(brief.matches(&movie(2, "The Abyss", 1989)));
        assert!(!brief.matches(&movie(3, "Sunshine", 2007)));

        let mut series = movie(4, "SeaQuest", 1993);
        series.media_type = TitleMedia::Tv;
        assert!(!brief.matches(&series));
    }

    #[test]
    fn brief_normalization_swaps_inverted_years_and_falls_back_name() {
        let brief = DiscoveryBrief {
            name: "   ".to_string(),
            year_from: Some(1999),
            year_to: Some(1980),
            media: BriefMedia::Any,
            flavor: "  cozy  ".to_string(),
        }
        .normalized("Fallback Name");

        assert_eq!(brief.name, "Fallback Name");
        assert_eq!(brief.year_from, Some(1980));
        assert_eq!(brief.year_to, Some(1999));
        assert_eq!(brief.flavor, "cozy");
    }
}
