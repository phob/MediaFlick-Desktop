use std::cmp::Ordering;
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{Read, Write as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Deserialize;
use sha2::{Digest, Sha256};

use super::highlights::{self, ReleaseHighlights};

pub(crate) const TEST_ORIGIN: Option<&str> = option_env!("MEDIAFLICK_DESKTOP_UPDATE_TEST_ORIGIN");
const GITHUB_API_ORIGIN: &str = "https://api.github.com";
const RELEASES_PATH: &str = "/repos/phob/mediaflick-desktop/releases";
const RELEASES_PER_PAGE: usize = 50;
const WINDOWS_UNINSTALLER: &str = "unins000.exe";
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(150);

pub type UpdaterResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Debug, Clone)]
pub struct UpdateRelease {
    pub version: String,
    pub asset: Option<UpdateAsset>,
    pub releases: Vec<ReleaseHighlights>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateAsset {
    name: String,
    browser_download_url: String,
    pub size: Option<u64>,
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    body: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<UpdateAsset>,
}

pub fn check_for_update() -> UpdaterResult<Option<UpdateRelease>> {
    let agent = update_agent();
    let latest = github_json::<GithubRelease>(&agent, "/latest")?;
    let version = normalized_version(&latest.tag_name);
    let current = env!("CARGO_PKG_VERSION");
    if !is_release_version(&version) || !version_is_newer(&version, current) {
        return Ok(None);
    }

    let releases = highlights_since(&agent, &latest, &version, current);
    let installs = can_install_updates();
    let asset = if installs {
        latest.assets.into_iter().find(is_windows_installer)
    } else {
        None
    };
    if cfg!(target_os = "windows") && installs && asset.is_none() {
        tracing::warn!(
            target: "updater",
            version,
            "latest release does not contain a supported auto-update asset for this platform"
        );
        return Ok(None);
    }

    Ok(Some(UpdateRelease {
        version,
        asset,
        releases,
    }))
}

fn can_install_updates() -> bool {
    if cfg!(target_os = "windows") {
        std::env::current_exe().is_ok_and(|exe| exe.with_file_name(WINDOWS_UNINSTALLER).is_file())
    } else {
        TEST_ORIGIN.is_some()
    }
}

fn highlights_since(
    agent: &ureq::Agent,
    latest: &GithubRelease,
    version: &str,
    current: &str,
) -> Vec<ReleaseHighlights> {
    let skipped =
        github_json::<Vec<GithubRelease>>(agent, &format!("?per_page={RELEASES_PER_PAGE}"))
            .unwrap_or_else(|error| {
                tracing::warn!(
                    target: "updater",
                    "failed to read the notes of skipped releases: {error}"
                );
                Vec::new()
            });
    let skipped = skipped
        .iter()
        .filter(|release| !release.draft && !release.prerelease)
        .map(|release| (normalized_version(&release.tag_name), release))
        .filter(|(skipped, _)| {
            is_release_version(skipped)
                && version_order(skipped, version).is_lt()
                && version_order(skipped, current).is_gt()
        });
    highlights::newest_first(
        std::iter::once((version.to_string(), latest))
            .chain(skipped)
            .map(|(version, release)| {
                let notes = release.body.as_deref().unwrap_or_default();
                (version, highlights::parse(notes))
            }),
    )
}

fn github_json<T: serde::de::DeserializeOwned>(
    agent: &ureq::Agent,
    path: &str,
) -> UpdaterResult<T> {
    let origin = TEST_ORIGIN.unwrap_or(GITHUB_API_ORIGIN);
    let mut response = agent
        .get(format!("{origin}{RELEASES_PATH}{path}"))
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .call()?;
    Ok(response.body_mut().read_json()?)
}

pub fn installer_ready<F>(version: &str, asset: &UpdateAsset, progress: F) -> UpdaterResult<PathBuf>
where
    F: FnMut(u64, Option<u64>),
{
    let directory = installers_dir().join(safe_file_name(version));
    let installer = directory.join(safe_file_name(&asset.name));
    remove_installers_except(Some(&directory));
    if is_intact(&installer, asset) {
        return Ok(installer);
    }
    fs::create_dir_all(&directory)?;
    download_to_file(
        &asset.browser_download_url,
        asset.size,
        &installer,
        progress,
    )?;
    if !is_intact(&installer, asset) {
        let _ = fs::remove_file(&installer);
        return Err(std::io::Error::other("the download does not match the release").into());
    }
    Ok(installer)
}

pub fn remove_installers_except(kept: Option<&Path>) {
    let Ok(entries) = fs::read_dir(installers_dir()) else {
        return;
    };
    for path in entries.filter_map(|entry| Some(entry.ok()?.path())) {
        if Some(path.as_path()) != kept
            && let Err(error) = fs::remove_dir_all(&path)
        {
            tracing::debug!(
                target: "updater",
                path = %path.display(),
                "could not remove an old update download: {error}"
            );
        }
    }
}

fn installers_dir() -> PathBuf {
    std::env::temp_dir().join("mediaflick-desktop-installers")
}

fn is_intact(installer: &Path, asset: &UpdateAsset) -> bool {
    let Ok(metadata) = fs::metadata(installer) else {
        return false;
    };
    if asset.size.is_some_and(|size| size != metadata.len()) {
        return false;
    }
    let Some(expected) = asset
        .digest
        .as_deref()
        .and_then(|digest| digest.strip_prefix("sha256:"))
    else {
        return asset.size.is_some();
    };
    sha256_hex(installer).is_ok_and(|found| found.eq_ignore_ascii_case(expected))
}

fn sha256_hex(path: &Path) -> std::io::Result<String> {
    let mut hasher = Sha256::new();
    let mut file = File::open(path)?;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let mut hex = String::new();
    for byte in hasher.finalize() {
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

pub(crate) fn download_to_file<F>(
    url: &str,
    fallback_size: Option<u64>,
    dest: &Path,
    mut progress: F,
) -> UpdaterResult<()>
where
    F: FnMut(u64, Option<u64>),
{
    if !is_trusted_release_url(url) {
        return Err(std::io::Error::other(format!(
            "refusing to download from untrusted URL: {url}"
        ))
        .into());
    }

    let partial_path = dest.with_extension("download");
    let mut response = download_agent()
        .get(url)
        .header("Accept", "application/octet-stream")
        .call()?;
    let total = content_length(&response).or(fallback_size);

    let mut reader = response.body_mut().as_reader();
    let mut file = File::create(&partial_path)?;
    let mut downloaded = 0u64;
    let mut last_progress = Instant::now() - PROGRESS_INTERVAL;
    let mut buffer = [0u8; 64 * 1024];

    progress(downloaded, total);
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read])?;
        downloaded = downloaded.saturating_add(read as u64);
        if last_progress.elapsed() >= PROGRESS_INTERVAL {
            progress(downloaded, total);
            last_progress = Instant::now();
        }
    }
    file.flush()?;
    drop(file);
    let _ = fs::remove_file(dest);
    fs::rename(&partial_path, dest)?;
    progress(downloaded, total);
    Ok(())
}

