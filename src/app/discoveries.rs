use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use ts_rs::TS;

use crate::app::ids::random_hex;
use crate::app::services::Services;
use crate::app::threads::spawn_named;
use crate::discovery::ask::{AskTitle, DiscoveryScope};
use crate::discovery::brief::DiscoveryBrief;
use crate::discovery::rank;
use crate::discovery::run::{self, RunMode, RunPhase, RunUpdate};
use crate::integrations::ai::{AiError, AiSource, ProviderConfig};
use crate::jellyfin::session::SessionScope;
use crate::preferences::{AccountKey, SavedDiscovery};

const FLUSH_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum DiscoveryRunPhase {
    Planning,
    Researching,
    Deepening,
    Verifying,
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryRunSnapshot {
    pub discovery_id: String,
    pub run_id: String,
    pub sequence: u64,
    pub phase: DiscoveryRunPhase,
    pub status_query: Option<String>,
    pub checked: usize,
    pub confirmed: usize,
    pub error: Option<String>,
    pub web_search_note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryProgressEvent {
    pub discovery_id: String,
    pub run_id: String,
    pub sequence: u64,
    pub phase: DiscoveryRunPhase,
    pub name: Option<String>,
    pub brief: Option<DiscoveryBrief>,
    pub status_query: Option<String>,
    pub checked: usize,
    pub confirmed: usize,
    pub additions: Vec<AskTitle>,
    pub dropped: Vec<(String, i64)>,
    pub sources: Vec<AiSource>,
    pub web_search_note: Option<String>,
    pub error: Option<String>,
}

struct ActiveRun {
    discovery_id: String,
    run_id: String,
    cancel: Arc<AtomicBool>,
    snapshot: Arc<Mutex<DiscoveryRunSnapshot>>,
    publish_lock: Arc<Mutex<()>>,
}

#[derive(Default)]
pub struct DiscoveryRunManager {
    runs: Mutex<HashMap<AccountKey, ActiveRun>>,
}

impl DiscoveryRunManager {
    pub fn active_for(
        &self,
        account: &AccountKey,
        discovery_id: &str,
    ) -> Option<DiscoveryRunSnapshot> {
        let snapshot = self
            .runs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(account)
            .filter(|run| run.discovery_id == discovery_id)
            .map(|run| run.snapshot.clone())?;
        let guard = snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Some(guard.clone())
    }

    pub fn any_active_for(&self, account: &AccountKey) -> Option<DiscoveryRunSnapshot> {
        let runs = self
            .runs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        runs.get(account).map(|run| {
            run.snapshot
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone()
        })
    }

    pub fn stop(&self, account: &AccountKey, discovery_id: &str) -> bool {
        let cancel = {
            let runs = self
                .runs
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            runs.get(account)
                .filter(|run| run.discovery_id == discovery_id)
                .map(|run| run.cancel.clone())
        };
        if let Some(cancel) = cancel {
            cancel.store(true, Ordering::Relaxed);
            return true;
        }
        false
    }

    pub fn detach(&self, account: &AccountKey, discovery_id: &str) -> bool {
        let removed = {
            let mut runs = self
                .runs
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if runs
                .get(account)
                .is_some_and(|run| run.discovery_id == discovery_id)
            {
                runs.remove(account)
            } else {
                None
            }
        };
        if let Some(run) = removed {
            run.cancel.store(true, Ordering::Relaxed);
            let publish_guard = run
                .publish_lock
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            drop(publish_guard);
            return true;
        }
        false
    }

    pub fn cancel_account(&self, account: &AccountKey) {
        let runs = self
            .runs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(run) = runs.get(account) {
            run.cancel.store(true, Ordering::Relaxed);
        }
    }

    pub fn cancel_all(&self) {
        let runs = self
            .runs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for run in runs.values() {
            run.cancel.store(true, Ordering::Relaxed);
        }
    }

    pub fn start(
        self: &Arc<Self>,
        services: Arc<Services>,
        scope: SessionScope,
        config: ProviderConfig,
        initial: SavedDiscovery,
        mode: RunMode,
    ) -> DiscoveryRunSnapshot {
        let account = scope.account().clone();
        let discovery_id = initial.id.clone();
        let run_id = random_hex(8);
        let cancel = Arc::new(AtomicBool::new(false));
        let initial_snapshot = DiscoveryRunSnapshot {
            discovery_id: discovery_id.clone(),
            run_id: run_id.clone(),
            sequence: 0,
            phase: DiscoveryRunPhase::Planning,
            status_query: None,
            checked: 0,
            confirmed: initial.titles.len(),
            error: None,
            web_search_note: initial.web_search_note.clone(),
        };
        let snapshot = Arc::new(Mutex::new(initial_snapshot.clone()));
        let publish_lock = Arc::new(Mutex::new(()));
        {
            let mut runs = self
                .runs
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(previous) = runs.insert(
                account,
                ActiveRun {
                    discovery_id,
                    run_id: run_id.clone(),
                    cancel: cancel.clone(),
                    snapshot: snapshot.clone(),
                    publish_lock: publish_lock.clone(),
                },
            ) {
                previous.cancel.store(true, Ordering::Relaxed);
            }
        }

        let manager = self.clone();
        spawn_named("discovery-run", move || {
            execute_background(
                &manager,
                &services,
                &scope,
                &config,
                initial,
                mode,
                &run_id,
                &cancel,
                &snapshot,
                &publish_lock,
            );
        });
        initial_snapshot
    }

    fn is_current_run(&self, account: &AccountKey, run_id: &str) -> bool {
        self.runs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(account)
            .is_some_and(|run| run.run_id == run_id)
    }

    fn finish_slot(&self, account: &AccountKey, run_id: &str) {
        let mut runs = self
            .runs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if runs.get(account).is_some_and(|run| run.run_id == run_id) {
            runs.remove(account);
        }
    }
}

struct BatchState {
    discovery: SavedDiscovery,
    sequence: u64,
    phase: DiscoveryRunPhase,
    status_query: Option<String>,
    checked: usize,
    pending_additions: Vec<AskTitle>,
    pending_dropped: Vec<(String, i64)>,
    pending_sources: Vec<AiSource>,
    brief_dirty: bool,
    dirty: bool,
    last_flush: Instant,
}

#[allow(
    clippy::too_many_arguments,
    reason = "background discovery task owns full run lifecycle"
)]
fn execute_background(
    manager: &DiscoveryRunManager,
    services: &Services,
    scope: &SessionScope,
    config: &ProviderConfig,
    initial: SavedDiscovery,
    mode: RunMode,
    run_id: &str,
    cancel: &AtomicBool,
    snapshot: &Mutex<DiscoveryRunSnapshot>,
    publish_lock: &Arc<Mutex<()>>,
) {
    let account = scope.account().clone();
    let dismissed = services.discovery.dismissed(&account);
    let batch = Arc::new(Mutex::new(BatchState {
        discovery: initial,
        sequence: 0,
        phase: DiscoveryRunPhase::Planning,
        status_query: None,
        checked: 0,
        pending_additions: Vec::new(),
        pending_dropped: Vec::new(),
        pending_sources: Vec::new(),
        brief_dirty: false,
        dirty: false,
        last_flush: Instant::now(),
    }));

    let emit = |update: RunUpdate| {
        if !services.session.scope_is_current(scope) || !manager.is_current_run(&account, run_id) {
            cancel.store(true, Ordering::Relaxed);
            return;
        }
        let should_flush = {
            let mut guard = batch
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let immediate = apply_update(&mut guard, update);
            guard.dirty = true;
            immediate || guard.last_flush.elapsed() >= FLUSH_INTERVAL
        };
        if should_flush {
            flush_progress(
                manager,
                services,
                scope,
                &account,
                run_id,
                cancel,
                &batch,
                snapshot,
                publish_lock,
            );
        }
    };

    let outcome = run::execute(
        config,
        &services.companion,
        &services.library,
        scope,
        &dismissed,
        mode,
        cancel,
        emit,
    );

    let publish_guard = publish_lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let (final_event, final_discovery) = finalize_run(
        &batch,
        snapshot,
        run_id,
        outcome,
        cancel.load(Ordering::Relaxed),
    );

    if services.session.scope_is_current(scope)
        && manager.is_current_run(&account, run_id)
        && persist_snapshot(services, scope, &final_discovery)
    {
        services.shell.discovery_progress(final_event);
    }
    drop(publish_guard);
    manager.finish_slot(&account, run_id);
}

