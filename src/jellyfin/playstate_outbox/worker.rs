use std::sync::{Arc, Condvar, Mutex, PoisonError, Weak};
use std::thread::JoinHandle;

use rusqlite::{Connection, params};
use serde_json::Value;

use crate::jellyfin::api::ApiError;
use crate::preferences::AccountKey;

use super::{
    IDLE_POLL_INTERVAL, InFlightWrite, MAX_STOPPED_SESSIONS, OutboxEntry, OutboxKind, OutboxRow,
    OutboxState, OutcomeRow, PlaystateOutbox, now_unix_secs,
};

struct WriterActiveGuard<'a>(&'a Mutex<OutboxState>, &'a Condvar);

impl Drop for WriterActiveGuard<'_> {
    fn drop(&mut self) {
        {
            let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            state.writer_active = false;
            state.in_flight_write = None;
        }
        self.1.notify_all();
    }
}

struct WorkerActiveGuard<'a>(&'a Mutex<OutboxState>, &'a Condvar);

impl Drop for WorkerActiveGuard<'_> {
    fn drop(&mut self) {
        {
            let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            state.worker_active = false;
        }
        self.1.notify_all();
    }
}

pub(super) fn drain_stranded_pending_writes(outbox: &PlaystateOutbox) {
    let mut any_persisted = false;
    let mut drained_any = false;
    loop {
        let next = {
            let mut state = outbox.lock_state();
            if state.writer_active {
                None
            } else {
                state.pending_writes.pop_front()
            }
        };
        let Some(write) = next else {
            break;
        };
        drained_any = true;
        let persisted = outbox
            .session
            .commit_playstate(
                &write.scope,
                || (),
                |permit| Ok(outbox.persist_kind(permit, write.kind, &write.entry, None)),
            )
            .is_ok_and(|ok| ok);
        any_persisted |= persisted;
        let mut state = outbox.lock_state();
        state.persisted_seq = state.persisted_seq.max(write.seq);
        if state.pending_writes.is_empty() && state.in_flight_write.is_none() {
            state.persisted_seq = state.queued_seq;
        }
    }
    if drained_any {
        outbox.writer_cvar.notify_all();
    }
    if any_persisted {
        outbox.bump_and_notify();
    }
}

pub(super) fn run_writer(
    state_lock: &Mutex<OutboxState>,
    writer_cvar: &Condvar,
    cvar: &Condvar,
    weak: &Weak<PlaystateOutbox>,
) {
    let _active = WriterActiveGuard(state_lock, writer_cvar);
    loop {
        let next = {
            let mut state = state_lock.lock().unwrap_or_else(PoisonError::into_inner);
            loop {
                if let Some(write) = state.pending_writes.pop_front() {
                    let start_committed =
                        (write.kind == OutboxKind::Start).then(|| Arc::new(Mutex::new(false)));
                    state.in_flight_write = Some(InFlightWrite {
                        account: write.scope.account().clone(),
                        kind: write.kind,
                        entry: write.entry.clone(),
                        start_committed: start_committed.clone(),
                    });
                    break Some((write, start_committed));
                }
                if state.writer_stopping || weak.strong_count() == 0 {
                    break None;
                }
                state = writer_cvar
                    .wait(state)
                    .unwrap_or_else(PoisonError::into_inner);
            }
        };
        let Some((write, start_committed)) = next else {
            return;
        };
        let persisted = weak.upgrade().is_some_and(|outbox| {
            outbox
                .session
                .commit_playstate(
                    &write.scope,
                    || (),
                    |permit| {
                        Ok(outbox.persist_async_write(
                            permit,
                            write.kind,
                            &write.entry,
                            start_committed.as_deref(),
                        ))
                    },
                )
                .is_ok_and(|ok| ok)
        });
        {
            let mut state = state_lock.lock().unwrap_or_else(PoisonError::into_inner);
            state.in_flight_write = None;
            state.persisted_seq = state.persisted_seq.max(write.seq);
            if state.pending_writes.is_empty() {
                state.persisted_seq = state.queued_seq;
            }
            if persisted {
                state.wake_seq = state.wake_seq.saturating_add(1);
            }
        }
        writer_cvar.notify_all();
        if persisted {
            cvar.notify_all();
        }
    }
}

