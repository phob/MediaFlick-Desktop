use std::collections::HashSet;
use std::io;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::discovery::TitleRef;
use crate::discovery::ask::{AskTitle, DiscoveryScope};
use crate::discovery::brief::DiscoveryBrief;
use crate::integrations::ai::AiSource;
use crate::jellyfin::session::Live;

use super::AccountKey;
use super::json_file::{
    RecoveryNotice, Versioned, invalid_data, load_versioned_with_recovery, mutate_locked,
    save_with_backup,
};
use super::store::config_dir;

const DISCOVERIES_VERSION: u32 = 1;
const MAX_RECENT_UNSAVED: usize = 30;
const MAX_SAVED: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SavedDiscovery {
    pub id: String,
    pub name: String,
    pub prompts: Vec<String>,
    #[serde(default)]
    pub scope: DiscoveryScope,
    #[serde(default)]
    pub used_web_search: bool,
    #[serde(default)]
    pub used_taste: bool,
    #[serde(default)]
    pub web_search_note: Option<String>,
    #[serde(default)]
    pub seed_title: Option<String>,
    #[serde(default)]
    pub brief: Option<DiscoveryBrief>,
    #[serde(default)]
    pub titles: Vec<AskTitle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(skip)]
    pub previous_titles: Option<Vec<AskTitle>>,
    #[serde(default)]
    pub sources: Vec<AiSource>,
    #[serde(default)]
    pub saved: bool,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverySummary {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub scope: DiscoveryScope,
    pub title_count: usize,
    pub saved: bool,
    pub artwork_paths: Vec<String>,
    pub updated_at: u64,
}

impl SavedDiscovery {
    pub fn summary(&self) -> DiscoverySummary {
        let artwork_paths = self
            .titles
            .iter()
            .filter_map(|item| {
                item.title
                    .backdrop_path
                    .as_ref()
                    .or(item.title.poster_path.as_ref())
                    .cloned()
            })
            .take(4)
            .collect();
        DiscoverySummary {
            id: self.id.clone(),
            name: self.name.clone(),
            prompt: self.prompts.first().cloned().unwrap_or_default(),
            scope: self.scope,
            title_count: self.titles.len(),
            saved: self.saved,
            artwork_paths,
            updated_at: self.updated_at,
        }
    }

