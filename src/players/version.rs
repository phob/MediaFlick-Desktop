use std::collections::HashMap;
use std::ffi::{CStr, c_char, c_int, c_void};
use std::io::Read;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Mutex, OnceLock, PoisonError, mpsc};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use libloading::Library;

const MAX_VERSION_OUTPUT_BYTES: u64 = 16 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_millis(2500);
const PROBE_POLL_INTERVAL: Duration = Duration::from_millis(10);
const STDOUT_GRACE_TIMEOUT: Duration = Duration::from_millis(200);

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct CacheKey {
    path: PathBuf,
    modified: Option<SystemTime>,
}

type VersionCache = OnceLock<Mutex<HashMap<CacheKey, Option<String>>>>;

static LIBMPV_VERSION_CACHE: VersionCache = OnceLock::new();
static EXTERNAL_MPV_VERSION_CACHE: VersionCache = OnceLock::new();

#[repr(C)]
struct MpvHandle {
    _private: [u8; 0],
}

type MpvCreate = unsafe extern "C" fn() -> *mut MpvHandle;
type MpvSetOptionString =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int;
type MpvInitialize = unsafe extern "C" fn(*mut MpvHandle) -> c_int;
type MpvGetPropertyString = unsafe extern "C" fn(*mut MpvHandle, *const c_char) -> *mut c_char;
type MpvFree = unsafe extern "C" fn(*mut c_void);
type MpvDestroy = unsafe extern "C" fn(*mut MpvHandle);

struct ProbeHandle {
    handle: *mut MpvHandle,
    destroy: MpvDestroy,
}

impl ProbeHandle {
    fn new(create: MpvCreate, destroy: MpvDestroy) -> Option<Self> {
        // SAFETY: mpv_create takes no arguments; a null pointer is rejected below.
        let handle = unsafe { create() };
        if handle.is_null() {
            return None;
        }
        Some(Self { handle, destroy })
    }
}

impl Drop for ProbeHandle {
    fn drop(&mut self) {
        // SAFETY: `self.handle` is non-null, uniquely owned by this guard, and destroyed once before the library unloads.
        unsafe { (self.destroy)(self.handle) };
    }
}

pub fn parse_mpv_version(raw: &str) -> Option<String> {
    let line = raw.lines().map(str::trim).find(|line| !line.is_empty())?;
    let mut tokens = line.split_whitespace();
    if tokens.next()? != "mpv" {
        return None;
    }
    let token = tokens.next()?;
    let normalized = match token.strip_prefix('v') {
        Some(rest) if rest.as_bytes().first().is_some_and(u8::is_ascii_digit) => rest,
        _ => token,
    };
    is_valid_version_token(normalized).then(|| normalized.to_string())
}

fn is_valid_version_token(token: &str) -> bool {
    if token.is_empty()
        || token.len() > 64
        || !token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_' | b'+'))
    {
        return false;
    }
    if let Some(rest) = token.strip_prefix("git-") {
        return rest
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric());
    }
    let bytes = token.as_bytes();
    let digits = bytes
        .iter()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    digits > 0
        && bytes.get(digits) == Some(&b'.')
        && bytes.get(digits + 1).is_some_and(u8::is_ascii_digit)
}

pub fn libmpv_version(path: &Path) -> Option<String> {
    cached_probe(&LIBMPV_VERSION_CACHE, cache_key(path), || {
        probe_libmpv_version(path)
    })
}

pub fn external_mpv_version(configured: Option<&str>) -> Option<String> {
    let path = resolve_external_mpv_path(configured)?;
    cached_probe(&EXTERNAL_MPV_VERSION_CACHE, cache_key(&path), || {
        probe_external_mpv_version(&path, PROBE_TIMEOUT)
    })
}

fn cache_key(path: &Path) -> CacheKey {
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let modified = std::fs::metadata(&canonical)
        .and_then(|meta| meta.modified())
        .ok();
    CacheKey {
        path: canonical,
        modified,
    }
}

