use std::sync::{Condvar, Mutex, PoisonError, Weak};
use std::thread::JoinHandle;

use serde_json::Value;

use crate::jellyfin::api::ApiError;

use super::{
    IDLE_POLL_INTERVAL, OutboxKind, OutboxRow, OutboxState, OutcomeRow, PlaystateOutbox,
    now_unix_secs,
};

pub(super) fn run_writer(
    state_lock: &Mutex<OutboxState>,
    writer_cvar: &Condvar,
    cvar: &Condvar,
    weak: &Weak<PlaystateOutbox>,
) {
    loop {
        let next = {
            let mut state = state_lock.lock().unwrap_or_else(PoisonError::into_inner);
            loop {
                if let Some(write) = state.pending_writes.pop_front() {
                    state.in_flight_account = Some(write.scope.account().clone());
                    break Some(write);
                }
                if state.writer_stopping || weak.strong_count() == 0 {
                    break None;
                }
                state = writer_cvar
                    .wait(state)
                    .unwrap_or_else(PoisonError::into_inner);
            }
        };
        let Some(write) = next else {
            return;
        };
        let persisted = weak.upgrade().is_some_and(|outbox| {
            outbox
                .session
                .commit_playstate(
                    &write.scope,
                    || (),
                    |permit| Ok(outbox.persist_kind(permit, write.kind, &write.entry)),
                )
                .is_ok_and(|ok| ok)
        });
        {
            let mut state = state_lock.lock().unwrap_or_else(PoisonError::into_inner);
            state.in_flight_account = None;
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