    pub fn can_undo(&self) -> bool {
        self.previous_titles.is_some()
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountDiscoveries {
    #[serde(flatten)]
    key: AccountKey,
    #[serde(default)]
    items: Vec<SavedDiscovery>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveriesFile {
    version: u32,
    #[serde(default)]
    accounts: Vec<AccountDiscoveries>,
}

impl Versioned for DiscoveriesFile {
    fn document_version(&self) -> u32 {
        self.version
    }
}

impl Default for DiscoveriesFile {
    fn default() -> Self {
        Self {
            version: DISCOVERIES_VERSION,
            accounts: Vec::new(),
        }
    }
}

pub struct DiscoveriesStore {
    path: PathBuf,
    recovery: Option<RecoveryNotice>,
    document: Mutex<DiscoveriesFile>,
}

impl DiscoveriesStore {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let loaded = load_versioned_with_recovery::<DiscoveriesFile>(
            &path,
            DISCOVERIES_VERSION,
            "discoveries",
        )?;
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

    pub fn list(&self, key: &AccountKey) -> Vec<DiscoverySummary> {
        self.read(key, |account| {
            let mut items = account.items.clone();
            items.sort_by_key(|item| std::cmp::Reverse(item.updated_at));
            items.iter().map(SavedDiscovery::summary).collect()
        })
        .unwrap_or_default()
    }

    pub fn get(&self, key: &AccountKey, id: &str) -> Option<SavedDiscovery> {
        self.read(key, |account| {
            account.items.iter().find(|item| item.id == id).cloned()
        })
        .flatten()
    }

    pub fn upsert(&self, live: &Live, item: SavedDiscovery) -> io::Result<()> {
        self.change(|document| {
            let items = &mut account_entry(document, live.account()).items;
            items.retain(|existing| existing.id != item.id);
            items.insert(0, item);
            prune_items(items);
        })
    }

    pub fn update_meta(
        &self,
        live: &Live,
        id: &str,
        saved: Option<bool>,
        name: Option<String>,
    ) -> io::Result<Option<SavedDiscovery>> {
        let mut updated = None;
        self.change(|document| {
            let items = &mut account_entry(document, live.account()).items;
            if let Some(existing) = items.iter_mut().find(|item| item.id == id) {
                if let Some(saved) = saved {
                    existing.saved = saved;
                }
                if let Some(name) = name {
                    let trimmed: String = name.trim().chars().take(80).collect();
                    if !trimmed.is_empty() {
                        existing.name = trimmed;
                    }
                }
                updated = Some(existing.clone());
            }
            prune_items(items);
        })?;
        Ok(updated)
    }

    pub fn undo_refinement(&self, live: &Live, id: &str) -> io::Result<Option<SavedDiscovery>> {
        let mut restored = None;
        self.change(|document| {
            let items = &mut account_entry(document, live.account()).items;
            if let Some(existing) = items.iter_mut().find(|item| item.id == id)
                && let Some(previous) = existing.previous_titles.take()
            {
                existing.titles = previous;
                if existing.prompts.len() > 1 {
                    existing.prompts.pop();
                }
                existing.updated_at = crate::app::clock::since_epoch().as_secs();
                restored = Some(existing.clone());
            }
        })?;
        Ok(restored)
    }

    pub fn remove_dismissed_title(&self, live: &Live, title: TitleRef) -> io::Result<()> {
        self.change(|document| {
            let items = &mut account_entry(document, live.account()).items;
            for item in items.iter_mut() {
                item.titles.retain(|entry| entry.title.key() != title);
            }
        })
    }

    pub fn delete(&self, live: &Live, id: &str) -> io::Result<bool> {
        let mut removed = false;
        self.change(|document| {
            let items = &mut account_entry(document, live.account()).items;
            let before = items.len();
            items.retain(|item| item.id != id);
            removed = items.len() != before;
        })?;
        Ok(removed)
    }

    pub fn remove_account(&self, key: &AccountKey) -> io::Result<()> {
        if self.read(key, |_| ()).is_some() {
            self.change(|document| document.accounts.retain(|account| account.key != *key))?;
        }
        Ok(())
    }

    fn read<T>(&self, key: &AccountKey, read: impl FnOnce(&AccountDiscoveries) -> T) -> Option<T> {
        self.document
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .accounts
            .iter()
            .find(|account| account.key == *key)
            .map(read)
    }

    fn change(&self, change: impl FnOnce(&mut DiscoveriesFile)) -> io::Result<()> {
        mutate_locked(
            &self.document,
            |document| {
                change(document);
                Ok(())
            },
            check,
            |document| save_with_backup(&self.path, document),
        )
    }
}

pub fn discoveries_file_path() -> PathBuf {
    config_dir().join("discoveries.json")
}

fn account_entry<'a>(
    document: &'a mut DiscoveriesFile,
    key: &AccountKey,
) -> &'a mut AccountDiscoveries {
    let index = document
        .accounts
        .iter()
        .position(|account| account.key == *key)
        .unwrap_or_else(|| {
            document.accounts.push(AccountDiscoveries {
                key: key.clone(),
                items: Vec::new(),
            });
            document.accounts.len() - 1
        });
    &mut document.accounts[index]
}

fn prune_items(items: &mut Vec<SavedDiscovery>) {
    items.sort_by_key(|item| std::cmp::Reverse(item.updated_at));
    let mut unsaved_seen = 0usize;
    let mut saved_seen = 0usize;
    items.retain(|item| {
        if item.saved {
            saved_seen += 1;
            saved_seen <= MAX_SAVED
        } else {
            unsaved_seen += 1;
            unsaved_seen <= MAX_RECENT_UNSAVED
        }
    });
}

fn check(document: &mut DiscoveriesFile) -> io::Result<()> {
    let mut accounts = HashSet::new();
    for account in &document.accounts {
        if !accounts.insert(&account.key) {
            return Err(invalid_data("discoveries repeat an account"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::test_support::movie;

    fn sample(id: &str, saved: bool, updated_at: u64) -> SavedDiscovery {
        SavedDiscovery {
            id: id.to_string(),
            name: format!("List {id}"),
            prompts: vec!["cozy 80s sci-fi".to_string()],
            scope: DiscoveryScope::All,
            used_web_search: true,
            used_taste: false,
            web_search_note: None,
            seed_title: None,
            brief: None,
            titles: vec![AskTitle {
                title: movie(2756, "The Abyss", 1989),
                reason: "Warm deep-sea wonder.".to_string(),
                fit: 5,
            }],
            previous_titles: None,
            sources: Vec::new(),
            saved,
            created_at: updated_at,
            updated_at,
        }
    }

    #[test]
    fn saved_discoveries_survive_pruning_and_refinement_undo() {
        let dir = std::env::temp_dir().join(format!(
            "mediaflick-discoveries-{}",
            crate::app::ids::random_hex(8)
        ));
        std::fs::create_dir_all(&dir).expect("dir");
        let store = DiscoveriesStore::open(dir.join("discoveries.json")).expect("open");
        let live = Live::for_test();

        store
            .upsert(&live, sample("pinned", true, 1))
            .expect("save");
        for i in 0..35 {
            store
                .upsert(&live, sample(&format!("r{i}"), false, 10 + i))
                .expect("recent");
        }

        let listed = store.list(live.account());
        assert!(listed.iter().any(|item| item.id == "pinned"));
        assert_eq!(
            listed.iter().filter(|item| !item.saved).count(),
            MAX_RECENT_UNSAVED
        );

        let mut refined = sample("pinned", true, 100);
        refined.prompts.push("less drama".to_string());
        refined.previous_titles = Some(refined.titles.clone());
        refined.titles.clear();
        store.upsert(&live, refined).expect("refined");

        let undone = store
            .undo_refinement(&live, "pinned")
            .expect("undo")
            .expect("present");
        assert_eq!(undone.titles.len(), 1);
        assert_eq!(undone.prompts.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
