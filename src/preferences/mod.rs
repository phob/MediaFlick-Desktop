mod accounts;
mod collections;
mod deletions;
mod discoveries;
mod discovery;
mod json_file;
pub mod model;
mod playback;
mod reader;
#[cfg(test)]
mod released_formats;
mod shortcuts;
mod v0_1_6;
mod viewing;
pub use viewing::{
    EpisodeOrder, NextEpisode, PlayerComfort, StartupView, SubtitleMode, ViewingSettings,
    ViewingWrite, startup_view,
};
pub mod service;
pub mod store;

pub use accounts::{
    AccountConfigurationService, AccountKey, HomeBuiltIn, HomeElement, HomeElementId,
    HomeHideWatched, HomeSettings, HomeWatchingSettings, LetterboxdProfileVerification,
    accounts_file_path,
};
pub use collections::{CollectionConfigurationService, FranchiseSettings, collections_file_path};
pub use deletions::{PendingDeletion, PendingDeletionService, pending_deletions_file_path};
pub use discoveries::{DiscoveriesStore, DiscoverySummary, SavedDiscovery, discoveries_file_path};
pub use discovery::{
    AiProviderStatus, AiSettingsView, DiscoveryStore, SaveProviderUpdate, discovery_file_path,
};
pub use json_file::RecoveryNotice;
pub(crate) use json_file::backup_path;
pub use model::*;
pub use playback::{PlaybackPreferenceService, playback_preferences_file_path};
pub use reader::{ReaderStore, reader_file_path};
pub use service::{
    AppearanceSettingsPatch, ApplicationSettingsPatch, PlaybackSettingsPatch, PlayerSettingsPatch,
    PreferencesService, RestartRequired, SettingsApplyPlan, SettingsChange,
};
pub use store::*;
