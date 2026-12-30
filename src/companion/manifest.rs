use std::time::Duration;

use serde::Deserialize;

use crate::maintenance::updater::{self, UpdaterResult, version_order};

const ORIGIN: &str = "https://flick.media";
const PATH: &str = "/companion/manifest.json";
const PLUGIN: &str = "11d8f2bb-2b9d-4ce1-8c33-5a0f809dfd2f";
const TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Deserialize)]
struct ListedPlugin {
    guid: String,
    versions: Vec<ListedVersion>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListedVersion {
    version: String,
    target_abi: String,
}

pub(super) fn newest_for(server: &str) -> UpdaterResult<Option<String>> {
    let origin = updater::TEST_ORIGIN.unwrap_or(ORIGIN);
    let mut response = updater::update_agent()
        .get(format!("{origin}{PATH}"))
        .config()
        .timeout_global(Some(TIMEOUT))
        .build()
        .call()?;
    Ok(newest_in(response.body_mut().read_json()?, server))
}

fn newest_in(plugins: Vec<ListedPlugin>, server: &str) -> Option<String> {
    plugins
        .into_iter()
        .filter(|plugin| plugin.guid == PLUGIN)
        .flat_map(|plugin| plugin.versions)
        .filter(|listed| version_order(&listed.target_abi, server).is_le())
        .map(|listed| listed.version)
        .max_by(|left, right| version_order(left, right))
        .map(|version| short(&version))
}

fn short(version: &str) -> String {
    version.splitn(4, '.').take(3).collect::<Vec<_>>().join(".")
}

#[cfg(test)]
mod tests {
    use super::newest_in;

    const PUBLISHED: &str = include_str!("../../website/public/companion/manifest.json");

    fn newest(manifest: &str, server: &str) -> Option<String> {
        newest_in(serde_json::from_str(manifest).expect("manifest"), server)
    }

    #[test]
    fn the_published_manifest_is_readable() {
        assert!(newest(PUBLISHED, "99.0.0").is_some());
        assert_eq!(newest(PUBLISHED, "10.11.0"), None);
    }

    #[test]
    fn only_versions_the_server_can_install_count() {
        let manifest = r#"[
            {"guid":"another-plugin","versions":[{"version":"99.0.0.0","targetAbi":"12.0.0.0"}]},
            {"guid":"11d8f2bb-2b9d-4ce1-8c33-5a0f809dfd2f","versions":[
                {"version":"0.9.0.0","targetAbi":"12.0.0.0"},
                {"version":"0.10.0.0","targetAbi":"12.0.0.0"},
                {"version":"9.0.0.0","targetAbi":"14.0.0.0"}
            ]}
        ]"#;
        assert_eq!(newest(manifest, "12.4.0").as_deref(), Some("0.10.0"));
        assert_eq!(newest(manifest, "14.0.0").as_deref(), Some("9.0.0"));
        assert_eq!(newest(manifest, "10.11.0"), None);
    }
}
