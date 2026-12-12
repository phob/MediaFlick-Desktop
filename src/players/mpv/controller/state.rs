use std::time::Instant;

use serde_json::Value;

use crate::jellyfin::playback_reporter::PlaybackReporter;
use crate::playback::{PlaybackContent, PlaybackRequest, PlayerChapter};
use crate::players::mpv::ipc::IpcWorker;
use crate::players::mpv::runtime::{LibmpvProfile, MpvRuntimeKind};
use crate::preferences::FullscreenBehavior;

#[derive(Debug, Clone)]
pub(super) struct RecentLoad {
    pub(super) key: String,
    pub(super) seen_at: Instant,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct RuntimeSelection {
    pub(super) kind: MpvRuntimeKind,
    pub(super) libmpv_profile: LibmpvProfile,
}

pub(super) struct IpcSession {
    pub(super) path: Option<String>,
    pub(super) worker: Option<IpcWorker>,
    pub(super) active_id: Option<u64>,
    pub(super) next_id: u64,
    pub(super) pending_stop: bool,
    pub(super) reconnect_failures: u32,
    pub(super) next_reconnect_at: Option<Instant>,
    #[cfg(test)]
    pub(super) command_timeout_override: Option<std::time::Duration>,
}

impl Default for IpcSession {
    fn default() -> Self {
        Self {
            path: None,
            worker: None,
            active_id: None,
            next_id: 1,
            pending_stop: false,
            reconnect_failures: 0,
            next_reconnect_at: None,
            #[cfg(test)]
            command_timeout_override: None,
        }
    }
}

#[derive(Default)]
pub(super) struct ChapterMarkers {
    pub(super) original: Option<Vec<Value>>,
    pub(super) injected: Vec<Value>,
    pub(super) last_sent: Option<Vec<Value>>,
    pub(super) pending: Option<Vec<Value>>,
    pub(super) parsed: Vec<PlayerChapter>,
    pub(super) attempts: u32,
    pub(super) next_attempt_at: Option<Instant>,
}

#[cfg(target_os = "linux")]
#[derive(Default)]
pub(super) struct FullscreenGate {
    pub(super) pending: bool,
    pub(super) video_ready: bool,
    pub(super) waiting_seek_event: bool,
}

#[derive(Debug, Clone)]
pub(super) struct ConfiguredMpv {
    pub(super) mpv_path: String,
    pub(super) fullscreen: FullscreenBehavior,
}

#[derive(Debug, Clone)]
pub(super) struct PlaybackIdentity {
    pub(super) playback_id: i64,
    pub(super) content: PlaybackContent,
    pub(super) item_id: Option<String>,
    pub(super) media_source_id: Option<String>,
    pub(super) play_session_id: Option<String>,
    pub(super) play_method: Option<String>,
}

impl PlaybackIdentity {
    pub(super) fn from_launch(playback_id: i64, launch: &PlaybackRequest) -> Self {
        Self {
            playback_id,
            content: launch.content,
            item_id: launch.item_id.clone(),
            media_source_id: launch.media_source_id.clone(),
            play_session_id: launch.play_session_id.clone(),
            play_method: launch.play_method.clone(),
        }
    }
}

pub(super) enum PlaybackPhase {
    Idle,
    Loading(Box<PendingPlayback>),
    Playing(Box<ActivePlayback>),
}

impl PlaybackPhase {
    pub(super) fn loading(pending: PendingPlayback) -> Self {
        Self::Loading(Box::new(pending))
    }

    pub(super) fn playing(active: ActivePlayback) -> Self {
        Self::Playing(Box::new(active))
    }

    pub(super) fn is_idle(&self) -> bool {
        matches!(self, Self::Idle)
    }

    pub(super) fn pending(&self) -> Option<&PendingPlayback> {
        match self {
            Self::Loading(pending) => Some(pending),
            _ => None,
        }
    }

    #[cfg(test)]
    pub(super) fn pending_mut(&mut self) -> Option<&mut PendingPlayback> {
        match self {
            Self::Loading(pending) => Some(pending),
            _ => None,
        }
    }

    pub(super) fn active(&self) -> Option<&ActivePlayback> {
        match self {
            Self::Playing(active) => Some(active),
            _ => None,
        }
    }

    pub(super) fn active_mut(&mut self) -> Option<&mut ActivePlayback> {
        match self {
            Self::Playing(active) => Some(active),
            _ => None,
        }
    }

    pub(super) fn take_pending(&mut self) -> Option<PendingPlayback> {
        if !matches!(self, Self::Loading(_)) {
            return None;
        }
        match std::mem::replace(self, Self::Idle) {
            Self::Loading(pending) => Some(*pending),
            _ => None,
        }
    }

    pub(super) fn take_active(&mut self) -> Option<ActivePlayback> {
        if !matches!(self, Self::Playing(_)) {
            return None;
        }
        match std::mem::replace(self, Self::Idle) {
            Self::Playing(active) => Some(*active),
            _ => None,
        }
    }
}

pub(super) struct PendingPlayback {
    pub(super) key: String,
    pub(super) identity: PlaybackIdentity,
    pub(super) launch: PlaybackRequest,
    pub(super) reporter: Option<PlaybackReporter>,
    pub(super) requested_at: Instant,
}

pub(super) struct ActivePlayback {
    pub(super) identity: PlaybackIdentity,
    pub(super) reporter: PlaybackReporter,
    pub(super) runtime_ticks: Option<i64>,
    pub(super) last_progress_sent: Instant,
    pub(super) last_pause: bool,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct StartupSeek {
    pub(super) position_ms: f64,
    pub(super) due_at: Instant,
    pub(super) sent_at: Option<Instant>,
    pub(super) awaiting_seek_event: bool,
}
