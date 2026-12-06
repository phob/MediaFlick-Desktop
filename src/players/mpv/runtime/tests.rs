use super::*;
use serde_json::json;
use std::ffi::OsStr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

#[test]
fn client_api_accepts_supported_major_with_any_minor() {
    for minor in [0, 1, 0xffff] {
        let version = (2 << 16) | minor;
        assert_eq!(
            validate_client_api(version).expect("supported API"),
            (2, minor)
        );
    }
}

#[test]
fn client_api_rejects_incompatible_majors() {
    for major in [0, 1, 3, 0xffff] {
        let version = (major << 16) | 42;
        assert!(validate_client_api(version).is_err(), "major {major}");
    }
}

unsafe extern "C" fn no_scripting_options(
    _handle: *mut MpvHandle,
    name: *const c_char,
    _value: *const c_char,
) -> c_int {
    // SAFETY: configure_libmpv_options passes a live, terminated CString.
    match unsafe { CStr::from_ptr(name) }.to_bytes() {
        b"load-scripts" | b"osc" => MPV_ERROR_OPTION_NOT_FOUND,
        _ => 0,
    }
}

unsafe extern "C" fn test_error(_status: c_int) -> *const c_char {
    c"test option error".as_ptr()
}

#[test]
fn standard_profile_initializes_without_scripting_but_svp_requires_it() {
    let configure = |profile| {
        configure_libmpv_options(
            std::ptr::null_mut(),
            no_scripting_options,
            test_error,
            "test-ipc",
            FullscreenBehavior::Windowed,
            profile,
            #[cfg(target_os = "linux")]
            false,
        )
    };
    assert!(configure(LibmpvProfile::Standard).is_ok());
    assert!(configure(LibmpvProfile::Svp).is_err());
}

#[cfg(target_os = "windows")]
#[test]
#[ignore = "requires MEDIAFLICK_DESKTOP_LIBMPV_PATH"]
fn configured_svp_library_initializes_the_svp_pipe() {
    let path = std::env::var_os("MEDIAFLICK_DESKTOP_LIBMPV_PATH")
        .expect("MEDIAFLICK_DESKTOP_LIBMPV_PATH must point to libmpv");
    let ipc_path = r"\\.\pipe\mpvpipe";
    let mut runtime = MpvRuntime::start(
        MpvRuntimeKind::Library,
        LibmpvProfile::Svp,
        Path::new(&path),
        ipc_path,
        FullscreenBehavior::Windowed,
    )
    .expect("initialize SVP-compatible libmpv");
    let shutdown = AtomicBool::new(false);
    let (worker, _) = crate::players::mpv::ipc::start_ipc_worker(
        ipc_path,
        Duration::from_secs(5),
        &shutdown,
        || runtime.is_alive(),
    )
    .expect("connect to the SVP mpv pipe");

    assert!(runtime.is_alive().expect("poll SVP-compatible libmpv"));
    runtime.stop();
    worker.shutdown();
}

#[test]
#[ignore = "requires MEDIAFLICK_DESKTOP_LIBMPV_PATH"]
fn configured_library_initializes_its_ipc_server() {
    let path = std::env::var_os("MEDIAFLICK_DESKTOP_LIBMPV_PATH")
        .expect("MEDIAFLICK_DESKTOP_LIBMPV_PATH must point to libmpv");
    let ipc_path = crate::players::mpv::ipc::make_ipc_path();
    let mut runtime = MpvRuntime::start(
        MpvRuntimeKind::Library,
        LibmpvProfile::Standard,
        Path::new(&path),
        &ipc_path,
        FullscreenBehavior::Windowed,
    )
    .expect("initialize configured libmpv");
    let shutdown = AtomicBool::new(false);
    let (worker, events) = crate::players::mpv::ipc::start_ipc_worker(
        &ipc_path,
        Duration::from_secs(5),
        &shutdown,
        || runtime.is_alive(),
    )
    .expect("connect to libmpv IPC");

    assert!(runtime.is_alive().expect("poll libmpv"));
    if let Some(media_path) = std::env::var_os("MEDIAFLICK_DESKTOP_LIBMPV_MEDIA_PATH") {
        assert_media_playback(&mut runtime, &worker, &events, Path::new(&media_path));
    }
    runtime.stop();
    worker.shutdown();
}