fn finalize_run(
    batch: &Mutex<BatchState>,
    snapshot: &Mutex<DiscoveryRunSnapshot>,
    run_id: &str,
    outcome: Result<run::RunOutcome, AiError>,
    cancelled: bool,
) -> (DiscoveryProgressEvent, SavedDiscovery) {
    let mut guard = batch
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    rank::sort_by_rating(&mut guard.discovery.titles);
    guard.discovery.updated_at = crate::app::clock::since_epoch().as_secs();
    let error = match outcome {
        Ok(done) => {
            if let Some(brief) = done.brief {
                guard.discovery.name.clone_from(&brief.name);
                guard.discovery.brief = Some(brief);
                guard.brief_dirty = true;
            }
            if let Some(note) = done.web_search_note {
                guard.discovery.web_search_note = Some(note);
            }
            guard.phase = if cancelled {
                DiscoveryRunPhase::Cancelled
            } else {
                DiscoveryRunPhase::Completed
            };
            None
        }
        Err(AiError::Cancelled) => {
            guard.phase = DiscoveryRunPhase::Cancelled;
            None
        }
        Err(err) => {
            if !guard.discovery.titles.is_empty() && cancelled {
                guard.phase = DiscoveryRunPhase::Cancelled;
                None
            } else {
                guard.phase = DiscoveryRunPhase::Failed;
                Some(err.to_string())
            }
        }
    };
    guard.status_query = None;
    guard.dirty = false;
    let event = drain_event(&mut guard, run_id, error);
    let discovery = guard.discovery.clone();
    drop(guard);
    update_snapshot(snapshot, &event);
    (event, discovery)
}

