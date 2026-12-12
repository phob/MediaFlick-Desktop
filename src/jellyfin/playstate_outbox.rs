use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rusqlite::{OptionalExtension, params};
use serde_json::Value;

use super::api::ApiError;
use super::session::{PlaystatePermit, Session, SessionScope};
use crate::library::Library;
use crate::preferences::AccountKey;

use worker::{admit_session, parse_outbox_row, upsert_outbox_row};

const MAX_STOPPED_SESSIONS: usize = 256;
const IDLE_POLL_INTERVAL: Duration = Duration::from_secs(2);

static REGISTERED_OUTBOXES: Mutex<Vec<Weak<PlaystateOutbox>>> = Mutex::new(Vec::new());

#[derive(Debug, Clone)]
pub struct OutboxEntry {
    pub item_id: String,
    pub play_session_id: String,
    pub position_ticks: i64,
    pub is_paused: bool,
    pub failed: bool,
    pub play_method: String,
    pub device_id: String,
    pub payload: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutboxKind {
    Start,
    Progress,
    Stopped,
    StopEncoding,
}

impl OutboxKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Progress => "progress",
            Self::Stopped => "stopped",
            Self::StopEncoding => "stop_encoding",
        }
    }

    pub fn endpoint(self) -> &'static str {
        match self {
            Self::Start => "Sessions/Playing",
            Self::Progress => "Sessions/Playing/Progress",
            Self::Stopped => "Sessions/Playing/Stopped",
            Self::StopEncoding => "Videos/ActiveEncodings",
        }
    }

    fn from_str(raw: &str) -> Option<Self> {
        match raw {
            "start" => Some(Self::Start),
            "progress" => Some(Self::Progress),
            "stopped" => Some(Self::Stopped),
            "stop_encoding" => Some(Self::StopEncoding),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OutboxRow {
    pub(crate) id: i64,
    pub(crate) revision: i64,
    pub(crate) item_id: String,
    pub(crate) play_session_id: String,
    pub(crate) kind: OutboxKind,
    pub(crate) device_id: String,
    pub(crate) payload_json: String,
}

#[derive(Clone, Copy)]
struct OutcomeRow {
    id: i64,
    revision: i64,
    kind: OutboxKind,
}

#[derive(Default)]
struct OutboxState {
    stopped: bool,
    writer_stopping: bool,
    writer_active: bool,
    worker_active: bool,
    wake_seq: u64,
    idle_seq: u64,
    queued_seq: u64,
    persisted_seq: u64,
    in_flight_write: Option<InFlightWrite>,
    pending_writes: VecDeque<PendingWrite>,
    paused_generations: HashMap<AccountKey, u64>,
    stopped_sessions: VecDeque<(AccountKey, String, String)>,
}

struct InFlightWrite {
    account: AccountKey,
    kind: OutboxKind,
    entry: OutboxEntry,
    start_committed: Option<Arc<Mutex<bool>>>,
}

struct PrecedingStart {
    entry: OutboxEntry,
    start_committed: Option<Arc<Mutex<bool>>>,
}

struct PendingWrite {
    seq: u64,
    scope: SessionScope,
    kind: OutboxKind,
    entry: OutboxEntry,
}

pub struct PlaystateOutbox {
    library: Arc<Library>,
    session: Arc<Session>,
    state: Arc<Mutex<OutboxState>>,
    cvar: Arc<Condvar>,
    writer_cvar: Arc<Condvar>,
    writer: Mutex<Option<JoinHandle<()>>>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl fmt::Debug for PlaystateOutbox {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("PlaystateOutbox").finish()
    }
}

impl Drop for PlaystateOutbox {
    fn drop(&mut self) {
        self.signal_stop();
    }
}

impl PlaystateOutbox {
    fn lock_state(&self) -> MutexGuard<'_, OutboxState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn new(library: Arc<Library>, session: Arc<Session>) -> Arc<Self> {
        let state = Arc::new(Mutex::new(OutboxState::default()));
        let cvar = Arc::new(Condvar::new());
        let writer_cvar = Arc::new(Condvar::new());
        let outbox = Arc::new(Self {
            library,
            session,
            state: Arc::clone(&state),
            cvar: Arc::clone(&cvar),
            writer_cvar: Arc::clone(&writer_cvar),
            writer: Mutex::new(None),
            worker: Mutex::new(None),
        });
        {
            outbox.lock_state().writer_active = true;
            let weak = Arc::downgrade(&outbox);
            let w_state = Arc::clone(&state);
            let w_cvar = Arc::clone(&writer_cvar);
            let worker_cvar = Arc::clone(&cvar);
            match thread::Builder::new()
                .name("jellyfin-playstate-writer".to_string())
                .spawn(move || worker::run_writer(&w_state, &w_cvar, &worker_cvar, &weak))
            {
                Ok(handle) => {
                    *outbox.writer.lock().unwrap_or_else(PoisonError::into_inner) = Some(handle);
                }
                Err(error) => {
                    outbox.lock_state().writer_active = false;
                    tracing::warn!(
                        target: "jellyfin.playstate",
                        "failed to start playstate outbox writer thread, using synchronous fallback: {error}"
                    );
                }
            }
        }
        {
            outbox.lock_state().worker_active = true;
            let weak = Arc::downgrade(&outbox);
            match thread::Builder::new()
                .name("jellyfin-playstate-outbox".to_string())
                .spawn(move || worker::run_worker(&state, &cvar, &weak))
            {
                Ok(handle) => {
                    *outbox.worker.lock().unwrap_or_else(PoisonError::into_inner) = Some(handle);
                }
                Err(error) => {
                    outbox.lock_state().worker_active = false;
                    tracing::warn!(
                        target: "jellyfin.playstate",
                        "failed to start playstate outbox worker thread: {error}"
                    );
                }
            }
        }
        register_outbox(&outbox);
        outbox
    }

    pub fn enqueue_start_scoped(&self, scope: &SessionScope, entry: &OutboxEntry) -> bool {
        self.enqueue_scoped(scope, OutboxKind::Start, entry)
    }

    pub fn enqueue_progress_scoped(&self, scope: &SessionScope, entry: &OutboxEntry) -> bool {
        self.enqueue_scoped(scope, OutboxKind::Progress, entry)
    }

    pub fn enqueue_stopped_scoped(&self, scope: &SessionScope, entry: &OutboxEntry) -> bool {
        self.enqueue_scoped(scope, OutboxKind::Stopped, entry)
    }

    #[cfg(test)]
    pub(super) fn enqueue_start(&self, account: &AccountKey, entry: &OutboxEntry) -> bool {
        self.enqueue_for_test(account, OutboxKind::Start, entry)
    }

    #[cfg(test)]
    pub(super) fn enqueue_progress(&self, account: &AccountKey, entry: &OutboxEntry) -> bool {
        self.enqueue_for_test(account, OutboxKind::Progress, entry)
    }

    #[cfg(test)]
    pub(super) fn enqueue_stopped(&self, account: &AccountKey, entry: &OutboxEntry) -> bool {
        self.enqueue_for_test(account, OutboxKind::Stopped, entry)
    }

    #[cfg(test)]
    fn enqueue_for_test(
        &self,
        account: &AccountKey,
        kind: OutboxKind,
        entry: &OutboxEntry,
    ) -> bool {
        let permit = PlaystatePermit::for_test(account.clone());
        let admitted = admit_session(&mut self.lock_state(), permit.account(), kind, entry);
        admitted && self.finish_persist(self.persist_kind(&permit, kind, entry, None))
    }

    fn enqueue_scoped(&self, scope: &SessionScope, kind: OutboxKind, entry: &OutboxEntry) -> bool {
        enum EnqueueResult {
            Synced(bool),
            Queued,
            DrainAndRetry,
        }
        enum QueueAttempt {
            Queued,
            Rejected,
            FallbackSync,
            DrainAndRetry,
        }
        loop {
            if self.has_stranded_pending_writes() {
                self.drain_stranded_pending_writes();
            }
            let Ok(result) = self.session.commit_playstate(
                scope,
                || (),
                |permit| {
                    if kind == OutboxKind::Stopped {
                        if self.has_stranded_pending_writes() {
                            return Ok(EnqueueResult::DrainAndRetry);
                        }
                        return Ok(EnqueueResult::Synced(
                            self.persist_stopped_atomic(permit, entry),
                        ));
                    }
                    let attempt = {
                        let mut state = self.lock_state();
                        if state.writer_stopping {
                            QueueAttempt::Rejected
                        } else if !state.writer_active {
                            if !state.pending_writes.is_empty() {
                                QueueAttempt::DrainAndRetry
                            } else if admit_session(&mut state, permit.account(), kind, entry) {
                                QueueAttempt::FallbackSync
                            } else {
                                QueueAttempt::Rejected
                            }
                        } else if !admit_session(&mut state, permit.account(), kind, entry) {
                            QueueAttempt::Rejected
                        } else {
                            if kind == OutboxKind::Progress {
                                state.pending_writes.retain(|queued| {
                                    !(queued.kind == OutboxKind::Progress
                                        && queued.scope.account() == permit.account()
                                        && queued.entry.item_id == entry.item_id
                                        && queued.entry.play_session_id == entry.play_session_id)
                                });
                            }
                            state.queued_seq = state.queued_seq.saturating_add(1);
                            let seq = state.queued_seq;
                            state.pending_writes.push_back(PendingWrite {
                                seq,
                                scope: scope.clone(),
                                kind,
                                entry: entry.clone(),
                            });
                            QueueAttempt::Queued
                        }
                    };
                    match attempt {
                        QueueAttempt::Queued => {
                            self.writer_cvar.notify_all();
                            Ok(EnqueueResult::Queued)
                        }
                        QueueAttempt::Rejected => Ok(EnqueueResult::Synced(false)),
                        QueueAttempt::FallbackSync => Ok(EnqueueResult::Synced(
                            self.persist_kind(permit, kind, entry, None),
                        )),
                        QueueAttempt::DrainAndRetry => Ok(EnqueueResult::DrainAndRetry),
                    }
                },
            ) else {
                tracing::debug!(
                    target: "jellyfin.playstate",
                    server_id = scope.account().server_id(),
                    user_id = scope.account().user_id(),
                    "dropped playstate outbox write for invalidated session"
                );
                return false;
            };
            match result {
                EnqueueResult::Synced(persisted) => return self.finish_persist(persisted),
                EnqueueResult::Queued => return true,
                EnqueueResult::DrainAndRetry => {}
            }
        }
    }

    fn has_stranded_pending_writes(&self) -> bool {
        let state = self.lock_state();
        !state.writer_active && !state.pending_writes.is_empty()
    }

    fn drain_stranded_pending_writes(&self) {
        worker::drain_stranded_pending_writes(self);
    }

    fn persist_stopped_atomic(&self, permit: &PlaystatePermit, entry: &OutboxEntry) -> bool {
        let account = permit.account();
        let (was_already_stopped, queued_start, preceding_start) = {
            let mut state = self.lock_state();
            let already_stopped = worker::has_stopped_session(
                &state,
                account,
                &entry.item_id,
                &entry.play_session_id,
            );
            if !admit_session(&mut state, account, OutboxKind::Stopped, entry) {
                return false;
            }
            let mut queued_start = None;
            let mut retained = VecDeque::with_capacity(state.pending_writes.len());
            while let Some(queued) = state.pending_writes.pop_front() {
                let same_session = queued.scope.account() == account
                    && queued.entry.item_id == entry.item_id
                    && queued.entry.play_session_id == entry.play_session_id;
                if same_session && queued.kind == OutboxKind::Start {
                    queued_start = Some(queued);
                } else if !(same_session && queued.kind == OutboxKind::Progress) {
                    retained.push_back(queued);
                }
            }
            state.pending_writes = retained;
            let in_flight_start = state.in_flight_write.as_ref().and_then(|active| {
                let same_session = &active.account == account
                    && active.entry.item_id == entry.item_id
                    && active.entry.play_session_id == entry.play_session_id;
                (same_session && active.kind == OutboxKind::Start)
                    .then(|| (active.entry.clone(), active.start_committed.clone()))
            });
            drop(state);
            let preceding = match (queued_start.as_ref(), in_flight_start) {
                (Some(queued), in_flight) => Some(PrecedingStart {
                    entry: queued.entry.clone(),
                    start_committed: in_flight.and_then(|(_, lock)| lock),
                }),
                (None, Some((start_entry, lock))) => Some(PrecedingStart {
                    entry: start_entry,
                    start_committed: lock,
                }),
                (None, None) => None,
            };
            (already_stopped, queued_start, preceding)
        };
        let persisted =
            self.persist_kind(permit, OutboxKind::Stopped, entry, preceding_start.as_ref());
        let notify_writer = {
            let mut state = self.lock_state();
            if persisted {
                let drained = state.pending_writes.is_empty() && state.in_flight_write.is_none();
                if drained {
                    state.persisted_seq = state.queued_seq;
                }
                drop(state);
                drained
            } else {
                if !was_already_stopped && !entry.play_session_id.is_empty() {
                    worker::remove_stopped_session(
                        &mut state,
                        account,
                        &entry.item_id,
                        &entry.play_session_id,
                    );
                }
                let restored = queued_start.is_some();
                if let Some(queued) = queued_start {
                    state.pending_writes.push_front(queued);
                }
                drop(state);
                restored
            }
        };
        if notify_writer {
            self.writer_cvar.notify_all();
        }
        persisted
    }

    fn persist_kind(
        &self,
        permit: &PlaystatePermit,
        kind: OutboxKind,
        entry: &OutboxEntry,
        preceding_start: Option<&PrecedingStart>,
    ) -> bool {
        self.persist_kind_inner(permit, kind, entry, preceding_start, None)
    }

    fn persist_async_write(
        &self,
        permit: &PlaystatePermit,
        kind: OutboxKind,
        entry: &OutboxEntry,
        start_committed: Option<&Mutex<bool>>,
    ) -> bool {
        self.persist_kind_inner(permit, kind, entry, None, start_committed)
    }

    fn persist_kind_inner(
        &self,
        permit: &PlaystatePermit,
        kind: OutboxKind,
        entry: &OutboxEntry,
        preceding_start: Option<&PrecedingStart>,
        async_start_committed: Option<&Mutex<bool>>,
    ) -> bool {
        let account = permit.account();
        let is_stopped = matches!(kind, OutboxKind::Stopped | OutboxKind::StopEncoding);
        let now = now_unix_secs();
        let payload = entry.payload.to_string();
        let start_payload = preceding_start.map(|start| start.entry.payload.to_string());
        let committed_lock = preceding_start
            .and_then(|start| start.start_committed.as_deref())
            .or(async_start_committed);
        let mut committed_guard =
            committed_lock.map(|lock| lock.lock().unwrap_or_else(PoisonError::into_inner));
        if !is_stopped
            && committed_guard
                .as_deref()
                .is_some_and(|committed| *committed)
        {
            return false;
        }
        let start_needed = committed_guard
            .as_deref()
            .is_none_or(|committed| !*committed);
        let result = self.library.with_immediate_transaction(|tx| {
            let key = params![
                account.server_id(),
                account.user_id(),
                entry.item_id,
                entry.play_session_id
            ];
            if is_stopped {
                if start_needed
                    && let (Some(start), Some(start_json)) =
                        (preceding_start, start_payload.as_deref())
                {
                    upsert_outbox_row(
                        tx,
                        account,
                        &start.entry,
                        OutboxKind::Start,
                        start_json,
                        now,
                    )?;
                }
                tx.execute(
                    "DELETE FROM playstate_outbox
                     WHERE server_id = ?1 AND user_id = ?2 AND item_id = ?3
                       AND play_session_id = ?4 AND kind = 'progress'",
                    key,
                )?;
                upsert_outbox_row(tx, account, entry, OutboxKind::Stopped, &payload, now)?;
                if entry.play_method == "Transcode"
                    && !entry.play_session_id.trim().is_empty()
                    && !entry.device_id.trim().is_empty()
                {
                    let stop_encoding = OutboxEntry {
                        position_ticks: 0,
                        is_paused: false,
                        failed: false,
                        payload: Value::Object(serde_json::Map::new()),
                        ..entry.clone()
                    };
                    upsert_outbox_row(
                        tx,
                        account,
                        &stop_encoding,
                        OutboxKind::StopEncoding,
                        "{}",
                        now,
                    )?;
                }
                return Ok(true);
            }
            if !entry.play_session_id.is_empty() {
                let stopped_exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM playstate_outbox
                     WHERE server_id = ?1 AND user_id = ?2 AND item_id = ?3
                       AND play_session_id = ?4 AND kind = 'stopped')",
                    key,
                    |row| row.get(0),
                )?;
                if stopped_exists {
                    return Ok(false);
                }
            }
            upsert_outbox_row(tx, account, entry, kind, &payload, now)?;
            Ok(true)
        });
        let persisted = match result {
            Ok(persisted) => {
                if persisted && let Some(ref mut committed) = committed_guard {
                    **committed = true;
                }
                persisted
            }
            Err(error) => {
                tracing::warn!(target: "jellyfin.playstate", kind = kind.as_str(), "failed to persist playstate in outbox: {error}");
                false
            }
        };
        drop(committed_guard);
        persisted
    }

    fn finish_persist(&self, persisted: bool) -> bool {
        if persisted {
            self.bump_and_notify();
        }
        persisted
    }

    pub fn wake_account(&self, account: &AccountKey) {
        {
            let mut state = self.lock_state();
            state.paused_generations.remove(account);
            state.wake_seq = state.wake_seq.saturating_add(1);
        }
        let _ = self.library.with_connection(|connection| {
            connection.execute(
                "UPDATE playstate_outbox SET next_retry_at = 0
                 WHERE server_id = ?1 AND user_id = ?2",
                params![account.server_id(), account.user_id()],
            )
        });
        self.cvar.notify_all();
    }

    fn wait_state_until(
        &self,
        cvar: &Condvar,
        deadline: Instant,
        done: impl Fn(&OutboxState) -> bool,
    ) -> bool {
        let mut state = self.lock_state();
        while !done(&state) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                drop(state);
                return false;
            }
            let (next_state, wait_result) = cvar
                .wait_timeout(state, remaining)
                .unwrap_or_else(PoisonError::into_inner);
            state = next_state;
            if wait_result.timed_out() && !done(&state) {
                drop(state);
                return false;
            }
        }
        drop(state);
        true
    }

    pub fn flush_active(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let (wait_writer, target_write) = {
            let state = self.lock_state();
            (state.writer_active, state.queued_seq)
        };
        if wait_writer
            && !self.wait_state_until(&self.writer_cvar, deadline, |state| {
                !state.writer_active
                    || state.persisted_seq >= target_write
                    || (state.writer_stopping
                        && state.pending_writes.is_empty()
                        && state.in_flight_write.is_none())
            })
        {
            return self.active_pending_count().is_ok_and(|count| count == 0);
        }
        if self.has_stranded_pending_writes() {
            self.drain_stranded_pending_writes();
        }
        let target_seq = {
            let mut state = self.lock_state();
            if state.stopped || !state.worker_active {
                drop(state);
                return self.active_pending_count().is_ok_and(|count| count == 0);
            }
            state.wake_seq = state.wake_seq.saturating_add(1);
            state.wake_seq
        };
        self.cvar.notify_all();
        let _ = self.wait_state_until(&self.cvar, deadline, |state| {
            state.stopped || !state.worker_active || state.idle_seq >= target_seq
        });
        self.active_pending_count().is_ok_and(|count| count == 0)
    }

    pub fn delete_account(&self, account: &AccountKey) -> rusqlite::Result<()> {
        let mut notify_writer = false;
        {
            let mut state = self.lock_state();
            state
                .pending_writes
                .retain(|queued| queued.scope.account() != account);
            while state
                .in_flight_write
                .as_ref()
                .is_some_and(|active| &active.account == account)
            {
                state = self
                    .writer_cvar
                    .wait(state)
                    .unwrap_or_else(PoisonError::into_inner);
            }
            if state.pending_writes.is_empty() && state.in_flight_write.is_none() {
                state.persisted_seq = state.queued_seq;
                notify_writer = true;
            }
            state.paused_generations.remove(account);
            state
                .stopped_sessions
                .retain(|(stored, _, _)| stored != account);
        }
        if notify_writer {
            self.writer_cvar.notify_all();
        }
        self.library.with_connection(|connection| {
            connection.execute(
                "DELETE FROM playstate_outbox WHERE server_id = ?1 AND user_id = ?2",
                params![account.server_id(), account.user_id()],
            )?;
            Ok(())
        })
    }

    pub fn shutdown(&self) {
        self.lock_state().writer_stopping = true;
        self.writer_cvar.notify_all();
        worker::join_thread(&self.writer);
        self.signal_stop();
        worker::join_thread(&self.worker);
    }

    fn signal_stop(&self) {
        {
            let mut state = self.lock_state();
            state.writer_stopping = true;
            state.stopped = true;
        }
        self.writer_cvar.notify_all();
        self.cvar.notify_all();
    }

    fn bump_and_notify(&self) {
        {
            let mut state = self.lock_state();
            state.wake_seq = state.wake_seq.saturating_add(1);
        }
        self.cvar.notify_all();
    }

    fn active_pending_count(&self) -> rusqlite::Result<i64> {
        let Some(account) = self.session.account_key() else {
            return Ok(0);
        };
        let queued = {
            let state = self.lock_state();
            let pending = state
                .pending_writes
                .iter()
                .filter(|write| write.scope.account() == &account)
                .count();
            let active = usize::from(
                state
                    .in_flight_write
                    .as_ref()
                    .is_some_and(|active| active.account == account),
            );
            drop(state);
            i64::try_from(pending + active).unwrap_or(i64::MAX)
        };
        let stored: i64 = self.library.with_connection(|connection| {
            connection.query_row(
                "SELECT count(*) FROM playstate_outbox WHERE server_id = ?1 AND user_id = ?2",
                params![account.server_id(), account.user_id()],
                |row| row.get(0),
            )
        })?;
        Ok(stored.saturating_add(queued))
    }

    fn next_due_row(
        &self,
        account: &AccountKey,
        generation: u64,
        now: i64,
    ) -> rusqlite::Result<Option<OutboxRow>> {
        let paused = self
            .lock_state()
            .paused_generations
            .get(account)
            .is_some_and(|&paused_generation| paused_generation >= generation);
        if paused {
            return Ok(None);
        }
        self.library.with_connection(|connection| {
            let tx = connection.unchecked_transaction()?;
            let first = tx
                .query_row(
                    "SELECT id, revision, item_id, play_session_id, kind, device_id, payload_json, next_retry_at
                     FROM playstate_outbox
                     WHERE server_id = ?1 AND user_id = ?2
                     ORDER BY id ASC LIMIT 1",
                    params![account.server_id(), account.user_id()],
                    parse_outbox_row,
                )
                .optional()?;
            let next = match first {
                None => None,
                Some((row, retry_at)) if row.play_session_id.is_empty() => Some((row, retry_at)),
                Some((row, retry_at)) => tx
                    .query_row(
                        "SELECT id, revision, item_id, play_session_id, kind, device_id, payload_json, next_retry_at
                         FROM playstate_outbox
                         WHERE server_id = ?1 AND user_id = ?2 AND item_id = ?3 AND play_session_id = ?4
                         ORDER BY CASE kind WHEN 'start' THEN 0 WHEN 'progress' THEN 1 WHEN 'stopped' THEN 2 ELSE 3 END ASC, id ASC
                         LIMIT 1",
                        params![account.server_id(), account.user_id(), row.item_id, row.play_session_id],
                        parse_outbox_row,
                    )
                    .optional()?
                    .or(Some((row, retry_at))),
            };
            tx.commit()?;
            Ok(next.and_then(|(row, retry_at)| (retry_at <= now).then_some(row)))
        })
    }

    fn record_outcome(
        &self,
        account: &AccountKey,
        generation: u64,
        target: OutcomeRow,
        outcome: Result<(), ApiError>,
        now: i64,
    ) -> rusqlite::Result<()> {
        let row_kind = target.kind.as_str();
        let permanent_4xx = matches!(
            outcome,
            Err(ApiError::Status { status } | ApiError::Remote { status, .. })
                if (400..500).contains(&status) && !matches!(status, 408 | 429)
        );
        if outcome.is_ok() || permanent_4xx {
            return self.library.with_connection(|connection| {
                connection.execute(
                    "DELETE FROM playstate_outbox WHERE id = ?1 AND revision = ?2 AND kind = ?3",
                    params![target.id, target.revision, row_kind],
                )?;
                Ok(())
            });
        }
        match outcome {
            Err(ApiError::Unauthorized) => {
                self.lock_state()
                    .paused_generations
                    .entry(account.clone())
                    .and_modify(|paused| *paused = (*paused).max(generation))
                    .or_insert(generation);
                Ok(())
            }
            Err(error) => {
                let retry_after = error
                    .retry_after()
                    .map(|duration| duration.as_secs().cast_signed());
                self.library.with_connection(|connection| {
                    let attempts: Option<i64> = connection
                        .query_row(
                            "SELECT attempts FROM playstate_outbox WHERE id = ?1 AND revision = ?2 AND kind = ?3",
                            params![target.id, target.revision, row_kind],
                            |row| row.get(0),
                        )
                        .optional()?;
                    let Some(attempts) = attempts else {
                        return Ok(());
                    };
                    let exp_backoff = (2_i64 << attempts.clamp(0, 5)).min(60);
                    let delay = retry_after.map_or(exp_backoff, |secs| secs.max(exp_backoff));
                    connection.execute(
                        "UPDATE playstate_outbox
                         SET attempts = ?4, next_retry_at = ?5, updated_at = ?6
                         WHERE id = ?1 AND revision = ?2 AND kind = ?3",
                        params![target.id, target.revision, row_kind, attempts + 1, now + delay, now],
                    )?;
                    Ok(())
                })
            }
            Ok(()) => Ok(()),
        }
    }

    #[cfg(test)]
    pub(crate) fn new_manual(library: Arc<Library>, session: Arc<Session>) -> Self {
        Self {
            library,
            session,
            state: Arc::new(Mutex::new(OutboxState::default())),
            cvar: Arc::new(Condvar::new()),
            writer_cvar: Arc::new(Condvar::new()),
            writer: Mutex::new(None),
            worker: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub(crate) fn new_without_writer_thread(
        library: Arc<Library>,
        session: Arc<Session>,
    ) -> Arc<Self> {
        let state = Arc::new(Mutex::new(OutboxState::default()));
        let cvar = Arc::new(Condvar::new());
        let writer_cvar = Arc::new(Condvar::new());
        let outbox = Arc::new(Self {
            library,
            session,
            state: Arc::clone(&state),
            cvar: Arc::clone(&cvar),
            writer_cvar,
            writer: Mutex::new(None),
            worker: Mutex::new(None),
        });
        outbox.lock_state().worker_active = true;
        let weak = Arc::downgrade(&outbox);
        match thread::Builder::new()
            .name("jellyfin-playstate-outbox".to_string())
            .spawn(move || worker::run_worker(&state, &cvar, &weak))
        {
            Ok(handle) => {
                *outbox.worker.lock().unwrap_or_else(PoisonError::into_inner) = Some(handle);
            }
            Err(_) => {
                outbox.lock_state().worker_active = false;
            }
        }
        outbox
    }

    #[cfg(test)]
    pub(crate) fn is_account_paused(&self, account: &AccountKey) -> bool {
        self.lock_state().paused_generations.contains_key(account)
    }

    #[cfg(test)]
    pub(crate) fn next_due_row_for_test(
        &self,
        account: &AccountKey,
        now: i64,
    ) -> rusqlite::Result<Option<OutboxRow>> {
        self.next_due_row(account, 0, now)
    }

    #[cfg(test)]
    pub(crate) fn record_outcome_for_test(
        &self,
        account: &AccountKey,
        row_id: i64,
        row_revision: i64,
        row_kind: OutboxKind,
        outcome: Result<(), ApiError>,
        now: i64,
    ) -> rusqlite::Result<()> {
        self.record_outcome(
            account,
            0,
            OutcomeRow {
                id: row_id,
                revision: row_revision,
                kind: row_kind,
            },
            outcome,
            now,
        )
    }
}

pub(crate) fn flush_registered(timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    let live: Vec<Arc<PlaystateOutbox>> = {
        let mut guard = REGISTERED_OUTBOXES
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        guard.retain(|weak| weak.strong_count() > 0);
        guard.iter().filter_map(Weak::upgrade).collect()
    };
    let mut all_ok = true;
    for outbox in live {
        if !outbox.flush_active(deadline.saturating_duration_since(Instant::now())) {
            all_ok = false;
        }
    }
    all_ok
}

fn register_outbox(outbox: &Arc<PlaystateOutbox>) {
    let mut guard = REGISTERED_OUTBOXES
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    guard.retain(|weak| weak.strong_count() > 0);
    guard.push(Arc::downgrade(outbox));
}

fn now_unix_secs() -> i64 {
    i64::try_from(crate::app::clock::since_epoch().as_secs()).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod async_tests;
#[cfg(test)]
mod race_tests;
#[cfg(test)]
mod tests;
mod worker;