fn assert_media_playback(
    runtime: &mut MpvRuntime,
    worker: &crate::players::mpv::ipc::IpcWorker,
    events: &Receiver<crate::players::mpv::ipc::MpvEvent>,
    media_path: &Path,
) {
    worker
        .send_with_timeout(
            json!({
                "command": ["loadfile", media_path.to_string_lossy()],
                "request_id": 9_001,
            }),
            Duration::from_secs(5),
        )
        .expect("load smoke-test media");

    let deadline = Instant::now() + Duration::from_secs(10);
    let mut loaded = false;
    let mut advanced = false;
    while Instant::now() < deadline && !(loaded && advanced) {
        assert!(runtime.is_alive().expect("poll libmpv during playback"));
        match events.recv_timeout(Duration::from_millis(250)) {
            Ok(event) if event.name == "file-loaded" => loaded = true,
            Ok(event)
                if event.name == "property-change"
                    && matches!(
                        event.property.as_deref(),
                        Some("time-pos" | "playback-time")
                    ) =>
            {
                advanced = event
                    .data
                    .as_ref()
                    .and_then(serde_json::Value::as_f64)
                    .is_some_and(|position| position > 0.05);
            }
            Ok(_) | Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                panic!("libmpv IPC events disconnected during playback")
            }
        }
    }
    assert!(loaded, "libmpv did not report file-loaded");
    assert!(advanced, "libmpv playback time did not advance");
}

#[test]
fn default_platform_options_enable_gpu_next_and_colorspace_on_windows_and_linux() {
    let win = default_platform_options(true, false);
    for pair in [
        ("vo", "gpu-next"),
        ("gpu-api", "d3d11,opengl"),
        ("gpu-context", "d3d11,win"),
        ("d3d11-flip", "yes"),
        ("target-colorspace-hint", "auto"),
        ("osd-level", "0"),
        ("osc", "no"),
    ] {
        assert!(win.contains(&pair), "missing Windows option {pair:?}");
    }
    let lin = default_platform_options(false, true);
    for pair in [
        ("vo", "gpu-next"),
        ("gpu-api", "vulkan,opengl"),
        ("gpu-context", "x11vk,x11egl"),
        ("gpu-sw", "yes"),
        ("osd-level", "0"),
        ("x11-name", "io.github.phob.MediaFlickDesktop"),
        ("osc", "no"),
    ] {
        assert!(lin.contains(&pair), "missing Linux option {pair:?}");
    }
    assert!(default_platform_options(false, false).is_empty());
}

