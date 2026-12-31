pub mod capabilities;
pub mod mpv;
pub mod rtx_hdr;
pub mod version;

use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;

use crate::playback::{BackendEvent, PlayerBackend};
use crate::players::mpv::MpvController;
use crate::preferences::{AppSettings, PlayerBackend as PlayerBackendKind};

pub fn build_backend(
    settings: &AppSettings,
    event_tx: Sender<BackendEvent>,
) -> Box<dyn PlayerBackend> {
    match settings.effective_backend() {
        PlayerBackendKind::Libmpv => Box::new(MpvController::new_libmpv(
            Some(event_tx),
            settings.player_preferences(),
        )),
        PlayerBackendKind::Mpv => Box::new(MpvController::new(
            Some(event_tx),
            settings.player_preferences(),
        )),
    }
}

pub fn configured_player_path(settings: &AppSettings) -> Option<String> {
    match settings.effective_backend() {
        PlayerBackendKind::Libmpv => {
            bundled_libmpv_path().map(|path| path.to_string_lossy().into_owned())
        }
        PlayerBackendKind::Mpv => settings.player_path().map(str::to_string),
    }
}

pub fn bundled_libmpv_path() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("MEDIAFLICK_DESKTOP_LIBMPV_PATH") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(std::fs::canonicalize(&path).unwrap_or(path));
        }
    }
    let app_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf))?;
    libmpv_candidates(&app_dir)
        .into_iter()
        .find(|path| path.is_file())
        .or_else(system_libmpv_path)
}

#[cfg(target_os = "linux")]
static SYSTEM_LIBRARY: std::sync::OnceLock<Option<(PathBuf, libloading::Library)>> =
    std::sync::OnceLock::new();

#[cfg(target_os = "linux")]
fn system_libmpv_entry() -> Option<&'static (PathBuf, libloading::Library)> {
    SYSTEM_LIBRARY
        .get_or_init(|| {
            let path = PathBuf::from("libmpv.so.2");
            // SAFETY: loads the same trusted system libmpv runtime used by the
            // player adapter; the handle stays loaded in `SYSTEM_LIBRARY` with no mpv instance created here.
            let library = unsafe { libloading::Library::new(&path) }.ok()?;
            type ClientApiVersion = unsafe extern "C" fn() -> std::ffi::c_ulong;
            // SAFETY: mpv_client_api_version has this signature in the client ABI.
            let version = unsafe {
                library
                    .get::<ClientApiVersion>(b"mpv_client_api_version\0")
                    .ok()?()
            };
            if (version >> 16) != 2 {
                return None;
            }
            Some((path, library))
        })
        .as_ref()
}

#[cfg(target_os = "linux")]
fn system_libmpv_path() -> Option<PathBuf> {
    system_libmpv_entry().map(|(path, _)| path.clone())
}

#[cfg(target_os = "linux")]
pub(super) fn system_libmpv_library(path: &Path) -> Option<&'static libloading::Library> {
    system_libmpv_entry().and_then(|(loaded, library)| (loaded == path).then_some(library))
}

#[cfg(not(target_os = "linux"))]
fn system_libmpv_path() -> Option<PathBuf> {
    None
}

#[cfg(target_os = "windows")]
fn libmpv_candidates(app_dir: &Path) -> [PathBuf; 3] {
    [
        app_dir.join("libmpv-2.dll"),
        app_dir.join("libmpv").join("libmpv-2.dll"),
        app_dir.join("libmpv-windows-x64").join("libmpv-2.dll"),
    ]
}

#[cfg(target_os = "linux")]
fn libmpv_candidates(app_dir: &Path) -> [PathBuf; 3] {
    [
        app_dir.join("libmpv.so.2"),
        app_dir.join("libmpv.so"),
        app_dir.join("libmpv").join("libmpv.so.2"),
    ]
}

#[cfg(target_os = "macos")]
fn libmpv_candidates(app_dir: &Path) -> [PathBuf; 3] {
    [
        app_dir.join("libmpv.2.dylib"),
        app_dir.join("libmpv.dylib"),
        app_dir.join("../Frameworks/libmpv.2.dylib"),
    ]
}

pub fn default_mpv_path() -> Option<PathBuf> {
    bundled_mpv_path()
        .or_else(downloaded_mpv_path)
        .or_else(system_mpv_path)
}

fn downloaded_mpv_path() -> Option<PathBuf> {
    let path = crate::maintenance::player_setup::installed_mpv_path();
    path.is_file().then_some(path)
}

fn bundled_mpv_path() -> Option<PathBuf> {
    let exe_path = std::env::current_exe().ok()?;
    let app_dir = exe_path.parent()?;

    #[cfg(target_os = "windows")]
    let candidates = [app_dir.join("mpv").join("mpv.exe"), app_dir.join("mpv.exe")];

    #[cfg(not(target_os = "windows"))]
    let candidates = [app_dir.join("mpv").join("mpv"), app_dir.join("mpv")];

    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(target_os = "windows")]
fn system_mpv_path() -> Option<PathBuf> {
    None
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn system_search_dirs() -> Vec<PathBuf> {
    let mut search_dirs = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        search_dirs.extend(std::env::split_paths(&path));
    }

    #[cfg(target_os = "macos")]
    {
        search_dirs.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/bin"),
            PathBuf::from("/Applications/mpv.app/Contents/MacOS"),
        ]);
        if let Some(home) = std::env::var_os("HOME") {
            search_dirs.push(PathBuf::from(home).join("Applications/mpv.app/Contents/MacOS"));
        }
    }

    #[cfg(target_os = "linux")]
    search_dirs.extend([
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/snap/bin"),
    ]);

    search_dirs
}

#[cfg(not(target_os = "windows"))]
fn system_mpv_path() -> Option<PathBuf> {
    system_search_dirs()
        .into_iter()
        .map(|dir| dir.join("mpv"))
        .find(|path| path.is_file())
}
