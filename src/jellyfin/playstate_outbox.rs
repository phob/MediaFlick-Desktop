use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::api::ApiError;
use super::session::{PlaystatePermit, Session, SessionScope};
use crate::library::Library;
use crate::preferences::AccountKey;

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
    wake_seq: u64,
    idle_seq: u64,
    queued_seq: u64,
    persisted_seq: u64,
    in_flight_account: Option<AccountKey>,
    pending_writes: VecDeque<PendingWrite>,
    paused_generations: HashMap<AccountKey, u64>,
    stopped_sessions: VecDeque<(AccountKey, String, String)>,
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
    has_worker: bool,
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
            has_worker: true,
            writer: Mutex::new(None),
            worker: Mutex::new(None),
        });
        {
            let weak = Arc::downgrade(&outbox);
            let w_state = Arc::clone(&state);
            let w_cvar = Arc::clone(&writer_cvar);
            let worker_cvar = Arc::clone(&cvar);
            if let Ok(handle) = thread::Builder::new()
                .name("jellyfin-playstate-writer".to_string())
                .spawn(move || worker::run_writer(&w_state, &w_cvar, &worker_cvar, &weak))
            {
                *outbox.writer.lock().unwrap_or_else(PoisonError::into_inner) = Some(handle);
            }
        }
        {
            let weak = Arc::downgrade(&outbox);
            if let Ok(handle) = thread::Builder::new()
                .name("jellyfin-playstate-outbox".to_string())
                .spawn(move || worker::run_worker(&state, &cvar, &weak))
            {
                *outbox.worker.lock().unwrap_or_else(PoisonError::into_inner) = Some(handle);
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
        admitted && self.finish_persist(self.persist_kind(&permit, kind, entry))
    }

    fn enqueue_scoped(&self, scope: &SessionScope, kind: OutboxKind, entry: &OutboxEntry) -> bool {
        enum EnqueueResult {
            Synced(bool),
            Queued(Option<u64>),
        }
        let Ok(result) = self.session.commit_playstate(
            scope,
            || (),
            |permit| {
                if !self.has_worker {
                    let admitted =
                        admit_session(&mut self.lock_state(), permit.account(), kind, entry);
                    return Ok(EnqueueResult::Synced(
                        admitted && self.persist_kind(permit, kind, entry),
                    ));
                }
                Ok(EnqueueResult::Queued(
                    self.queue_write(scope, permit, kind, entry),
                ))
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
            EnqueueResult::Synced(persisted) => self.finish_persist(persisted),
            EnqueueResult::Queued(None) => false,
            EnqueueResult::Queued(Some(target_seq)) => {
                if kind == OutboxKind::Stopped {
                    let mut state = self.lock_state();
                    while state.persisted_seq < target_seq
                        && !(state.writer_stopping
                            && state.pending_writes.is_empty()
                            && state.in_flight_account.is_none())
                    {
                        state = self
                            .writer_cvar
                            .wait(state)
                            .unwrap_or_else(PoisonError::into_inner);
                    }
                    drop(state);
                }
                true
            }
        }
    }

    fn queue_write(
        &self,
        scope: &SessionScope,
        permit: &PlaystatePermit,
        kind: OutboxKind,
        entry: &OutboxEntry,
    ) -> Option<u64> {
        let account = permit.account();
        let seq = {
            let mut state = self.lock_state();
            if state.writer_stopping || !admit_session(&mut state, account, kind, entry) {
                return None;
            }
            if matches!(kind, OutboxKind::Progress | OutboxKind::Stopped) {
                state.pending_writes.retain(|queued| {
                    !(queued.kind == OutboxKind::Progress
                        && queued.scope.account() == account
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
            seq
        };
        self.writer_cvar.notify_all();
        Some(seq)
    }

    fn persist_kind(
        &self,
        permit: &PlaystatePermit,
        kind: OutboxKind,
        entry: &OutboxEntry,
    ) -> bool {
        let account = permit.account();
        let is_stopped = matches!(kind, OutboxKind::Stopped | OutboxKind::StopEncoding);
        let now = now_unix_secs();
        let payload = entry.payload.to_string();
        let result = self.library.with_immediate_transaction(|tx| {
            let key = params![
                account.server_id(),
                account.user_id(),
                entry.item_id,
                entry.play_session_id
            ];
            if is_stopped {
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
        match result {
            Ok(persisted) => persisted,
            Err(error) => {
                tracing::warn!(target: "jellyfin.playstate", kind = kind.as_str(), "failed to persist playstate in outbox: {error}");
                false
            }
        }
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
        if !self.has_worker {
            return self.active_pending_count().is_ok_and(|count| count == 0);
        }
        let deadline = Instant::now() + timeout;
        let target_write = self.lock_state().queued_seq;
        if !self.wait_state_until(&self.writer_cvar, deadline, |state| {
            state.persisted_seq >= target_write
                || (state.writer_stopping
                    && state.pending_writes.is_empty()
                    && state.in_flight_account.is_none())
        }) {
            return self.active_pending_count().is_ok_and(|count| count == 0);
        }
        let target_seq = {
            let mut state = self.lock_state();
            if state.stopped {
                drop(state);
                return self.active_pending_count().is_ok_and(|count| count == 0);
            }
            state.wake_seq = state.wake_seq.saturating_add(1);
            state.wake_seq
        };
        self.cvar.notify_all();
        let _ = self.wait_state_until(&self.cvar, deadline, |state| {
            state.stopped || state.idle_seq >= target_seq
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
            while state.in_flight_account.as_ref() == Some(account) {
                state = self
                    .writer_cvar
                    .wait(state)
                    .unwrap_or_else(PoisonError::into_inner);
            }
            if state.pending_writes.is_empty() && state.in_flight_account.is_none() {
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
            let active = usize::from(state.in_flight_account.as_ref() == Some(&account));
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
            has_worker: false,
            writer: Mutex::new(None),
            worker: Mutex::new(None),
        }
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

fn upsert_outbox_row(
    connection: &Connection,
    account: &AccountKey,
    entry: &OutboxEntry,
    kind: OutboxKind,
    payload: &str,
    now: i64,
) -> rusqlite::Result<()> {
    if entry.play_session_id.is_empty() {
        connection.execute(
            "DELETE FROM playstate_outbox
             WHERE server_id = ?1 AND user_id = ?2 AND item_id = ?3
               AND play_session_id = '' AND kind = ?4",
            params![
                account.server_id(),
                account.user_id(),
                entry.item_id,
                kind.as_str()
            ],
        )?;
    }
    connection.execute(
        "INSERT INTO playstate_outbox (
             server_id, user_id, item_id, play_session_id, kind,
             position_ticks, is_paused, failed, play_method, device_id,
             payload_json, attempts, next_retry_at, revision, created_at, updated_at
         )
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, 0, 0, ?12, ?12)
         ON CONFLICT (server_id, user_id, item_id, play_session_id, kind) DO UPDATE SET
             position_ticks = excluded.position_ticks,
             is_paused = excluded.is_paused,
             failed = excluded.failed,
             play_method = excluded.play_method,
             device_id = excluded.device_id,
             payload_json = excluded.payload_json,
             attempts = 0,
             next_retry_at = 0,
             revision = playstate_outbox.revision + 1,
             updated_at = excluded.updated_at",
        params![
            account.server_id(),
            account.user_id(),
            entry.item_id,
            entry.play_session_id,
            kind.as_str(),
            entry.position_ticks.max(0),
            i64::from(entry.is_paused),
            i64::from(entry.failed),
            entry.play_method,
            entry.device_id,
            payload,
            now,
        ],
    )?;
    Ok(())
}

fn parse_outbox_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(OutboxRow, i64)> {
    let kind_str: String = row.get(4)?;
    let kind = OutboxKind::from_str(&kind_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            4,
            rusqlite::types::Type::Text,
            "invalid outbox kind".into(),
        )
    })?;
    let retry_at: i64 = row.get(7)?;
    Ok((
        OutboxRow {
            id: row.get(0)?,
            revision: row.get(1)?,
            item_id: row.get(2)?,
            play_session_id: row.get(3)?,
            kind,
            device_id: row.get(5)?,
            payload_json: row.get(6)?,
        },
        retry_at,
    ))
}

fn admit_session(
    state: &mut OutboxState,
    account: &AccountKey,
    kind: OutboxKind,
    entry: &OutboxEntry,
) -> bool {
    if entry.play_session_id.is_empty() {
        return true;
    }
    if matches!(kind, OutboxKind::Stopped | OutboxKind::StopEncoding) {
        record_stopped_session(state, account, &entry.item_id, &entry.play_session_id);
        return true;
    }
    !has_stopped_session(state, account, &entry.item_id, &entry.play_session_id)
}

fn has_stopped_session(
    state: &OutboxState,
    account: &AccountKey,
    item_id: &str,
    play_session_id: &str,
) -> bool {
    state
        .stopped_sessions
        .iter()
        .any(|(acc, item, ps)| acc == account && item == item_id && ps == play_session_id)
}

fn record_stopped_session(
    state: &mut OutboxState,
    account: &AccountKey,
    item_id: &str,
    play_session_id: &str,
) {
    let key = (
        account.clone(),
        item_id.to_string(),
        play_session_id.to_string(),
    );
    if !state.stopped_sessions.contains(&key) {
        if state.stopped_sessions.len() >= MAX_STOPPED_SESSIONS {
            state.stopped_sessions.pop_front();
        }
        state.stopped_sessions.push_back(key);
    }
}

fn now_unix_secs() -> i64 {
    i64::try_from(crate::app::clock::since_epoch().as_secs()).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod race_tests;
#[cfg(test)]
mod tests;
mod worker;