fn cached_probe(
    cache: &VersionCache,
    key: CacheKey,
    probe: impl FnOnce() -> Option<String>,
) -> Option<String> {
    let map = cache.get_or_init(|| Mutex::new(HashMap::new()));
    let hit = {
        let guard = map.lock().unwrap_or_else(PoisonError::into_inner);
        guard.get(&key).cloned()
    };
    if let Some(cached) = hit {
        return cached;
    }
    let detected = probe();
    {
        let mut guard = map.lock().unwrap_or_else(PoisonError::into_inner);
        guard.insert(key, detected.clone());
    }
    detected
}

fn probe_libmpv_version(path: &Path) -> Option<String> {
    // SAFETY: loads the same trusted libmpv library used by the player adapter; symbols below match libmpv's C ABI.
    let library = unsafe { Library::new(path) }.ok()?;
    let create: MpvCreate = super::mpv::load_symbol(&library, b"mpv_create\0").ok()?;
    let get_property_string: MpvGetPropertyString =
        super::mpv::load_symbol(&library, b"mpv_get_property_string\0").ok()?;
    let free: MpvFree = super::mpv::load_symbol(&library, b"mpv_free\0").ok()?;
    let destroy: MpvDestroy = super::mpv::load_symbol(&library, b"mpv_destroy\0").ok()?;
    let guard = ProbeHandle::new(create, destroy)?;

    if let Some(version) = read_mpv_version_property(guard.handle, get_property_string, free) {
        return Some(version);
    }

    let set_option_string: MpvSetOptionString =
        super::mpv::load_symbol(&library, b"mpv_set_option_string\0").ok()?;
    let initialize: MpvInitialize = super::mpv::load_symbol(&library, b"mpv_initialize\0").ok()?;
    for (name, value) in [
        (c"vo", c"null"),
        (c"ao", c"null"),
        (c"config", c"no"),
        (c"load-scripts", c"no"),
        (c"terminal", c"no"),
    ] {
        // SAFETY: `guard.handle` is a live uninitialized handle and both static C strings are NUL-terminated.
        let _ = unsafe { set_option_string(guard.handle, name.as_ptr(), value.as_ptr()) };
    }
    // SAFETY: `guard.handle` is a live handle configured for headless probing; `guard` destroys it on drop.
    if unsafe { initialize(guard.handle) } < 0 {
        return None;
    }
    read_mpv_version_property(guard.handle, get_property_string, free)
}

fn read_mpv_version_property(
    handle: *mut MpvHandle,
    get_property_string: MpvGetPropertyString,
    free: MpvFree,
) -> Option<String> {
    // SAFETY: `handle` is live and `c"mpv-version"` is NUL-terminated; returned memory is freed via `mpv_free`.
    let raw = unsafe { get_property_string(handle, c"mpv-version".as_ptr()) };
    if raw.is_null() {
        return None;
    }
    // SAFETY: a non-null result from `mpv_get_property_string` is a NUL-terminated string owned by mpv until `mpv_free`.
    let text = unsafe { CStr::from_ptr(raw) }
        .to_string_lossy()
        .into_owned();
    // SAFETY: `raw` was allocated by `mpv_get_property_string` and is freed exactly once after copying.
    unsafe { free(raw.cast()) };
    parse_mpv_version(&text)
}

fn resolve_external_mpv_path(configured: Option<&str>) -> Option<PathBuf> {
    let Some(raw) = configured.map(str::trim).filter(|value| !value.is_empty()) else {
        return super::default_mpv_path();
    };
    let candidate = Path::new(raw);
    let has_separator = raw.contains('/') || raw.contains('\\') || candidate.is_absolute();
    if has_separator || candidate.is_file() {
        return candidate.is_file().then(|| candidate.to_path_buf());
    }
    resolve_bare_command(raw)
}

