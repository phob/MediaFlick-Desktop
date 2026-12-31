mod commands;
pub mod controller;
pub mod external;
pub mod input;
pub mod ipc;
mod runtime;
#[cfg(target_os = "windows")]
pub(in crate::players) mod svp;

pub use controller::MpvController;
pub use external::ExternalMpv;
pub(crate) use runtime::load_symbol;
#[cfg(target_os = "linux")]
pub(crate) use runtime::wayland::{
    WaylandDmaBufPlane, WaylandFramePayload, WaylandModifiers, WaylandSlotLease,
    WaylandSurfaceRole, WaylandUiCommand, WaylandUiEvent, WaylandUiHandle,
    drm_fourcc_for_cef_color, physical_extent, use_native_wayland,
};
#[cfg(target_os = "linux")]
pub(crate) use runtime::{is_player_helper_invocation, run_player_helper};

use crate::playback::{
    NativeWindowHandle, PlaybackRequest, PlayerBackend, PlayerCommand, PlayerSnapshot,
};
use crate::preferences::{FullscreenBehavior, PlayerPreferences};
use std::time::{Duration, Instant};

pub(in crate::players::mpv) fn sleep_backoff_until(
    deadline: Instant,
    backoff: &mut Duration,
    max_backoff: Duration,
) -> bool {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return false;
    }
    std::thread::sleep((*backoff).min(remaining));
    *backoff = (*backoff * 2).min(max_backoff);
    true
}

impl PlayerBackend for MpvController {
    fn warm(&self, path: String, fullscreen: FullscreenBehavior) {
        self.warm(path, fullscreen);
    }

    fn native_window(&self, timeout: Duration) -> Option<NativeWindowHandle> {
        self.native_window(timeout)
    }

    #[cfg(target_os = "linux")]
    fn wayland_ui(&self, timeout: Duration) -> Option<WaylandUiHandle> {
        self.wayland_ui(timeout)
    }

    #[cfg(target_os = "linux")]
    fn submit_overlay(
        &self,
        frame: crate::playback::NativeOverlayFrame,
    ) -> Result<crate::playback::NativeOverlayReply, String> {
        self.submit_overlay(frame)
    }

    fn load(&self, path: String, fullscreen: FullscreenBehavior, launch: PlaybackRequest) {
        self.load(path, fullscreen, launch);
    }

    fn control(&self, command: PlayerCommand) {
        self.control(command);
    }

    fn stop_and_wait(&self, timeout: Duration) -> bool {
        self.stop_and_wait(timeout)
    }

    fn set_preferences(&self, preferences: PlayerPreferences) {
        self.set_preferences(preferences);
    }

    fn snapshot(&self) -> PlayerSnapshot {
        self.snapshot()
    }

    fn release_external_runtime(&self) {
        self.release_external_runtime();
    }

    fn shutdown(&self) {
        self.shutdown();
    }
}

#[cfg(target_os = "linux")]
pub(crate) use runtime::take_window_close_request;