pub(super) fn run_worker(
    state_lock: &Mutex<OutboxState>,
    cvar: &Condvar,
    weak: &Weak<PlaystateOutbox>,
) {
    let _active = WorkerActiveGuard(state_lock, cvar);
    let mut observed_seq = 0_u64;
    loop {
        let target_seq = {
            let Some(outbox) = weak.upgrade() else {
                return;
            };
            drain_cycle(&outbox)
        };
        observed_seq = observed_seq.max(target_seq);
        let state = state_lock.lock().unwrap_or_else(PoisonError::into_inner);
        if state.stopped || weak.strong_count() == 0 {
            return;
        }
        if state.wake_seq <= observed_seq {
            let _ = cvar.wait_timeout(state, IDLE_POLL_INTERVAL);
        }
    }
}

fn drain_cycle(outbox: &PlaystateOutbox) -> u64 {
    let cycle_seq = {
        let state = outbox.lock_state();
        if state.stopped {
            return state.wake_seq;
        }
        state.wake_seq
    };
    while let Ok(scope) = outbox.session.scope() {
        if outbox.lock_state().stopped {
            break;
        }
        let now = now_unix_secs();
        let Ok(Some(row)) = outbox.next_due_row(scope.account(), scope.generation(), now) else {
            break;
        };
        let endpoint = row.kind.endpoint();
        tracing::trace!(
            target: "jellyfin.playstate",
            endpoint,
            item_id = %row.item_id,
            play_session_id = %row.play_session_id,
            "sending queued Jellyfin playback state"
        );
        let outcome = match deliver_row(&scope, &row) {
            Ok(status) => {
                tracing::trace!(target: "jellyfin.playstate", endpoint, item_id = %row.item_id, status, "sent Jellyfin playback state");
                Ok(())
            }
            Err(error) => {
                tracing::warn!(target: "jellyfin.playstate", endpoint, item_id = %row.item_id, "failed to report Jellyfin playback state: {error}");
                Err(error)
            }
        };
        if matches!(outcome, Err(ApiError::Unauthorized)) {
            outbox
                .session
                .note_scoped_error(&scope, &ApiError::Unauthorized);
        }
        let target = OutcomeRow {
            id: row.id,
            revision: row.revision,
            kind: row.kind,
        };
        if let Err(error) = outbox.record_outcome(
            scope.account(),
            scope.generation(),
            target,
            outcome,
            now_unix_secs(),
        ) {
            tracing::warn!(target: "jellyfin.playstate", "failed to update playstate outbox row: {error}");
            break;
        }
    }
    {
        let mut state = outbox.lock_state();
        state.idle_seq = state.idle_seq.max(cycle_seq);
    }
    outbox.cvar.notify_all();
    cycle_seq
}

fn deliver_row(
    scope: &super::super::session::SessionScope,
    row: &OutboxRow,
) -> Result<u16, ApiError> {
    let payload: Value = serde_json::from_str(&row.payload_json)
        .map_err(|error| ApiError::Decode(error.to_string()))?;
    match row.kind {
        OutboxKind::Start => scope
            .client()
            .post_playstate_once("/Sessions/Playing", &payload),
        OutboxKind::Progress => scope
            .client()
            .post_playstate_once("/Sessions/Playing/Progress", &payload),
        OutboxKind::Stopped => scope
            .client()
            .post_playstate_once("/Sessions/Playing/Stopped", &payload),
        OutboxKind::StopEncoding => scope.client().delete_playstate_once(
            "/Videos/ActiveEncodings",
            &[
                ("deviceId", row.device_id.clone()),
                ("playSessionId", row.play_session_id.clone()),
            ],
        ),
    }
}

pub(super) fn join_thread(slot: &Mutex<Option<JoinHandle<()>>>) {
    let handle = slot.lock().unwrap_or_else(PoisonError::into_inner).take();
    if let Some(handle) = handle {
        let _ = handle.join();
    }
}

pub(super) fn upsert_outbox_row(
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

pub(super) fn parse_outbox_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(OutboxRow, i64)> {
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

pub(super) fn admit_session(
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

pub(super) fn has_stopped_session(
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

pub(super) fn remove_stopped_session(
    state: &mut OutboxState,
    account: &AccountKey,
    item_id: &str,
    play_session_id: &str,
) {
    state
        .stopped_sessions
        .retain(|(acc, item, ps)| !(acc == account && item == item_id && ps == play_session_id));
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
