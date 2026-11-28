# 0019. Durable playstate outbox uses PlaystatePermit and account_epoch scoping

Status: Accepted (2026-11-28). Decided in PR #458. Partly supersedes [0009](0009-type-enforced-account-scoping-and-session-lifecycle.md) for playstate outbox writes.

## Context

The SQLite `playstate_outbox` (`library.db` schema v24) persists playback Start, Progress, Stopped, and ActiveEncodings cleanup reports across server outages and mid-playback token expirations so the final playback position can still be flushed after the same user signs back in.

Under [ADR 0009](0009-type-enforced-account-scoping-and-session-lifecycle.md), `Session::commit_if_current` mints `&Live` only while `generation` matches and `!state.expired`, and raw SQL helpers on `Library` were documented as restricted to collection snapshots and identity-map writers. That combination left two incompatible paths: gating outbox enqueues through `commit_if_current` dropped `Progress`/`Stopped` reports as soon as Jellyfin rejected the token mid-playback, whereas accepting bare `&AccountKey` bypassed compiler-enforced session authorization against account deletion and account switches. Additionally, restoring saved credentials before processing `pending-deletions.json` could let the background outbox worker replay stale rows during startup.

## Decision

- **Sealed `PlaystatePermit` and `account_epoch` scoping.** `SessionState` and `SessionScope` track an `account_epoch` separate from token `generation`. `account_epoch` advances on sign-out (`clear_local_locked`), deletion (`begin_account_deletion`), and account switch (`commit_credentials` when the account differs or deletion was active), but stays unchanged across `Unauthorized` expiry and same-account re-authentication. `Session::commit_playstate` checks `!state.deleting`, `account_epoch`, and `account_key` under `operation_gate`, and is the sole production constructor for `PlaystatePermit`. `PlaystatePermit` grants outbox persistence authority without exposing `Live::open` to unseal `Scoped<T>` API answers.
- **Separated outbox write boundaries.** Every production enqueue (inserting or updating queued playstate reports) enters exclusively through `PlaystateOutbox::enqueue_start_scoped`, `enqueue_progress_scoped`, and `enqueue_stopped_scoped`, which take `&SessionScope`, obtain a `PlaystatePermit` via `Session::commit_playstate`, and pass `&PlaystatePermit` to the private `persist_start` / `persist_progress` / `persist_stopped` helpers inside `Db::with_immediate_transaction` (`BEGIN IMMEDIATE`) to avoid WAL `SQLITE_BUSY_SNAPSHOT` failures on read-to-write upgrades (direct `&AccountKey` enqueue helpers exist only under `#[cfg(test)]`). Non-enqueue maintenance writes do not create reports and use narrower boundaries: `wake_account(&AccountKey)` resets `next_retry_at = 0` for existing rows of that account, `delete_account(&AccountKey)` purges rows as part of local account deletion cleanup, and worker delivery outcomes (`record_outcome`) delete delivered or permanent-4xx rows or update retry backoff strictly by `(id, revision, kind)` compare-and-swap predicates (`WHERE id = ?1 AND revision = ?2 AND kind = ?3`).
- **Pre-worker pending-deletion marking on startup.** `Services::open` marks every account in `pending-deletions.json` on the restored `Session` before spawning `warm_restored_session`, `PlaystateOutbox`, sync, or WebSocket workers so queued rows for a half-deleted account are never replayed before cleanup finishes.
- **Distinct HTTP `401` / `403` handling and generation-scoped pauses.** Outbox delivery uses `playstate_response` to keep HTTP `403` as `ApiError::Status { status: 403 }` instead of `ApiError::Unauthorized`. Genuine `401` responses pause only up to `scope.generation()` (`paused_generations`) and notify `Session::note_scoped_error` so the UI prompts for re-authentication without letting a delayed `401` pause a newer sign-in.

## Rejected alternatives

- **Gating outbox enqueues with `Live` / `commit_if_current`:** Marks `SessionScope` invalid as soon as `scoped_error(Unauthorized)` fires, silently dropping mid-playback `Progress`/`Stopped` reports before the user re-authenticates.
- **Passing bare `&AccountKey` to `commit_playstate`:** Loses compiler-enforced proof that outbox writers passed `Session`'s `operation_gate`.
- **Reusing `core_response` (`403 => Unauthorized`) for playstate:** A per-item or permission `403` would wrongly pause the account's outbox queue and expire the active session.

## Consequences

- `PlaystateOutbox` may use `Library::with_connection` and `Library::with_immediate_transaction` alongside collection snapshot and identity-map writers: all production enqueue persistence (`persist_*`, entered via `enqueue_*_scoped`) requires `&PlaystatePermit` minted by `Session::commit_playstate`, while the remaining internal writes are limited to account-keyed wake/purge maintenance (`wake_account`, `delete_account`) and `(id, revision, kind)`-guarded worker delivery outcomes (`record_outcome`).
- Active players continue buffering progress/stop reports into `playstate_outbox` while the session is `expired`, for delivery once the same user re-authenticates; switch/sign-out/deletion immediately drops stale writes (`tracing::debug!(target: "jellyfin.playstate", ...)`).