#[test]
fn wayland_platform_options_use_wayland_vulkan_pulse_and_hdr_hint() {
    let opts = wayland_platform_options();
    for pair in [
        ("vo", "gpu-next"),
        ("gpu-api", "vulkan,opengl"),
        ("gpu-context", "waylandvk,wayland"),
        ("ao", "pulse,alsa"),
        ("target-colorspace-hint", "auto"),
        ("gpu-sw", "yes"),
        ("osd-level", "0"),
        ("osc", "no"),
        ("clipboard-backends", "none"),
        ("clipboard-monitor", "no"),
    ] {
        assert!(opts.contains(&pair), "missing Wayland option {pair:?}");
    }
}

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(name: &str) -> Self {
        static NEXT_ID: AtomicUsize = AtomicUsize::new(1);
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "mf-runtime-test-{}-{}-{id}",
            name,
            std::process::id()
        ));
        std::fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    fn write_file(&self, name: &str) -> PathBuf {
        let file = self.path.join(name);
        std::fs::File::create(&file).expect("create temp file");
        file
    }

    fn create_dir(&self, name: &str) -> PathBuf {
        let dir = self.path.join(name);
        std::fs::create_dir_all(&dir).expect("create subdir");
        dir
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

#[test]
fn linux_ca_bundle_candidates_cover_standard_distro_paths_in_order() {
    assert_eq!(
        LINUX_CA_BUNDLE_CANDIDATES,
        &[
            "/etc/ssl/certs/ca-certificates.crt",
            "/etc/pki/tls/certs/ca-bundle.crt",
            "/etc/ssl/ca-bundle.pem",
            "/etc/pki/tls/cacert.pem",
            "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
            "/etc/ssl/cert.pem",
        ]
    );
}

#[test]
fn resolve_ca_bundle_prefers_valid_env_override() {
    let dir = TempDir::new("env-override");
    let env_file = dir.write_file("override.crt");
    let cand_file = dir.write_file("candidate.crt");
    let cand_str = cand_file.to_string_lossy().into_owned();
    let expected = env_file.to_string_lossy().into_owned();

    assert_eq!(
        resolve_ca_bundle_path(Some(env_file.as_os_str()), &[cand_str.as_str()]),
        Some(expected)
    );
}

#[test]
fn resolve_ca_bundle_falls_back_when_env_override_is_empty_missing_directory_or_non_utf8() {
    let dir = TempDir::new("env-fallback");
    let missing_env = dir.path.join("missing-env.crt");
    let dir_env = dir.create_dir("env-dir");
    let missing_cand = dir.path.join("missing-cand.crt");
    let dir_cand = dir.create_dir("cand-dir");
    let valid_cand = dir.write_file("valid-cand.crt");

    let missing_cand_str = missing_cand.to_string_lossy().into_owned();
    let dir_cand_str = dir_cand.to_string_lossy().into_owned();
    let valid_cand_str = valid_cand.to_string_lossy().into_owned();
    let candidates = [
        missing_cand_str.as_str(),
        dir_cand_str.as_str(),
        valid_cand_str.as_str(),
    ];

    assert_eq!(
        resolve_ca_bundle_path(Some(OsStr::new("")), &candidates),
        Some(valid_cand_str.clone())
    );
    assert_eq!(
        resolve_ca_bundle_path(Some(missing_env.as_os_str()), &candidates),
        Some(valid_cand_str.clone())
    );
    assert_eq!(
        resolve_ca_bundle_path(Some(dir_env.as_os_str()), &candidates),
        Some(valid_cand_str.clone())
    );

    #[cfg(unix)]
    {
        use std::ffi::OsString;
        use std::os::unix::ffi::OsStringExt;
        let non_utf8 = OsString::from_vec(vec![b'/', 0xff]);
        assert_eq!(
            resolve_ca_bundle_path(Some(non_utf8.as_os_str()), &candidates),
            Some(valid_cand_str)
        );
    }
}

#[test]
fn resolve_ca_bundle_picks_first_existing_candidate_and_returns_none_when_absent() {
    let dir = TempDir::new("candidates");
    let missing = dir.path.join("missing.crt");
    let subdir = dir.create_dir("subdir");
    let first = dir.write_file("first.crt");
    let second = dir.write_file("second.crt");

    let missing_str = missing.to_string_lossy().into_owned();
    let subdir_str = subdir.to_string_lossy().into_owned();
    let first_str = first.to_string_lossy().into_owned();
    let second_str = second.to_string_lossy().into_owned();

    assert_eq!(
        resolve_ca_bundle_path(
            None,
            &[
                missing_str.as_str(),
                subdir_str.as_str(),
                first_str.as_str(),
                second_str.as_str(),
            ]
        ),
        Some(first_str)
    );
    assert_eq!(
        resolve_ca_bundle_path(None, &[missing_str.as_str(), subdir_str.as_str()]),
        None
    );
}

#[cfg(target_os = "linux")]
std::thread_local! {
    static RECORDED_LINUX_OPTIONS: std::cell::RefCell<Vec<(String, String)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(target_os = "linux")]
unsafe extern "C" fn record_linux_options(
    _handle: *mut MpvHandle,
    name: *const c_char,
    value: *const c_char,
) -> c_int {
    // SAFETY: configure_libmpv_options passes live, NUL-terminated CStrings.
    let key = unsafe { CStr::from_ptr(name) }
        .to_string_lossy()
        .into_owned();
    // SAFETY: configure_libmpv_options passes live, NUL-terminated CStrings.
    let val = unsafe { CStr::from_ptr(value) }
        .to_string_lossy()
        .into_owned();
    RECORDED_LINUX_OPTIONS.with(|recorded| recorded.borrow_mut().push((key, val)));
    0
}

#[cfg(target_os = "linux")]
#[test]
fn linux_configure_libmpv_options_enables_tls_verify() {
    for use_wayland in [false, true] {
        RECORDED_LINUX_OPTIONS.with(|recorded| recorded.borrow_mut().clear());
        let res = configure_libmpv_options(
            std::ptr::null_mut(),
            record_linux_options,
            test_error,
            "test-ipc",
            FullscreenBehavior::Windowed,
            LibmpvProfile::Standard,
            use_wayland,
        );
        assert!(res.is_ok(), "configure_libmpv_options failed: {res:?}");
        let recorded = RECORDED_LINUX_OPTIONS.with(|recorded| recorded.borrow().clone());
        assert!(
            recorded
                .iter()
                .any(|(k, v)| k == "tls-verify" && v == "yes"),
            "expected tls-verify=yes for use_wayland={use_wayland}, got {recorded:?}"
        );
    }
}
