use std::io;
use std::path::Path;

use serde::Deserialize;
use serde::de::DeserializeOwned;

use super::{AppSettings, clean_binding};

#[derive(Deserialize)]
struct InputFile {
    bindings: InputBindings,
}

#[derive(Deserialize)]
struct InputBindings {
    mark_watched_next: String,
}

pub(super) fn import(dir: &Path) -> AppSettings {
    let device = dir.join("config.json");
    let mut settings = if device.is_file() {
        read::<AppSettings>(&device).unwrap_or_default()
    } else {
        AppSettings::fresh()
    };
    if let Some(input) = read::<InputFile>(&dir.join("input.json")) {
        settings.mark_watched_next = clean_binding(Some(&input.bindings.mark_watched_next));
    }
    settings
}

fn read<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return None,
        Err(error) => {
            tracing::warn!("failed to read 0.1.6 {}: {error}", path.display());
            return None;
        }
    };
    serde_json::from_slice(&bytes)
        .inspect_err(|error| tracing::warn!("ignoring 0.1.6 {}: {error}", path.display()))
        .ok()
}