#[cfg(target_os = "windows")]
fn resolve_bare_command(command: &str) -> Option<PathBuf> {
    let path_env = std::env::var_os("PATH")?;
    let has_extension = Path::new(command).extension().is_some();
    let extensions: Vec<String> = if has_extension {
        Vec::new()
    } else {
        std::env::var("PATHEXT")
            .ok()
            .map(|raw| {
                raw.split(';')
                    .map(str::trim)
                    .filter(|ext| !ext.is_empty())
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .filter(|list| !list.is_empty())
            .unwrap_or_else(|| {
                vec![
                    ".COM".to_string(),
                    ".EXE".to_string(),
                    ".BAT".to_string(),
                    ".CMD".to_string(),
                ]
            })
    };

    for dir in std::env::split_paths(&path_env) {
        let direct = dir.join(command);
        if direct.is_file() {
            return Some(direct);
        }
        for ext in &extensions {
            let candidate = dir.join(format!("{command}{ext}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn resolve_bare_command(command: &str) -> Option<PathBuf> {
    super::system_search_dirs()
        .into_iter()
        .map(|dir| dir.join(command))
        .find(|path| path.is_file())
}

#[cfg(windows)]
fn configure_hidden_probe(command: &mut Command) {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn configure_hidden_probe(_command: &mut Command) {}

fn probe_external_mpv_version(path: &Path, timeout: Duration) -> Option<String> {
    let mut command = Command::new(path);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    configure_hidden_probe(&mut command);
    super::mpv::external::remove_packaged_cef_preload(&mut command);

    let mut child = command.spawn().ok()?;
    let stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stdout
            .take(MAX_VERSION_OUTPUT_BYTES)
            .read_to_end(&mut buffer);
        let _ = tx.send(buffer);
    });

    let deadline = Instant::now() + timeout;
    let status = wait_with_timeout(&mut child, deadline)?;
    if !status.success() {
        return None;
    }
    let remaining = deadline
        .saturating_duration_since(Instant::now())
        .max(STDOUT_GRACE_TIMEOUT);
    let output = rx.recv_timeout(remaining).ok()?;
    parse_mpv_version(&String::from_utf8_lossy(&output))
}

fn wait_with_timeout(child: &mut Child, deadline: Instant) -> Option<ExitStatus> {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                thread::sleep(PROBE_POLL_INTERVAL);
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, UNIX_EPOCH};

    use proptest::prelude::*;

    use super::{CacheKey, cached_probe, parse_mpv_version, resolve_external_mpv_path};

    #[test]
    fn parses_release_and_copyright_lines() {
        assert_eq!(parse_mpv_version("mpv 0.42.0"), Some("0.42.0".to_string()));
        assert_eq!(
            parse_mpv_version("mpv v0.41.0 Copyright © 2000-2025 mpv/MPlayer/mplayer2 projects"),
            Some("0.41.0".to_string())
        );
        assert_eq!(
            parse_mpv_version("mpv v0.41.0\nlibplacebo version: v7.360.0\nFFmpeg version: 8.0.1"),
            Some("0.41.0".to_string())
        );
        assert_eq!(
            parse_mpv_version("\n  \r\n  mpv 0.42.0\r\nCopyright © 2000-2026 mpv"),
            Some("0.42.0".to_string())
        );
    }

    #[test]
    fn preserves_meaningful_suffixes_and_git_snapshots() {
        assert_eq!(
            parse_mpv_version("mpv 0.42.0-dirty"),
            Some("0.42.0-dirty".to_string())
        );
        assert_eq!(
            parse_mpv_version(
                "mpv v0.42.0-15-gabcdef1 Copyright © 2000-2026 mpv/MPlayer/mplayer2 projects"
            ),
            Some("0.42.0-15-gabcdef1".to_string())
        );
        assert_eq!(
            parse_mpv_version("mpv v0.41.0-dev-g41f6a6450"),
            Some("0.41.0-dev-g41f6a6450".to_string())
        );
        assert_eq!(
            parse_mpv_version(
                "mpv git-2026-01-01-abcdef Copyright © 2000-2026 mpv/MPlayer/mplayer2 projects"
            ),
            Some("git-2026-01-01-abcdef".to_string())
        );
        assert_eq!(
            parse_mpv_version("mpv 0.40.0+dfsg1-1"),
            Some("0.40.0+dfsg1-1".to_string())
        );
    }

    #[test]
    fn rejects_empty_error_and_malformed_outputs() {
        for invalid in [
            "",
            "   \n\t\r\n  ",
            "mpv",
            "mpv   ",
            "mpv: command not found",
            "error: failed to execute",
            "Usage: mpv [options]",
            "mpv Copyright © 2000-2025 mpv",
            "mpv UNKNOWN",
            "mpv v",
            "mpv git-",
            "mpv 0.",
            "mpv 42",
            "mpv --version",
            "mpv 0.42.0/invalid",
            "MPV 0.42.0",
        ] {
            assert_eq!(parse_mpv_version(invalid), None, "input: {invalid:?}");
        }
    }

    #[test]
    fn missing_explicit_path_never_falls_back_to_system_mpv() {
        assert_eq!(
            resolve_external_mpv_path(Some("/definitely/missing/mediaflick-mpv-binary")),
            None
        );
        assert_eq!(
            resolve_external_mpv_path(Some(r"C:\definitely\missing\mediaflick-mpv.exe")),
            None
        );
    }

    #[test]
    fn cached_probe_reuses_entry_until_path_or_mtime_changes() {
        let cache = OnceLock::new();
        let calls = AtomicUsize::new(0);
        let key_a = CacheKey {
            path: PathBuf::from("libmpv.so.2"),
            modified: None,
        };
        let key_b = CacheKey {
            path: PathBuf::from("libmpv.so.2"),
            modified: Some(UNIX_EPOCH + Duration::from_secs(1)),
        };

        let first = cached_probe(&cache, key_a.clone(), || {
            calls.fetch_add(1, Ordering::SeqCst);
            Some("0.42.0".to_string())
        });
        let second = cached_probe(&cache, key_a, || {
            calls.fetch_add(1, Ordering::SeqCst);
            Some("0.99.0".to_string())
        });
        let third = cached_probe(&cache, key_b, || {
            calls.fetch_add(1, Ordering::SeqCst);
            Some("0.43.0".to_string())
        });

        assert_eq!(first.as_deref(), Some("0.42.0"));
        assert_eq!(second.as_deref(), Some("0.42.0"));
        assert_eq!(third.as_deref(), Some("0.43.0"));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[cfg(unix)]
    #[test]
    fn external_probe_handles_valid_output_nonzero_exit_and_timeout() {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;

        use super::probe_external_mpv_version;

        let dir = std::env::temp_dir().join(format!(
            "mediaflick-version-probe-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let write_script = |name: &str, body: &str| {
            let script = dir.join(name);
            let mut file = std::fs::File::create(&script).expect("create script");
            file.write_all(body.as_bytes()).expect("write script");
            drop(file);
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod script");
            script
        };

        let ok_script = write_script(
            "mpv-ok.sh",
            "#!/bin/sh\necho 'mpv v0.41.0 Copyright © 2000-2025 mpv'\n",
        );
        assert_eq!(
            probe_external_mpv_version(&ok_script, Duration::from_secs(2)),
            Some("0.41.0".to_string())
        );

        let fail_script = write_script("mpv-fail.sh", "#!/bin/sh\necho 'mpv 0.41.0'\nexit 1\n");
        assert_eq!(
            probe_external_mpv_version(&fail_script, Duration::from_secs(2)),
            None
        );

        let hang_script = write_script("mpv-hang.sh", "#!/bin/sh\nsleep 10\n");
        let start = std::time::Instant::now();
        assert_eq!(
            probe_external_mpv_version(&hang_script, Duration::from_millis(120)),
            None
        );
        assert!(start.elapsed() < Duration::from_secs(2));
        let _ = std::fs::remove_dir_all(&dir);
    }

    proptest! {
        #[test]
        fn parsed_version_matches_release_format_with_optional_v_and_trailing_lines(
            major in 0u32..10,
            minor in 0u32..100,
            patch in 0u32..100,
            with_v in any::<bool>(),
            suffix in prop_oneof![
                Just(String::new()),
                Just("-dirty".to_string()),
                "[a-z0-9]{1,8}".prop_map(|hash| format!("-15-g{hash}")),
            ],
            trailing in "[ -~]{0,40}",
            extra_line in "[ -~]{0,40}",
        ) {
            let expected = format!("{major}.{minor}.{patch}{suffix}");
            let prefix = if with_v { "v" } else { "" };
            let raw = format!("mpv {prefix}{expected} {trailing}\n{extra_line}");
            prop_assert_eq!(parse_mpv_version(&raw), Some(expected));
        }

        #[test]
        fn non_mpv_first_lines_never_parse(
            head in "[a-z]{1,12}".prop_filter("not mpv", |token| token != "mpv"),
            rest in "[ -~]{0,40}",
        ) {
            let raw = format!("{head} {rest}");
            prop_assert_eq!(parse_mpv_version(&raw), None);
        }
    }
}
