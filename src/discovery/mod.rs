use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub mod ask;
pub mod brief;
pub mod lines;
pub mod prompts;
pub mod rank;
pub mod run;
mod run_library;
pub mod taste;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum TitleMedia {
    Movie,
    Tv,
}

impl TitleMedia {
    pub fn id(self) -> &'static str {
        match self {
            Self::Movie => "movie",
            Self::Tv => "tv",
        }
    }

    pub fn from_id(value: &str) -> Option<Self> {
        match value {
            "movie" => Some(Self::Movie),
            "tv" => Some(Self::Tv),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleRef {
    pub media_type: TitleMedia,
    pub tmdb_id: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum TitleStatus {
    Unknown,
    Pending,
    Processing,
    Partial,
    Available,
    Blacklisted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum TitleActivity {
    Downloading,
    Searching,
    InCinemas,
    Unreleased,
    AwaitingEpisodes,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryTitle {
    pub media_type: TitleMedia,
    pub tmdb_id: i64,
    pub title: String,
    pub original_title: Option<String>,
    pub year: Option<i64>,
    pub overview: Option<String>,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub vote_average: Option<f64>,
    #[serde(default)]
    pub vote_count: Option<i64>,
    pub status: TitleStatus,
    #[serde(rename = "status4k")]
    pub status_4k: TitleStatus,
    pub activity: Option<TitleActivity>,
    #[serde(rename = "activity4k")]
    pub activity_4k: Option<TitleActivity>,
    pub library_item_id: Option<String>,
    #[serde(default)]
    pub played: bool,
}

impl DiscoveryTitle {
    pub fn key(&self) -> TitleRef {
        TitleRef {
            media_type: self.media_type,
            tmdb_id: self.tmdb_id,
        }
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::{DiscoveryTitle, TitleMedia, TitleStatus};

    pub(crate) fn movie(tmdb_id: i64, title: &str, year: i64) -> DiscoveryTitle {
        DiscoveryTitle {
            media_type: TitleMedia::Movie,
            tmdb_id,
            title: title.to_string(),
            original_title: None,
            year: Some(year),
            overview: None,
            poster_path: None,
            backdrop_path: None,
            vote_average: None,
            vote_count: None,
            status: TitleStatus::Unknown,
            status_4k: TitleStatus::Unknown,
            activity: None,
            activity_4k: None,
            library_item_id: None,
            played: false,
        }
    }
}
