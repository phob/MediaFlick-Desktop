use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::discovery::TitleRef;
use crate::integrations::claude;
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
struct DiscoveryAccount {
    #[serde(flatten)]
    key: AccountKey,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    claude_key: Option<String>,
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

    pub fn claude_key(&self, key: &AccountKey) -> Option<String> {
        self.read(key, |account| account.claude_key.clone())
            .flatten()
    }

    pub fn dismissed(&self, key: &AccountKey) -> HashSet<TitleRef> {
        self.read(key, |account| account.dismissed.iter().copied().collect())
            .unwrap_or_default()
    }

    pub fn save_claude_key(&self, live: &Live, claude_key: Option<String>) -> io::Result<()> {
        self.change(|document| {
            account_entry(document, live.account()).claude_key = claude_key;
        })?;
        self.forget_previous()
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
                dismissed: Vec::new(),
            });
            document.accounts.len() - 1
        });
    &mut document.accounts[index]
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
            .is_some_and(|key| !claude::valid_key(key))
        {
            return Err(invalid_data("discovery settings hold an invalid key"));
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
    fn choices_survive_a_restart_and_belong_to_one_account() {
        let scratch = Scratch::new();
        let live = Live::for_test();
        let other = AccountKey::new("server", "someone-else").expect("key");
        let store = scratch.store();
        store
            .save_claude_key(&live, Some("sk-ant-one".to_string()))
            .expect("save");
        store.set_dismissed(&live, title(1), true).expect("dismiss");
        store.set_dismissed(&live, title(2), true).expect("dismiss");
        store.set_dismissed(&live, title(1), false).expect("undo");

        let reopened = scratch.store();

        assert_eq!(
            reopened.claude_key(live.account()).as_deref(),
            Some("sk-ant-one")
        );
        assert_eq!(
            reopened.dismissed(live.account()),
            HashSet::from([title(2)])
        );
        assert_eq!(reopened.claude_key(&other), None);
        assert!(reopened.dismissed(&other).is_empty());
    }

    #[test]
    fn a_removed_or_replaced_key_leaves_no_copy_behind() {
        let scratch = Scratch::new();
        let live = Live::for_test();
        let store = scratch.store();
        store
            .save_claude_key(&live, Some("sk-ant-first".to_string()))
            .expect("save");
        store
            .save_claude_key(&live, Some("sk-ant-second".to_string()))
            .expect("replace");
        assert!(!scratch.contents().contains("sk-ant-first"));

        store.save_claude_key(&live, None).expect("remove");
        assert!(!scratch.contents().contains("sk-ant-second"));

        store
            .save_claude_key(&live, Some("sk-ant-third".to_string()))
            .expect("save");
        store
            .remove_account(live.account())
            .expect("remove account");
        assert!(!scratch.contents().contains("sk-ant-third"));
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
