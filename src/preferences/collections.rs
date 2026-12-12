use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::collections::artwork::{LostReferences, PosterReferences};
use crate::collections::{CollectionMode, CollectionProfile, ProviderReadiness};

use super::AccountKey;
use super::json_file::{
    RecoveryNotice, Versioned, damaged_copy_exists, invalid_data, load_versioned_with_recovery,
    save_with_backup,
};
use super::store::config_dir;

const COLLECTION_CONFIG_VERSION: u32 = 1;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct FranchiseSettings {
    #[serde(default)]
    pub include_unreleased: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionAccountSettings {
    #[serde(flatten)]
    key: AccountKey,
    #[serde(default)]
    pub mode_selection: Option<CollectionMode>,
    #[serde(default)]
    pub franchises: FranchiseSettings,
    #[serde(default)]
    pub profiles: Vec<CollectionProfile>,
}

impl CollectionAccountSettings {
    fn new(key: AccountKey) -> Self {
        Self {
            key,
            mode_selection: None,
            franchises: FranchiseSettings::default(),
            profiles: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CollectionConfigurationFile {
    version: u32,
    #[serde(default)]
    accounts: Vec<CollectionAccountSettings>,
}

impl Versioned for CollectionConfigurationFile {
    fn document_version(&self) -> u32 {
        self.version
    }
}

impl Default for CollectionConfigurationFile {
    fn default() -> Self {
        Self {
            version: COLLECTION_CONFIG_VERSION,
            accounts: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
struct State {
    document: CollectionConfigurationFile,
    recovery: Option<RecoveryNotice>,
}

pub struct CollectionConfigurationService {
    path: PathBuf,
    references_lost: Option<LostReferences>,
    state: Mutex<State>,
}

impl CollectionConfigurationService {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let loaded = load_versioned_with_recovery::<CollectionConfigurationFile>(
            &path,
            COLLECTION_CONFIG_VERSION,
            "collections configuration",
        )?;
        let missing = loaded.is_none();
        let (document, recovery) = match loaded {
            None => (CollectionConfigurationFile::default(), None),
            Some(loaded) if loaded.document.version == COLLECTION_CONFIG_VERSION => {
                (loaded.document, loaded.recovery)
            }
            Some(loaded) => {
                return Err(invalid_data(format!(
                    "unsupported collections configuration version {}",
                    loaded.document.version
                )));
            }
        };
        validate_accounts(&document)?;
        let references_lost = if damaged_copy_exists(&path)? {
            Some(LostReferences::DamagedCopyKept)
        } else if missing {
            Some(LostReferences::Missing)
        } else {
            None
        };
        Ok(Self {
            path,
            references_lost,
            state: Mutex::new(State { document, recovery }),
        })
    }

    pub fn poster_references(&self) -> PosterReferences<'_> {
        match self.references_lost {
            Some(reason) => PosterReferences::Lost(reason),
            None => PosterReferences::Readable(&self.path),
        }
    }

    pub fn recovery_notice(&self) -> Option<RecoveryNotice> {
        let state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.recovery.clone()
    }

    pub fn account(&self, key: &AccountKey) -> CollectionAccountSettings {
        self.with_state(|state| {
            state
                .document
                .accounts
                .iter()
                .find(|account| account.key == *key)
                .cloned()
                .unwrap_or_else(|| CollectionAccountSettings::new(key.clone()))
        })
    }

    pub fn effective_mode(
        &self,
        key: &AccountKey,
        readiness: &ProviderReadiness,
        has_cached_results: bool,
    ) -> CollectionMode {
        let account = self.account(key);
        account.mode_selection.unwrap_or({
            if readiness.tmdb || !account.profiles.is_empty() || has_cached_results {
                CollectionMode::MediaFlick
            } else {
                CollectionMode::Jellyfin
            }
        })
    }

    pub fn set_mode(
        &self,
        key: &AccountKey,
        mode: CollectionMode,
    ) -> io::Result<CollectionAccountSettings> {
        self.mutate(|document| {
            let account = account_mut(document, key);
            account.mode_selection = Some(mode);
            Ok(account.clone())
        })
    }

    pub fn set_include_unreleased(
        &self,
        key: &AccountKey,
        include_unreleased: bool,
    ) -> io::Result<CollectionAccountSettings> {
        self.mutate(|document| {
            let account = account_mut(document, key);
            account.franchises.include_unreleased = include_unreleased;
            Ok(account.clone())
        })
    }

    pub fn save_profile(
        &self,
        key: &AccountKey,
        profile: CollectionProfile,
    ) -> io::Result<CollectionProfile> {
        profile.validate().map_err(invalid_data)?;
        self.mutate(|document| {
            let account = account_mut(document, key);
            if has_duplicate_title(&account.profiles, &profile) {
                return Err(invalid_data(
                    "collection names must be unique for this account",
                ));
            }
            if let Some(index) = account
                .profiles
                .iter()
                .position(|candidate| candidate.id == profile.id)
            {
                account.profiles[index] = profile.clone();
            } else {
                account.profiles.push(profile.clone());
            }
            Ok(profile)
        })
    }

    pub fn update_profile(
        &self,
        key: &AccountKey,
        profile: CollectionProfile,
    ) -> io::Result<Option<CollectionProfile>> {
        profile.validate().map_err(invalid_data)?;
        self.mutate_some(|document| {
            let Some(account) = document
                .accounts
                .iter_mut()
                .find(|account| account.key == *key)
            else {
                return Ok(None);
            };
            let Some(index) = account
                .profiles
                .iter()
                .position(|candidate| candidate.id == profile.id)
            else {
                return Ok(None);
            };
            if has_duplicate_title(&account.profiles, &profile) {
                return Err(invalid_data(
                    "collection names must be unique for this account",
                ));
            }
            account.profiles[index] = profile.clone();
            Ok(Some(profile))
        })
    }

    pub fn reorder_profiles(&self, key: &AccountKey, ids: &[String]) -> io::Result<()> {
        self.mutate(|document| {
            let account = account_mut(document, key);
            if ids.len() != account.profiles.len() {
                return Err(invalid_data("the collection order is incomplete"));
            }
            let mut profiles: HashMap<String, CollectionProfile> = account
                .profiles
                .drain(..)
                .map(|profile| (profile.id.clone(), profile))
                .collect();
            if profiles.len() != ids.len() {
                return Err(invalid_data("the collection order contains duplicate ids"));
            }
            let mut ordered = Vec::with_capacity(ids.len());
            for id in ids {
                let Some(profile) = profiles.remove(id) else {
                    return Err(invalid_data("the collection order contains an unknown id"));
                };
                ordered.push(profile);
            }
            account.profiles = ordered;
            Ok(())
        })
    }

    pub fn remove_profile(
        &self,
        key: &AccountKey,
        profile_id: &str,
    ) -> io::Result<Option<CollectionProfile>> {
        self.mutate(|document| {
            let account = account_mut(document, key);
            let Some(index) = account
                .profiles
                .iter()
                .position(|profile| profile.id == profile_id)
            else {
                return Ok(None);
            };
            Ok(Some(account.profiles.remove(index)))
        })
    }

    pub fn remove_account(&self, key: &AccountKey) -> io::Result<bool> {
        let removed = self.mutate(|document| {
            let previous = document.accounts.len();
            document.accounts.retain(|account| account.key != *key);
            Ok(document.accounts.len() != previous)
        })?;
        scrub_backup(&self.path)?;
        Ok(removed)
    }

    pub fn artwork_ids_for_account(&self, key: &AccountKey) -> Vec<String> {
        let mut ids = self
            .account(key)
            .profiles
            .into_iter()
            .filter_map(|profile| profile.custom_poster_id)
            .collect::<HashSet<_>>();
        let backup = super::json_file::backup_path(&self.path);
        if let Ok(bytes) = std::fs::read(backup)
            && let Ok(document) = serde_json::from_slice::<CollectionConfigurationFile>(&bytes)
            && let Some(account) = document
                .accounts
                .into_iter()
                .find(|account| account.key == *key)
        {
            ids.extend(
                account
                    .profiles
                    .into_iter()
                    .filter_map(|profile| profile.custom_poster_id),
            );
        }
        ids.into_iter().collect()
    }

    pub fn profile_errors(&self, key: &AccountKey) -> HashMap<String, String> {
        let account = self.account(key);
        let mut titles = HashSet::new();
        let mut errors = HashMap::new();
        for profile in account.profiles {
            let normalized_title = profile.title.trim().to_lowercase();
            let validation = profile.validate().err().map(str::to_string).or_else(|| {
                (!titles.insert(normalized_title))
                    .then(|| "another collection has the same name".to_string())
            });
            if let Some(error) = validation {
                errors.insert(profile.id, error);
            }
        }
        errors
    }

    fn with_state<T>(&self, read: impl FnOnce(&State) -> T) -> T {
        let state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        read(&state)
    }

    fn mutate<T>(
        &self,
        change: impl FnOnce(&mut CollectionConfigurationFile) -> io::Result<T>,
    ) -> io::Result<T> {
        let mut current = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut next = current.document.clone();
        let result = change(&mut next)?;
        validate_accounts(&next)?;
        save_with_backup(&self.path, &next)?;
        current.document = next;
        drop(current);
        Ok(result)
    }

    fn mutate_some<T>(
        &self,
        change: impl FnOnce(&mut CollectionConfigurationFile) -> io::Result<Option<T>>,
    ) -> io::Result<Option<T>> {
        let mut current = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut next = current.document.clone();
        let Some(result) = change(&mut next)? else {
            return Ok(None);
        };
        validate_accounts(&next)?;
        save_with_backup(&self.path, &next)?;
        current.document = next;
        drop(current);
        Ok(Some(result))
    }
}

fn has_duplicate_title(profiles: &[CollectionProfile], profile: &CollectionProfile) -> bool {
    profiles.iter().any(|candidate| {
        candidate.id != profile.id
            && candidate
                .title
                .trim()
                .eq_ignore_ascii_case(profile.title.trim())
    })
}

pub fn collections_file_path() -> PathBuf {
    config_dir().join("collections.json")
}

fn account_mut<'a>(
    document: &'a mut CollectionConfigurationFile,
    key: &AccountKey,
) -> &'a mut CollectionAccountSettings {
    let index = document
        .accounts
        .iter()
        .position(|account| account.key == *key)
        .unwrap_or_else(|| {
            document
                .accounts
                .push(CollectionAccountSettings::new(key.clone()));
            document.accounts.len() - 1
        });
    &mut document.accounts[index]
}

fn validate_accounts(document: &CollectionConfigurationFile) -> io::Result<()> {
    let mut accounts = HashSet::new();
    for account in &document.accounts {
        if !accounts.insert(account.key.clone()) {
            return Err(invalid_data(
                "collections configuration contains a duplicate account",
            ));
        }
        let mut profile_ids = HashSet::new();
        if account
            .profiles
            .iter()
            .any(|profile| !profile_ids.insert(profile.id.clone()))
        {
            return Err(invalid_data(
                "collections configuration contains a duplicate profile id",
            ));
        }
    }
    Ok(())
}

fn scrub_backup(path: &Path) -> io::Result<()> {
    super::json_file::replace_backup_with_primary(path)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicU64, Ordering};

    use crate::collections::{
        CollectionSource, MediaType, RefreshCadence, ResultLimit, TemplateReference,
    };

    use super::*;

    static COUNTER: AtomicU64 = AtomicU64::new(1);

    fn test_path() -> PathBuf {
        std::env::temp_dir().join(format!(
            "mediaflick-collections-{}-{}.json",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn key(server: &str, user: &str) -> AccountKey {
        AccountKey::new(server, user).expect("account key")
    }

    fn profile(id: &str, title: &str) -> CollectionProfile {
        CollectionProfile {
            id: id.repeat(16 / id.len()),
            revision: "b".repeat(16),
            template: TemplateReference {
                id: "tmdb.discover.popular-movies".to_string(),
            },
            title: title.to_string(),
            description: String::new(),
            custom_poster_id: None,
            source: CollectionSource::TmdbDiscover {
                parameters: BTreeMap::new(),
            },
            media_type: MediaType::Movie,
            limit: ResultLimit::All,
            cadence: RefreshCadence::Daily,
            available_on_home: false,
        }
    }

    #[test]
    fn accounts_and_profile_order_are_isolated_and_durable() {
        let path = test_path();
        let service = CollectionConfigurationService::open(path.clone()).expect("open");
        let alice = key("server", "alice");
        let bob = key("server", "bob");
        let first = profile("a", "First");
        let second = profile("c", "Second");
        service.save_profile(&alice, first.clone()).expect("first");
        service
            .save_profile(&alice, second.clone())
            .expect("second");
        service
            .reorder_profiles(&alice, &[second.id.clone(), first.id])
            .expect("reorder");

        assert!(service.account(&bob).profiles.is_empty());
        drop(service);
        let reopened = CollectionConfigurationService::open(path.clone()).expect("reopen");
        assert_eq!(reopened.account(&alice).profiles[0].id, second.id);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(super::super::json_file::backup_path(&path));
    }

    #[test]
    fn a_newer_file_is_rejected_without_being_modified() {
        use super::super::json_file::test_support::{NEWER_DOCUMENT, assert_left_untouched};

        let path = test_path();
        crate::preferences::store::atomic_write(&path, NEWER_DOCUMENT).expect("future file");

        let error = CollectionConfigurationService::open(path.clone())
            .err()
            .expect("newer file must fail");

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert_left_untouched(&path, NEWER_DOCUMENT);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn update_profile_updates_existing_and_rejects_duplicate_titles() {
        let path = test_path();
        let service = CollectionConfigurationService::open(path.clone()).expect("open");
        let alice = key("server", "alice");
        let first = profile("a", "First");
        let second = profile("c", "Second");
        service.save_profile(&alice, first.clone()).expect("first");
        service.save_profile(&alice, second).expect("second");

        let mut renamed = first.clone();
        renamed.title = "First Renamed".to_string();
        let updated = service
            .update_profile(&alice, renamed)
            .expect("update")
            .expect("updated profile");
        assert_eq!(updated.title, "First Renamed");
        assert_eq!(service.account(&alice).profiles.len(), 2);
        assert_eq!(service.account(&alice).profiles[0].title, "First Renamed");

        let mut duplicate = first;
        duplicate.title = "  second  ".to_string();
        let error = service
            .update_profile(&alice, duplicate)
            .expect_err("duplicate title must fail");
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(super::super::json_file::backup_path(&path));
    }

    #[test]
    fn update_profile_returns_none_without_rewriting_file_when_profile_was_deleted() {
        let path = test_path();
        let backup = super::super::json_file::backup_path(&path);
        let service = CollectionConfigurationService::open(path.clone()).expect("open");
        let alice = key("server", "alice");
        let bob = key("server", "bob");
        let first = profile("a", "First");
        let second = profile("c", "Second");
        service.save_profile(&alice, first.clone()).expect("first");
        service
            .save_profile(&alice, second.clone())
            .expect("second");
        service
            .remove_profile(&alice, &first.id)
            .expect("remove")
            .expect("removed profile");

        let before = std::fs::read(&path).expect("saved collections");
        let _ = std::fs::remove_file(&backup);

        let mut edited = first;
        edited.title = second.title;
        let result = service
            .update_profile(&alice, edited.clone())
            .expect("update deleted");
        assert!(result.is_none());
        assert_eq!(service.account(&alice).profiles.len(), 1);
        assert_eq!(service.account(&alice).profiles[0].id, second.id);
        assert_eq!(std::fs::read(&path).expect("unchanged collections"), before);
        assert!(!backup.exists());

        let missing_account = service
            .update_profile(&bob, edited)
            .expect("update missing account");
        assert!(missing_account.is_none());
        assert!(service.account(&bob).profiles.is_empty());
        assert_eq!(std::fs::read(&path).expect("still unchanged"), before);
        assert!(!backup.exists());

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&backup);
    }
}