#[allow(
    clippy::too_many_arguments,
    reason = "serializes ordered snapshot persistence and shell progress emission"
)]
fn flush_progress(
    manager: &DiscoveryRunManager,
    services: &Services,
    scope: &SessionScope,
    account: &AccountKey,
    run_id: &str,
    cancel: &AtomicBool,
    batch: &Mutex<BatchState>,
    snapshot: &Mutex<DiscoveryRunSnapshot>,
    publish_lock: &Mutex<()>,
) {
    let publish_guard = publish_lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !services.session.scope_is_current(scope) || !manager.is_current_run(account, run_id) {
        cancel.store(true, Ordering::Relaxed);
        drop(publish_guard);
        return;
    }
    let next = {
        let mut guard = batch
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !guard.dirty {
            None
        } else {
            guard.dirty = false;
            let event = drain_event(&mut guard, run_id, None);
            let persisted = guard.discovery.clone();
            drop(guard);
            update_snapshot(snapshot, &event);
            Some((event, persisted))
        }
    };
    if let Some((event, persisted)) = next {
        if persist_snapshot(services, scope, &persisted) {
            services.shell.discovery_progress(event);
        } else {
            cancel.store(true, Ordering::Relaxed);
        }
    }
    drop(publish_guard);
}

fn apply_update(state: &mut BatchState, update: RunUpdate) -> bool {
    match update {
        RunUpdate::Phase(phase) => {
            state.phase = match phase {
                RunPhase::Planning => DiscoveryRunPhase::Planning,
                RunPhase::Researching => DiscoveryRunPhase::Researching,
                RunPhase::Deepening => DiscoveryRunPhase::Deepening,
                RunPhase::Verifying => DiscoveryRunPhase::Verifying,
            };
            true
        }
        RunUpdate::Brief(brief) => {
            state.discovery.name.clone_from(&brief.name);
            state.discovery.brief = Some(brief);
            state.brief_dirty = true;
            true
        }
        RunUpdate::Searching(query) => {
            state.status_query = Some(query);
            true
        }
        RunUpdate::Checked(checked) => {
            state.checked = checked;
            false
        }
        RunUpdate::Found(title) => {
            state.discovery.titles.push(title.clone());
            state.pending_additions.push(title);
            state.pending_additions.len() == 1
        }
        RunUpdate::Dropped(title_ref) => {
            state
                .discovery
                .titles
                .retain(|item| item.title.key() != title_ref);
            state
                .pending_dropped
                .push((title_ref.media_type.id().to_string(), title_ref.tmdb_id));
            true
        }
        RunUpdate::Source(source) => {
            if !state.discovery.sources.iter().any(|s| s.url == source.url) {
                state.discovery.sources.push(source.clone());
                state.pending_sources.push(source);
            }
            false
        }
        RunUpdate::Note(note) => {
            state.discovery.web_search_note = Some(note);
            true
        }
    }
}

