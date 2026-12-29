use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use serde::Serialize;

use super::highlights::ReleaseHighlights;
use super::updater::{self, UpdateRelease};
use crate::app::threads::spawn_named;

#[derive(Debug, Clone, Copy)]
pub enum UpdateNotice {
    Changed,
    InstallerStarted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum UpdateProgress {
    None,
    Ready,
    Downloading { downloaded: u64, total: Option<u64> },
    Installing,
    Failed { reason: UpdateFailure },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum UpdateFailure {
    Download,
    Installer,
}

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    version: String,
    installs: bool,
    releases: Vec<ReleaseHighlights>,
    progress: UpdateProgress,
}

impl UpdateStatus {
    pub fn offers(&self, version: &str) -> bool {
        !version.is_empty() && self.version == version
    }
}

struct Updates {
    release: Option<UpdateRelease>,
    installer: Option<PathBuf>,
    progress: UpdateProgress,
}

static UPDATES: Mutex<Updates> = Mutex::new(Updates {
    release: None,
    installer: None,
    progress: UpdateProgress::None,
});
static SHELL: OnceLock<Box<dyn Fn(UpdateNotice) + Send + Sync>> = OnceLock::new();

pub fn start(notify: impl Fn(UpdateNotice) + Send + Sync + 'static) {
    if SHELL.set(Box::new(notify)).is_ok() {
        spawn_named("update-check", check);
    }
}

pub fn status() -> UpdateStatus {
    let updates = updates();
    UpdateStatus {
        version: updates
            .release
            .as_ref()
            .map(|release| release.version.clone())
            .unwrap_or_default(),
        installs: updates
            .release
            .as_ref()
            .is_some_and(|release| release.asset.is_some()),
        releases: updates
            .release
            .as_ref()
            .map(|release| release.releases.clone())
            .unwrap_or_default(),
        progress: updates.progress,
    }
}

pub fn retry() -> bool {
    let release = {
        let mut updates = updates();
        if !matches!(updates.progress, UpdateProgress::Failed { .. }) {
            return false;
        }
        let Some(release) = updates.release.clone() else {
            return false;
        };
        updates.progress = UpdateProgress::Downloading {
            downloaded: 0,
            total: release.asset.as_ref().and_then(|asset| asset.size),
        };
        release
    };
    notify(UpdateNotice::Changed);
    spawn_named("update-download", move || download(&release, true));
    true
}

pub fn install() -> bool {
    let installer = {
        let mut updates = updates();
        if updates.progress != UpdateProgress::Ready {
            return false;
        }
        let Some(installer) = updates.installer.clone() else {
            return false;
        };
        updates.progress = UpdateProgress::Installing;
        installer
    };
    notify(UpdateNotice::Changed);
    tracing::info!(target: "updater", "starting the update installer");
    match updater::start_installer(&installer) {
        Ok(()) => notify(UpdateNotice::InstallerStarted),
        Err(error) => fail(UpdateFailure::Installer, &error.to_string()),
    }
    true
}

fn check() {
    match updater::check_for_update() {
        Ok(Some(release)) => {
            tracing::info!(
                target: "updater",
                version = %release.version,
                installs = release.asset.is_some(),
                highlighted_releases = release.releases.len(),
                "update available"
            );
            updates().release = Some(release.clone());
            if release.asset.is_some() {
                download(&release, false);
            } else {
                advance(UpdateProgress::Ready);
            }
        }
        Ok(None) => {
            tracing::debug!(target: "updater", "no supported update available");
            updater::remove_installers_except(None);
        }
        Err(error) => tracing::warn!(target: "updater", "failed to check for updates: {error}"),
    }
}

fn download(release: &UpdateRelease, shown: bool) {
    let Some(asset) = &release.asset else {
        return;
    };
    let result = updater::installer_ready(&release.version, asset, |downloaded, total| {
        if shown {
            advance(UpdateProgress::Downloading { downloaded, total });
        }
    });
    match result {
        Ok(installer) => {
            tracing::info!(target: "updater", "the update is ready to install");
            updates().installer = Some(installer);
            advance(UpdateProgress::Ready);
        }
        Err(error) => fail(UpdateFailure::Download, &error.to_string()),
    }
}

fn fail(reason: UpdateFailure, error: &str) {
    tracing::warn!(target: "updater", ?reason, "update failed: {error}");
    advance(UpdateProgress::Failed { reason });
}

fn advance(progress: UpdateProgress) {
    updates().progress = progress;
    notify(UpdateNotice::Changed);
}

fn notify(notice: UpdateNotice) {
    if let Some(shell) = SHELL.get() {
        shell(notice);
    }
}

fn updates() -> MutexGuard<'static, Updates> {
    UPDATES.lock().unwrap_or_else(PoisonError::into_inner)
}
