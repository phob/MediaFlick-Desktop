use std::cmp::Ordering;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const GITHUB_LATEST_RELEASE_API_URL: &str =
    "https://api.github.com/repos/phob/mediaflick-desktop/releases/latest";
pub const GITHUB_LATEST_RELEASE_PAGE_URL: &str =
    "https://github.com/phob/mediaflick-desktop/releases/latest";
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(150);

pub type UpdaterResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRelease {
    pub version: String,
    pub automatic_install: bool,
    pub asset: Option<UpdateAsset>,
}

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAsset {
    pub name: String,
    pub browser_download_url: String,
    pub size: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[cfg(target_os = "windows")]
    assets: Vec<GithubAsset>,
}

#[cfg(target_os = "windows")]
#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    size: Option<u64>,
}

pub fn check_for_update() -> UpdaterResult<Option<UpdateRelease>> {
    let agent = update_agent();
    let mut response = agent
        .get(GITHUB_LATEST_RELEASE_API_URL)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .call()?;
    let release = response.body_mut().read_json::<GithubRelease>()?;
    let version = normalized_version(&release.tag_name);
    if !version_is_newer(&version, env!("CARGO_PKG_VERSION")) {
        return Ok(None);
    }

    #[cfg(target_os = "windows")]
    let asset = select_windows_installer(release.assets).map(|asset| UpdateAsset {
        name: asset.name,
        browser_download_url: asset.browser_download_url,
        size: asset.size,
    });
    #[cfg(not(target_os = "windows"))]
    let asset: Option<UpdateAsset> = None;
    if cfg!(target_os = "windows") && asset.is_none() {
        tracing::warn!(
            target: "updater",
            version,
            "latest release does not contain a supported auto-update asset for this platform"
        );
        return Ok(None);
    }

    Ok(Some(UpdateRelease {
        version,
        automatic_install: asset.is_some(),
        asset,
    }))
}

pub fn download_update<F>(release: &UpdateRelease, progress: F) -> UpdaterResult<PathBuf>
where
    F: FnMut(u64, Option<u64>) + Send + 'static,
{
    let Some(asset) = &release.asset else {
        return Err(std::io::Error::other("update release has no downloadable asset").into());
    };

    if !is_trusted_release_url(&asset.browser_download_url) {
        return Err(std::io::Error::other(format!(
            "refusing to download update asset from untrusted URL: {}",
            asset.browser_download_url
        ))
        .into());
    }

    let download_dir = unique_download_dir();
    fs::create_dir_all(&download_dir)?;
    let installer_path = download_dir.join(safe_file_name(&asset.name));

    download_to_file(
        &asset.browser_download_url,
        asset.size,
        &installer_path,
        progress,
    )?;
    Ok(installer_path)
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
    let agent = update_agent();
    let mut response = agent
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

#[cfg(target_os = "windows")]
pub fn start_installer(installer_path: &Path) -> UpdaterResult<()> {
    std::process::Command::new(installer_path)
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

#[cfg(not(target_os = "windows"))]
pub fn start_installer(_installer_path: &Path) -> UpdaterResult<()> {
    Err(std::io::Error::other("automatic installation is only supported on Windows").into())
}

pub fn update_available_script(release: &str) -> String {
    include_str!("update_toast.js")
        .replace("{{update_payload}}", release)
        .replace("{{bridge_token}}", crate::jellyfin::bridge::bridge_token())
}

pub(crate) fn update_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(HTTP_TIMEOUT))
        .user_agent(format!("mediaflick-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

#[cfg(target_os = "windows")]
fn select_windows_installer(assets: Vec<GithubAsset>) -> Option<GithubAsset> {
    assets.into_iter().find(|asset| {
        let name = asset.name.to_ascii_lowercase();
        name.starts_with("mediaflickdesktop-setup-") && name.ends_with(".exe")
    })
}

fn normalized_version(version: &str) -> String {
    version
        .trim()
        .trim_start_matches(['v', 'V'])
        .trim()
        .to_string()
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

pub(crate) fn unique_download_dir() -> PathBuf {
    let nonce = crate::app::clock::since_epoch().as_nanos();
    std::env::temp_dir()
        .join("mediaflick-desktop-updates")
        .join(format!("{}-{nonce}", std::process::id()))
}

fn is_trusted_release_url(url: &str) -> bool {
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

    use super::{is_trusted_release_url, version_is_newer};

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
