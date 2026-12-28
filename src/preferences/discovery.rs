use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::discovery::TitleRef;
use crate::integrations::ai::{self, ProviderConfig, ProviderKind};
use crate::jellyfin::session::Live;

use super::AccountKey;
use super::json_file::{
    RecoveryNotice, Versioned, invalid_data, load_versioned_with_recovery, mutate_locked,
    replace_backup_with_primary, save_with_backup,
};
use super::store::config_dir;

const DISCOVERY_VERSION: u32 = 1;
const MAX_DISMISSED: usize = 5_000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedProvider {
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    web_search: Option<bool>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveryAccount {
    #[serde(flatten)]
    key: AccountKey,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    claude_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    active_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    providers: Vec<SavedProvider>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    dismissed: Vec<TitleRef>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveryFile {
    version: u32,
    #[serde(default)]
    accounts: Vec<DiscoveryAccount>,
}

impl Versioned for DiscoveryFile {
    fn document_version(&self) -> u32 {
        self.version
    }
}

impl Default for DiscoveryFile {
    fn default() -> Self {
        Self {
            version: DISCOVERY_VERSION,
            accounts: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderStatus {
    pub kind: ProviderKind,
    pub configured: bool,
    pub has_key: bool,
    pub model: String,
    pub base_url: Option<String>,
    pub web_search: bool,
    pub supports_web_search: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AiSettingsView {
    pub configured: bool,
    pub active_provider: Option<ProviderKind>,
    pub providers: Vec<AiProviderStatus>,
}

pub struct SaveProviderUpdate {
    pub kind: ProviderKind,
    pub api_key: Option<String>,
    pub clear_key: bool,
    pub base_url: Option<String>,
    pub model: String,
    pub web_search: bool,
}

pub struct DiscoveryStore {
    path: PathBuf,
    recovery: Option<RecoveryNotice>,
    document: Mutex<DiscoveryFile>,
}

impl DiscoveryStore {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let loaded =
            load_versioned_with_recovery::<DiscoveryFile>(&path, DISCOVERY_VERSION, "discovery")?;
        let (mut document, recovery) = loaded.map_or_else(Default::default, |loaded| {
            (loaded.document, loaded.recovery)
        });
        check(&mut document)?;
        Ok(Self {
            path,
            recovery,
            document: Mutex::new(document),
        })
    }

    pub fn recovery_notice(&self) -> Option<RecoveryNotice> {
        self.recovery.clone()
    }

    pub fn ai_settings(&self, key: &AccountKey) -> AiSettingsView {
        self.read(key, build_settings_view)
            .unwrap_or_else(empty_settings_view)
    }

    pub fn active_provider_config(&self, key: &AccountKey) -> Option<ProviderConfig> {
        self.read(key, resolve_active_config).flatten()
    }

    pub fn saved_credentials(
        &self,
        key: &AccountKey,
        kind: ProviderKind,
    ) -> (Option<String>, Option<String>) {
        self.read(key, |account| {
            (
                provider_key(account, kind),
                provider_base_url(account, kind),
            )
        })
        .unwrap_or((None, None))
    }

    #[cfg(test)]
    pub fn saved_key(&self, key: &AccountKey, kind: ProviderKind) -> Option<String> {
        self.saved_credentials(key, kind).0
    }

    pub fn save_provider(&self, live: &Live, mut update: SaveProviderUpdate) -> io::Result<()> {
        self.change(|document| {
            let account = account_entry(document, live.account());
            account.active_provider = Some(update.kind.id().to_string());
            if update.kind == ProviderKind::Anthropic {
                if update.clear_key {
                    account.claude_key = None;
                } else if let Some(new_key) = update.api_key.take() {
                    account.claude_key = Some(new_key);
                }
            }
            let entry = provider_entry(account, update.kind);
            let custom_url_changed = update.kind == ProviderKind::Custom
                && entry.base_url.as_deref() != update.base_url.as_deref();
            if update.kind == ProviderKind::Anthropic || update.clear_key {
                entry.api_key = None;
            } else if let Some(new_key) = update.api_key.take() {
                entry.api_key = Some(new_key);
            } else if custom_url_changed {
                entry.api_key = None;
            }
            entry.base_url = if update.kind == ProviderKind::Custom {
                update.base_url
            } else {
                None
            };
            entry.model = Some(update.model);
            entry.web_search = Some(update.web_search && update.kind.supports_web_search());
        })?;
        self.forget_previous()
    }

    pub fn remove_provider(&self, live: &Live, kind: ProviderKind) -> io::Result<()> {
        self.change(|document| {
            let account = account_entry(document, live.account());
            if kind == ProviderKind::Anthropic {
                account.claude_key = None;
            }
            account
                .providers
                .retain(|provider| provider.kind != kind.id());
            if account.active_provider.as_deref() == Some(kind.id()) {
                account.active_provider =
                    next_configured_provider(account).map(|next| next.id().to_string());
            }
        })?;
        self.forget_previous()
    }

    pub fn dismissed(&self, key: &AccountKey) -> HashSet<TitleRef> {
        self.read(key, |account| account.dismissed.iter().copied().collect())
            .unwrap_or_default()
    }

    pub fn set_dismissed(&self, live: &Live, title: TitleRef, dismissed: bool) -> io::Result<()> {
        self.change(|document| {
            let titles = &mut account_entry(document, live.account()).dismissed;
            titles.retain(|known| *known != title);
            if dismissed {
                titles.push(title);
                let excess = titles.len().saturating_sub(MAX_DISMISSED);
                titles.drain(..excess);
            }
        })
    }

    pub fn remove_account(&self, key: &AccountKey) -> io::Result<()> {
        if self.read(key, |_| ()).is_some() {
            self.change(|document| document.accounts.retain(|account| account.key != *key))?;
        }
        self.forget_previous()
    }

    fn forget_previous(&self) -> io::Result<()> {
        replace_backup_with_primary(&self.path)?;
        keep_private(&self.path)
    }

    fn read<T>(&self, key: &AccountKey, read: impl FnOnce(&DiscoveryAccount) -> T) -> Option<T> {
        self.document
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .accounts
            .iter()
            .find(|account| account.key == *key)
            .map(read)
    }

    fn change(&self, change: impl FnOnce(&mut DiscoveryFile)) -> io::Result<()> {
        mutate_locked(
            &self.document,
            |document| {
                change(document);
                Ok(())
            },
            check,
            |document| {
                save_with_backup(&self.path, document)?;
                keep_private(&self.path)
            },
        )
    }
}

pub fn discovery_file_path() -> PathBuf {
    config_dir().join("discovery.json")
}

fn empty_settings_view() -> AiSettingsView {
    AiSettingsView {
        configured: false,
        active_provider: None,
        providers: ProviderKind::ALL
            .into_iter()
            .map(|kind| AiProviderStatus {
                kind,
                configured: false,
                has_key: false,
                model: kind.default_model().to_string(),
                base_url: (kind == ProviderKind::Custom)
                    .then(|| "http://localhost:11434/v1".to_string()),
                web_search: kind.supports_web_search(),
                supports_web_search: kind.supports_web_search(),
            })
            .collect(),
    }
}

fn build_settings_view(account: &DiscoveryAccount) -> AiSettingsView {
    let active = resolve_active_config(account).map(|config| config.kind);
    let providers = ProviderKind::ALL
        .into_iter()
        .map(|kind| provider_status(account, kind))
        .collect::<Vec<_>>();
    AiSettingsView {
        configured: active.is_some(),
        active_provider: active,
        providers,
    }
}

fn provider_status(account: &DiscoveryAccount, kind: ProviderKind) -> AiProviderStatus {
    let saved = account
        .providers
        .iter()
        .find(|entry| entry.kind == kind.id());
    let has_key = provider_key(account, kind).is_some();
    let model = saved
        .and_then(|entry| entry.model.clone())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| kind.default_model().to_string());
    let base_url = if kind == ProviderKind::Custom {
        saved
            .and_then(|entry| entry.base_url.clone())
            .or_else(|| Some("http://localhost:11434/v1".to_string()))
    } else {
        None
    };
    let configured = provider_is_configured(account, kind);
    let web_search = saved
        .and_then(|entry| entry.web_search)
        .unwrap_or_else(|| kind.supports_web_search())
        && kind.supports_web_search();
    AiProviderStatus {
        kind,
        configured,
        has_key,
        model,
        base_url,
        web_search,
        supports_web_search: kind.supports_web_search(),
    }
}

fn provider_key(account: &DiscoveryAccount, kind: ProviderKind) -> Option<String> {
    if kind == ProviderKind::Anthropic {
        return account.claude_key.clone().or_else(|| {
            account
                .providers
                .iter()
                .find(|entry| entry.kind == kind.id())
                .and_then(|entry| entry.api_key.clone())
        });
    }
    account
        .providers
        .iter()
        .find(|entry| entry.kind == kind.id())
        .and_then(|entry| entry.api_key.clone())
}

fn provider_base_url(account: &DiscoveryAccount, kind: ProviderKind) -> Option<String> {
    account
        .providers
        .iter()
        .find(|entry| entry.kind == kind.id())
        .and_then(|entry| entry.base_url.clone())
}

fn provider_is_configured(account: &DiscoveryAccount, kind: ProviderKind) -> bool {
    let saved = account
        .providers
        .iter()
        .find(|entry| entry.kind == kind.id());
    if kind == ProviderKind::Custom {
        return saved.is_some_and(|entry| {
            entry
                .base_url
                .as_deref()
                .is_some_and(|url| ai::validate_custom_url(url).is_ok())
                && entry.model.as_deref().is_some_and(ai::valid_model_id)
        });
    }
    provider_key(account, kind).is_some()
}

fn next_configured_provider(account: &DiscoveryAccount) -> Option<ProviderKind> {
    ProviderKind::ALL
        .into_iter()
        .find(|kind| provider_is_configured(account, *kind))
}

fn resolve_active_config(account: &DiscoveryAccount) -> Option<ProviderConfig> {
    let chosen = account
        .active_provider
        .as_deref()
        .and_then(ProviderKind::from_id)
        .filter(|kind| provider_is_configured(account, *kind))
        .or_else(|| {
            if account.active_provider.is_none() && account.claude_key.is_some() {
                Some(ProviderKind::Anthropic)
            } else {
                None
            }
        })?;
    let status = provider_status(account, chosen);
    Some(ProviderConfig {
        kind: chosen,
        api_key: provider_key(account, chosen),
        base_url: if chosen == ProviderKind::Custom {
            provider_base_url(account, chosen)
        } else {
            None
        },
        model: status.model,
        web_search: status.web_search,
    })
}

fn account_entry<'a>(
    document: &'a mut DiscoveryFile,
    key: &AccountKey,
) -> &'a mut DiscoveryAccount {
    let index = document
        .accounts
        .iter()
        .position(|account| account.key == *key)
        .unwrap_or_else(|| {
            document.accounts.push(DiscoveryAccount {
                key: key.clone(),
                claude_key: None,
                active_provider: None,
                providers: Vec::new(),
                dismissed: Vec::new(),
            });
            document.accounts.len() - 1
        });
    &mut document.accounts[index]
}

fn provider_entry(account: &mut DiscoveryAccount, kind: ProviderKind) -> &mut SavedProvider {
    let id = kind.id();
    let index = account
        .providers
        .iter()
        .position(|provider| provider.kind == id)
        .unwrap_or_else(|| {
            account.providers.push(SavedProvider {
                kind: id.to_string(),
                api_key: None,
                base_url: None,
                model: None,
                web_search: None,
            });
            account.providers.len() - 1
        });
    &mut account.providers[index]
}

fn check(document: &mut DiscoveryFile) -> io::Result<()> {
    let mut accounts = HashSet::new();
    for account in &document.accounts {
        if !accounts.insert(&account.key) {
            return Err(invalid_data("discovery settings repeat an account"));
        }
        if account
            .claude_key
            .as_deref()
            .is_some_and(|key| !ai::valid_key(key))
        {
            return Err(invalid_data("discovery settings hold an invalid key"));
        }
        for provider in &account.providers {
            if provider
                .api_key
                .as_deref()
                .is_some_and(|key| !ai::valid_key(key))
            {
                return Err(invalid_data(
                    "discovery settings hold an invalid provider key",
                ));
            }
            if provider.kind == ProviderKind::Custom.id()
                && provider
                    .base_url
                    .as_deref()
                    .is_some_and(|url| ai::validate_custom_url(url).is_err())
            {
                return Err(invalid_data(
                    "discovery settings hold an invalid provider URL",
                ));
            }
        }
        if account.dismissed.iter().any(|title| title.tmdb_id <= 0) {
            return Err(invalid_data("discovery settings hold an invalid title"));
        }
    }
    Ok(())
}

#[cfg(unix)]
fn keep_private(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    for path in [path.to_path_buf(), super::json_file::backup_path(path)] {
        if path.is_file() {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
    }
    Ok(())
}

#[cfg(not(unix))]
fn keep_private(_: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::TitleMedia;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            let directory = std::env::temp_dir().join(format!(
                "mediaflick-discovery-{}",
                crate::app::ids::random_hex(8)
            ));
            std::fs::create_dir_all(&directory).expect("scratch");
            Self(directory)
        }

        fn store(&self) -> DiscoveryStore {
            DiscoveryStore::open(self.0.join("discovery.json")).expect("opens")
        }

        fn contents(&self) -> String {
            std::fs::read_dir(&self.0)
                .expect("scratch")
                .map(|entry| std::fs::read_to_string(entry.expect("entry").path()).expect("text"))
                .collect()
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn title(tmdb_id: i64) -> TitleRef {
        TitleRef {
            media_type: TitleMedia::Movie,
            tmdb_id,
        }
    }

    #[test]
    fn legacy_claude_key_loads_as_active_anthropic_provider() {
        let scratch = Scratch::new();
        let live = Live::for_test();
        let path = scratch.0.join("discovery.json");
        let legacy = serde_json::json!({
            "version": 1,
            "accounts": [{
                "serverId": live.account().server_id(),
                "userId": live.account().user_id(),
                "claudeKey": "sk-ant-legacy"
            }]
        });
        crate::preferences::store::atomic_write(&path, legacy.to_string().as_bytes())
            .expect("write");

        let store = scratch.store();
        let config = store
            .active_provider_config(live.account())
            .expect("active");

        assert_eq!(config.kind, ProviderKind::Anthropic);
        assert_eq!(config.api_key.as_deref(), Some("sk-ant-legacy"));
        assert_eq!(config.model, "claude-opus-5-6");
        assert!(config.web_search);
    }

    #[test]
    fn providers_keep_separate_keys_and_scrub_backups_on_removal() {
        let scratch = Scratch::new();
        let live = Live::for_test();
        let store = scratch.store();
        store
            .save_provider(
                &live,
                SaveProviderUpdate {
                    kind: ProviderKind::Anthropic,
                    api_key: Some("sk-ant-first".to_string()),
                    clear_key: false,
                    base_url: None,
                    model: "claude-opus-5-6".to_string(),
                    web_search: true,
                },
            )
            .expect("save anthropic");
        store
            .save_provider(
                &live,
                SaveProviderUpdate {
                    kind: ProviderKind::OpenRouter,
                    api_key: Some("sk-or-secret".to_string()),
                    clear_key: false,
                    base_url: None,
                    model: "google/gemini-2.5-pro".to_string(),
                    web_search: true,
                },
            )
            .expect("save openrouter");

        let active = store
            .active_provider_config(live.account())
            .expect("active");
        assert_eq!(active.kind, ProviderKind::OpenRouter);
        assert_eq!(
            store
                .saved_key(live.account(), ProviderKind::Anthropic)
                .as_deref(),
            Some("sk-ant-first")
        );

        store
            .remove_provider(&live, ProviderKind::OpenRouter)
            .expect("remove openrouter");
        assert!(!scratch.contents().contains("sk-or-secret"));
        assert_eq!(
            store.active_provider_config(live.account()).map(|c| c.kind),
            Some(ProviderKind::Anthropic)
        );
    }

    #[test]
    fn dismissed_titles_and_unknown_future_providers_survive_round_trip() {
        let scratch = Scratch::new();
        let live = Live::for_test();
        let path = scratch.0.join("discovery.json");
        let future = serde_json::json!({
            "version": 1,
            "accounts": [{
                "serverId": live.account().server_id(),
                "userId": live.account().user_id(),
                "providers": [{ "kind": "future-provider", "model": "future-1" }]
            }]
        });
        crate::preferences::store::atomic_write(&path, future.to_string().as_bytes())
            .expect("write");

        let store = scratch.store();
        store.set_dismissed(&live, title(7), true).expect("dismiss");
        assert!(scratch.contents().contains("future-provider"));
        assert_eq!(store.dismissed(live.account()), HashSet::from([title(7)]));
    }

    #[test]
    fn changing_custom_url_clears_previous_endpoint_key() {
        let scratch = Scratch::new();
        let live = Live::for_test();
        let store = scratch.store();
        store
            .save_provider(
                &live,
                SaveProviderUpdate {
                    kind: ProviderKind::Custom,
                    api_key: Some("sk-endpoint-a".to_string()),
                    clear_key: false,
                    base_url: Some("http://localhost:11434/v1".to_string()),
                    model: "llama3".to_string(),
                    web_search: false,
                },
            )
            .expect("save endpoint a");
        store
            .save_provider(
                &live,
                SaveProviderUpdate {
                    kind: ProviderKind::Custom,
                    api_key: None,
                    clear_key: false,
                    base_url: Some("http://localhost:1234/v1".to_string()),
                    model: "qwen3".to_string(),
                    web_search: false,
                },
            )
            .expect("save endpoint b");

        assert!(
            store
                .saved_key(live.account(), ProviderKind::Custom)
                .is_none()
        );
        assert!(!scratch.contents().contains("sk-endpoint-a"));
    }

    #[test]
    fn a_file_from_a_newer_version_is_left_alone() {
        let scratch = Scratch::new();
        let path = scratch.0.join("discovery.json");
        let newer = br#"{"version":2,"accounts":[]}"#;
        crate::preferences::store::atomic_write(&path, newer).expect("write");

        assert!(DiscoveryStore::open(path.clone()).is_err());
        assert_eq!(std::fs::read(path).expect("read"), newer);
    }
}
