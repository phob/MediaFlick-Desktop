mod discovery;
mod images;

pub use discovery::{DiscoverKind, DiscoverOptions};
pub use images::tmdb_image_path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RequestProfileSelection {
    pub server_id: i64,
    pub profile_id: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct NewRequest<'a> {
    pub media_type: &'a str,
    pub tmdb_id: i64,
    pub seasons: Option<&'a [i64]>,
    pub future_seasons: Option<bool>,
    pub is_4k: bool,
    pub profile: Option<RequestProfileSelection>,
}