fn drain_event(
    state: &mut BatchState,
    run_id: &str,
    error: Option<String>,
) -> DiscoveryProgressEvent {
    state.sequence += 1;
    state.last_flush = Instant::now();
    let (name, brief) = if state.brief_dirty {
        state.brief_dirty = false;
        (
            Some(state.discovery.name.clone()),
            state.discovery.brief.clone(),
        )
    } else {
        (None, None)
    };
    DiscoveryProgressEvent {
        discovery_id: state.discovery.id.clone(),
        run_id: run_id.to_string(),
        sequence: state.sequence,
        phase: state.phase,
        name,
        brief,
        status_query: state.status_query.clone(),
        checked: state.checked,
        confirmed: state.discovery.titles.len(),
        additions: std::mem::take(&mut state.pending_additions),
        dropped: std::mem::take(&mut state.pending_dropped),
        sources: std::mem::take(&mut state.pending_sources),
        web_search_note: state.discovery.web_search_note.clone(),
        error,
    }
}

fn update_snapshot(slot: &Mutex<DiscoveryRunSnapshot>, event: &DiscoveryProgressEvent) {
    let mut guard = slot
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    guard.sequence = event.sequence;
    guard.phase = event.phase;
    guard.status_query.clone_from(&event.status_query);
    guard.checked = event.checked;
    guard.confirmed = event.confirmed;
    guard.error.clone_from(&event.error);
    guard.web_search_note.clone_from(&event.web_search_note);
}

fn persist_snapshot(services: &Services, scope: &SessionScope, discovery: &SavedDiscovery) -> bool {
    services
        .session
        .commit_if_current(
            scope,
            || false,
            |live| {
                services
                    .discoveries
                    .update_run_snapshot(live, discovery)
                    .map_err(|_| false)
            },
        )
        .unwrap_or(false)
}

pub fn make_initial_discovery(
    prompt: String,
    scope: DiscoveryScope,
    used_web_search: bool,
    used_taste: bool,
    seed_title: Option<String>,
) -> SavedDiscovery {
    let now = crate::app::clock::since_epoch().as_secs();
    let name: String = prompt.chars().take(60).collect();
    SavedDiscovery {
        id: random_hex(8),
        name,
        prompts: vec![prompt],
        scope,
        used_web_search,
        used_taste,
        web_search_note: None,
        seed_title,
        brief: None,
        titles: Vec::new(),
        previous_revision: None,
        sources: Vec::new(),
        saved: false,
        run_revision: 0,
        created_at: now,
        updated_at: now,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jellyfin::session::Live;

    #[test]
    fn detach_revokes_run_ownership_and_cancels_immediately() {
        let manager = DiscoveryRunManager::default();
        let live = Live::for_test();
        let account = live.account().clone();
        let cancel = Arc::new(AtomicBool::new(false));
        let publish_lock = Arc::new(Mutex::new(()));
        let snapshot = Arc::new(Mutex::new(DiscoveryRunSnapshot {
            discovery_id: "disc-1".to_string(),
            run_id: "run-1".to_string(),
            sequence: 0,
            phase: DiscoveryRunPhase::Planning,
            status_query: None,
            checked: 0,
            confirmed: 0,
            error: None,
            web_search_note: None,
        }));
        manager.runs.lock().expect("runs").insert(
            account.clone(),
            ActiveRun {
                discovery_id: "disc-1".to_string(),
                run_id: "run-1".to_string(),
                cancel: cancel.clone(),
                snapshot,
                publish_lock,
            },
        );

        assert!(manager.is_current_run(&account, "run-1"));
        assert!(manager.detach(&account, "disc-1"));
        assert!(cancel.load(Ordering::Relaxed));
        assert!(!manager.is_current_run(&account, "run-1"));
        assert!(manager.active_for(&account, "disc-1").is_none());
    }
}