pub fn start_installer(installer: &Path) -> UpdaterResult<()> {
    let mut command = if cfg!(target_os = "windows") {
        std::process::Command::new(installer)
    } else {
        let mut shell = std::process::Command::new("sh");
        shell.arg(installer);
        shell
    };
    command
        .args([
            "/SILENT",
            "/SUPPRESSMSGBOXES",
            "/NORESTART",
            "/CLOSEAPPLICATIONS",
            "/RESTARTAPPLICATIONS",
            "/MEDIAFLICKAUTOSTART=1",
        ])
        .spawn()?;
    Ok(())
}

pub(crate) fn update_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(HTTP_TIMEOUT))
        .user_agent(format!("mediaflick-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

fn download_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(HTTP_TIMEOUT))
        .timeout_recv_response(Some(HTTP_TIMEOUT))
        .timeout_per_read(Some(HTTP_TIMEOUT))
        .user_agent(format!("mediaflick-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

fn is_windows_installer(asset: &UpdateAsset) -> bool {
    let name = asset.name.to_ascii_lowercase();
    name.starts_with("mediaflickdesktop-setup-") && name.ends_with(".exe")
}

fn is_release_version(version: &str) -> bool {
    let parts = version.split('.').collect::<Vec<_>>();
    parts.len() == 3
        && parts
            .iter()
            .all(|part| part.len() <= 9 && part.parse::<u32>().is_ok() && !part.starts_with('+'))
}

fn normalized_version(version: &str) -> String {
    version
        .trim()
        .trim_start_matches(['v', 'V'])
        .trim()
        .to_string()
}

pub(crate) fn version_order(left: &str, right: &str) -> Ordering {
    Precedence::parse(left).cmp(&Precedence::parse(right))
}

fn version_is_newer(latest: &str, current: &str) -> bool {
    match (Precedence::parse(latest), Precedence::parse(current)) {
        (Some(latest), Some(current)) => latest > current,
        _ => false,
    }
}

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
enum PrereleaseIdentifier {
    Numeric(u64),
    Alphanumeric(String),
}

#[derive(Debug)]
struct Precedence {
    core: Vec<u64>,
    prerelease: Vec<PrereleaseIdentifier>,
}

impl Precedence {
    fn parse(version: &str) -> Option<Self> {
        let normalized = normalized_version(version);
        let without_build = normalized
            .split_once('+')
            .map_or(normalized.as_str(), |(version, _)| version);
        let (core, prerelease) = without_build
            .split_once('-')
            .map_or((without_build, None), |(core, prerelease)| {
                (core, Some(prerelease))
            });
        let core = core
            .split('.')
            .map(numeric_identifier)
            .collect::<Option<Vec<_>>>()?;
        let prerelease = prerelease
            .map_or_else(Vec::new, |prerelease| prerelease.split('.').collect())
            .into_iter()
            .map(|identifier| {
                (!identifier.is_empty()).then(|| {
                    numeric_identifier(identifier).map_or_else(
                        || PrereleaseIdentifier::Alphanumeric(identifier.to_owned()),
                        PrereleaseIdentifier::Numeric,
                    )
                })
            })
            .collect::<Option<Vec<_>>>()?;
        Some(Self { core, prerelease })
    }
}

fn numeric_identifier(part: &str) -> Option<u64> {
    if part.bytes().all(|byte| byte.is_ascii_digit()) {
        part.parse().ok()
    } else {
        None
    }
}

impl Ord for Precedence {
    fn cmp(&self, other: &Self) -> Ordering {
        let length = self.core.len().max(other.core.len());
        (0..length)
            .map(|index| {
                let left = self.core.get(index).copied().unwrap_or(0);
                let right = other.core.get(index).copied().unwrap_or(0);
                left.cmp(&right)
            })
            .find(|ordering| ordering.is_ne())
            .unwrap_or_else(
                || match (self.prerelease.is_empty(), other.prerelease.is_empty()) {
                    (true, true) => Ordering::Equal,
                    (true, false) => Ordering::Greater,
                    (false, true) => Ordering::Less,
                    (false, false) => self.prerelease.cmp(&other.prerelease),
                },
            )
    }
}

impl PartialOrd for Precedence {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Precedence {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}

impl Eq for Precedence {}

fn content_length(response: &ureq::http::Response<ureq::Body>) -> Option<u64> {
    response
        .headers()
        .get("Content-Length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
}

fn is_trusted_release_url(url: &str) -> bool {
    if TEST_ORIGIN.is_some_and(|origin| url.starts_with(&format!("{origin}/"))) {
        return true;
    }
    let Ok(uri) = url.parse::<ureq::http::Uri>() else {
        return false;
    };
    let Some(host) = uri.host().filter(|_| uri.scheme_str() == Some("https")) else {
        return false;
    };
    host.eq_ignore_ascii_case("github.com")
        || host.eq_ignore_ascii_case("api.github.com")
        || host.eq_ignore_ascii_case("githubusercontent.com")
        || host
            .to_ascii_lowercase()
            .ends_with(".githubusercontent.com")
}

pub(crate) fn safe_file_name(name: &str) -> String {
    let sanitized = name
        .chars()
        .map(|ch| match ch {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '.' | '-' | '_' => ch,
            _ => '_',
        })
        .collect::<String>();
    if sanitized.is_empty() {
        "MediaFlickDesktop-Setup.exe".to_string()
    } else {
        sanitized
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::{is_release_version, is_trusted_release_url, version_is_newer};

    const SEMVER_SPEC_PRECEDENCE: [&str; 8] = [
        "1.0.0-alpha",
        "1.0.0-alpha.1",
        "1.0.0-alpha.beta",
        "1.0.0-beta",
        "1.0.0-beta.2",
        "1.0.0-beta.11",
        "1.0.0-rc.1",
        "1.0.0",
    ];

    #[test]
    fn compares_release_versions() {
        assert!(version_is_newer("v0.1.3", "0.1.2"));
        assert!(version_is_newer("1.0", "0.9.9"));
        assert!(!version_is_newer("0.1.2", "0.1.2"));
        assert!(!version_is_newer("0.1.1", "0.1.2"));
    }

    #[test]
    fn only_a_plain_release_version_names_an_update() {
        assert!(is_release_version("0.3.0"));
        for tag in [
            "",
            "0.3",
            "0.3.0.1",
            "0.3.0-rc.1",
            "0.3.+1",
            "../../x",
            "companion-v0.2.3.0",
        ] {
            assert!(!is_release_version(tag), "{tag}");
        }
    }

    #[test]
    fn a_release_candidate_is_offered_its_final_release() {
        assert!(version_is_newer("v0.2.3", "0.2.3-rc.1"));
        assert!(version_is_newer("0.2.3", "0.2.3-rc.2"));
        assert!(!version_is_newer("0.2.3-rc.1", "0.2.3"));
        assert!(version_is_newer("0.2.3-rc.2", "0.2.3-rc.1"));
        assert!(!version_is_newer("0.2.3-rc.1", "0.2.3-rc.2"));
        assert!(!version_is_newer("0.2.3-rc.1", "0.2.3-rc.1"));
    }

    #[test]
    fn a_release_candidate_is_never_offered_an_older_release() {
        assert!(!version_is_newer("0.2.2", "0.2.3-rc.1"));
        assert!(version_is_newer("0.2.3-rc.1", "0.2.2"));
        assert!(version_is_newer("0.2.4-rc.1", "0.2.3"));
    }

    #[test]
    fn a_dev_build_sorts_between_previous_and_next_releases() {
        let ordered = ["0.2.3", "0.3.0-dev", "0.3.0-rc.1", "0.3.0"];
        for (index, older) in ordered.iter().enumerate() {
            for (other, newer) in ordered.iter().enumerate() {
                assert_eq!(
                    version_is_newer(newer, older),
                    other > index,
                    "{newer} newer than {older}"
                );
            }
        }
        assert!(!is_release_version("0.3.0-dev"));
    }

    #[test]
    fn build_metadata_does_not_affect_precedence() {
        assert!(!version_is_newer("1.0.0+build.2", "1.0.0"));
        assert!(!version_is_newer("1.0.0", "1.0.0+build.2"));
        assert!(version_is_newer("1.0.0+build.1", "1.0.0-rc.1+build.9"));
    }

    #[test]
    fn follows_the_semver_specification_example_ordering() {
        for (index, older) in SEMVER_SPEC_PRECEDENCE.iter().enumerate() {
            for (other, newer) in SEMVER_SPEC_PRECEDENCE.iter().enumerate() {
                assert_eq!(
                    version_is_newer(newer, older),
                    other > index,
                    "{newer} newer than {older}"
                );
            }
        }
    }

    #[test]
    fn unreadable_versions_are_never_newer() {
        for broken in ["", "v", "latest", "0.2.x", "0.2.3-", "0.2.3-rc..1"] {
            assert!(!version_is_newer(broken, "0.2.2"), "{broken:?}");
            assert!(!version_is_newer("0.2.3", broken), "{broken:?}");
        }
    }

    fn release_candidate() -> impl Strategy<Value = (u8, u8, u8, Option<u8>)> {
        (0_u8..4, 0_u8..4, 0_u8..4, proptest::option::of(1_u8..12))
    }

    fn written((major, minor, patch, rc): (u8, u8, u8, Option<u8>)) -> String {
        rc.map_or_else(
            || format!("{major}.{minor}.{patch}"),
            |rc| format!("{major}.{minor}.{patch}-rc.{rc}"),
        )
    }

    fn precedence((major, minor, patch, rc): (u8, u8, u8, Option<u8>)) -> (u8, u8, u8, bool, u8) {
        (major, minor, patch, rc.is_none(), rc.unwrap_or(0))
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(512))]

        #[test]
        fn release_candidates_follow_the_release_precedence(
            latest in release_candidate(),
            current in release_candidate(),
        ) {
            prop_assert_eq!(
                version_is_newer(&written(latest), &written(current)),
                precedence(latest) > precedence(current),
                "{} newer than {}", written(latest), written(current)
            );
        }

        #[test]
        fn a_final_release_is_newer_than_each_of_its_candidates(
            (major, minor, patch, rc) in (0_u16..100, 0_u16..100, 0_u16..100, 1_u32..1000),
        ) {
            let release = format!("{major}.{minor}.{patch}");
            let candidate = format!("{release}-rc.{rc}");
            prop_assert!(version_is_newer(&release, &candidate));
            prop_assert!(!version_is_newer(&candidate, &release));
        }
    }

    #[test]
    fn trusts_only_github_https_urls() {
        assert!(is_trusted_release_url(
            "https://github.com/phob/mediaflick-desktop/releases/download/v1/setup.exe"
        ));
        assert!(is_trusted_release_url(
            "https://objects.githubusercontent.com/abc/setup.exe"
        ));
        assert!(!is_trusted_release_url(
            "http://github.com/phob/mediaflick-desktop/releases/download/v1/setup.exe"
        ));
        assert!(!is_trusted_release_url(
            "https://evil.example.com/setup.exe"
        ));
        assert!(!is_trusted_release_url(
            "https://github.com.evil.example.com/setup.exe"
        ));
        assert!(!is_trusted_release_url(
            "https://evil.example.com/github.com/setup.exe"
        ));
        assert!(!is_trusted_release_url(
            "https://github.com@evil.example.com/setup.exe"
        ));
    }
}
