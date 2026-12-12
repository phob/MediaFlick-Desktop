use std::io::Write;
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rusqlite::params;

use super::tests::{SECRET_TOKEN, StubJellyfin, TempDbDir, entry, row_count, save_creds};
use super::{InFlightWrite, OutboxKind, PendingWrite, PlaystateOutbox};
use crate::app::services::ShellBridge;
use crate::jellyfin::playback_reporter::playstate_test_lock;
use crate::jellyfin::session::{PlaystatePermit, Session, SessionScope};
use crate::library::Library;
use crate::preferences::AccountKey;

pub(super) struct ScopedFixture {
    _dir: TempDbDir,
    pub(super) stub: StubJellyfin,
    pub(super) account: AccountKey,
    pub(super) library: Arc<Library>,
    pub(super) session: Arc<Session>,
    pub(super) scope: SessionScope,
}

pub(super) fn open_scoped_fixture(
    tag: &str,
    status: u16,
    server_id: &str,
    user_id: &str,
) -> ScopedFixture {
    let dir = TempDbDir::new(tag);
    let stub = StubJellyfin::start_on_port(0, status);
    let account = AccountKey::new(server_id, user_id).expect("account");
    let library = Arc::new(Library::open(&dir.db_path()).expect("open"));
    save_creds(
        &library,
        &stub.base_url(),
        account.server_id(),
        account.user_id(),
        SECRET_TOKEN,
    );
    let session = Arc::new(Session::restore(
        library.clone(),
        Arc::new(ShellBridge::default()),
    ));
    let scope = session.scope().expect("scope");
    ScopedFixture {
        _dir: dir,
        stub,
        account,
        library,
        session,
        scope,
    }
}

fn hold_sqlite_write_lock(library: &Arc<Library>) -> (Sender<()>, JoinHandle<()>) {
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let db = Arc::clone(library);
    let handle = thread::spawn(move || {
        db.with_immediate_transaction(|_tx| {
            let _ = locked_tx.send(());
            let _ = release_rx.recv();
            Ok(())
        })
        .expect("hold write tx");
    });
    locked_rx.recv().expect("tx locked");
    (release_tx, handle)
}

#[test]
fn async_writer_preserves_start_queued_before_stopped_and_rejects_late_progress() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("start-before-stop", 204, "srv-sbs", "usr-sbs");
    let outbox = PlaystateOutbox::new(fx.library.clone(), fx.session);
    let (release_tx, blocker) = hold_sqlite_write_lock(&fx.library);

    assert!(
        outbox.enqueue_start_scoped(&fx.scope, &entry("item-1", "ps-1", "DirectPlay", 0, false))
    );
    assert!(outbox.enqueue_progress_scoped(
        &fx.scope,
        &entry("item-1", "ps-1", "DirectPlay", 10_000, false)
    ));
    let outbox_stop = Arc::clone(&outbox);
    let scope_stop = fx.scope.clone();
    let stop_thread = thread::spawn(move || {
        assert!(outbox_stop.enqueue_stopped_scoped(
            &scope_stop,
            &entry("item-1", "ps-1", "DirectPlay", 20_000, false)
        ));
    });
    let admit_deadline = Instant::now() + Duration::from_secs(2);
    while outbox.enqueue_progress_scoped(
        &fx.scope,
        &entry("item-1", "ps-1", "DirectPlay", 30_000, false),
    ) {
        assert!(
            Instant::now() < admit_deadline,
            "Stopped was not admitted into stopped_sessions"
        );
        thread::sleep(Duration::from_millis(2));
    }

    let _ = release_tx.send(());
    blocker.join().expect("blocker");
    stop_thread.join().expect("stop_thread");

    assert!(outbox.flush_active(Duration::from_secs(5)));
    let paths: Vec<String> = fx.stub.received().into_iter().map(|r| r.path).collect();
    assert_eq!(
        paths,
        vec![
            "/Sessions/Playing".to_string(),
            "/Sessions/Playing/Stopped".to_string(),
        ]
    );
    outbox.shutdown();
}

proptest::proptest! {
    #![proptest_config(proptest::prelude::ProptestConfig::with_cases(48))]
    #[test]
    fn next_due_row_two_step_matches_correlated_reference_ordering(
        ops in proptest::collection::vec((0_u8..5, 0_u8..4, 0_u8..3, proptest::bool::ANY), 1..40)
    ) {
        let db = Arc::new(Library::open_in_memory().expect("open"));
        let outbox = PlaystateOutbox::new_manual(
            db.clone(),
            Arc::new(Session::restore(db.clone(), Arc::new(ShellBridge::default()))),
        );
        let acc = AccountKey::new("srv-eq", "usr-eq").expect("acc");

        for (step, (item_bucket, session_bucket, kind_bucket, is_transcode)) in
            ops.into_iter().enumerate()
        {
            let item = format!("item-{item_bucket}");
            let ps = if session_bucket == 0 {
                String::new()
            } else {
                format!("ps-{session_bucket}")
            };
            let method = if is_transcode { "Transcode" } else { "DirectPlay" };
            let ticks = i64::try_from(step).unwrap_or(0) * 1000;
            let row = entry(&item, &ps, method, ticks, false);
            match kind_bucket {
                0 => {
                    let _ = outbox.enqueue_start(&acc, &row);
                }
                1 => {
                    let _ = outbox.enqueue_progress(&acc, &row);
                }
                _ => {
                    let _ = outbox.enqueue_stopped(&acc, &row);
                }
            }
        }

        while let Some(actual) = outbox.next_due_row_for_test(&acc, i64::MAX).expect("due") {
            let expected_id: i64 = db
                .with_connection(|con| {
                    con.query_row(
                        "SELECT o.id FROM playstate_outbox o
                         WHERE o.server_id = ?1 AND o.user_id = ?2
                         ORDER BY
                             CASE WHEN o.play_session_id = '' THEN o.id ELSE (
                                 SELECT min(s.id) FROM playstate_outbox s
                                 WHERE s.server_id = o.server_id AND s.user_id = o.user_id
                                   AND s.item_id = o.item_id AND s.play_session_id = o.play_session_id
                             ) END ASC,
                             CASE WHEN o.play_session_id = '' THEN 0 ELSE CASE o.kind
                                 WHEN 'start' THEN 0 WHEN 'progress' THEN 1 WHEN 'stopped' THEN 2 ELSE 3
                             END END ASC,
                             o.id ASC LIMIT 1",
                        params![acc.server_id(), acc.user_id()],
                        |r| r.get(0),
                    )
                })
                .expect("reference");
            proptest::prop_assert_eq!(actual.id, expected_id);
            outbox
                .record_outcome_for_test(&acc, actual.id, actual.revision, actual.kind, Ok(()), 1000)
                .expect("ack");
        }
        proptest::prop_assert_eq!(row_count(&db), 0);
    }
}

#[test]
fn dropping_outbox_without_shutdown_exits_writer_and_unregisters_from_flush_registered() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("drop-no-shutdown", 204, "srv-drop", "usr-drop");
    let outbox = PlaystateOutbox::new(fx.library, fx.session);
    assert!(outbox.flush_active(Duration::from_secs(2)));
    let weak = Arc::downgrade(&outbox);
    let writer_handle = outbox
        .writer
        .lock()
        .expect("writer")
        .take()
        .expect("writer spawned");
    let worker_handle = outbox
        .worker
        .lock()
        .expect("worker")
        .take()
        .expect("worker spawned");
    drop(outbox);

    let deadline = Instant::now() + Duration::from_secs(2);
    while weak.strong_count() > 0 && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        weak.strong_count(),
        0,
        "PlaystateOutbox Arc leaked across Drop without explicit shutdown()"
    );
    writer_handle.join().expect("writer exits cleanly on drop");
    worker_handle.join().expect("worker exits cleanly on drop");
    assert!(super::flush_registered(Duration::from_secs(2)));
}

#[test]
fn enqueue_stopped_scoped_persists_durably_before_returning() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("stopped-durable", 503, "srv-dur", "usr-dur");
    let outbox = PlaystateOutbox::new(fx.library.clone(), fx.session);
    let (release_tx, blocker) = hold_sqlite_write_lock(&fx.library);

    let outbox_bg = Arc::clone(&outbox);
    let scope_bg = fx.scope;
    let (stopped_done_tx, stopped_done_rx) = std::sync::mpsc::channel();
    let stop_thread = thread::spawn(move || {
        let accepted = outbox_bg.enqueue_stopped_scoped(
            &scope_bg,
            &entry("item-dur", "ps-dur", "DirectPlay", 95_000, false),
        );
        let _ = stopped_done_tx.send(accepted);
    });

    let returned_while_locked = stopped_done_rx
        .recv_timeout(Duration::from_millis(150))
        .is_ok();
    let _ = release_tx.send(());
    blocker.join().expect("blocker");
    stop_thread.join().expect("stop_thread");

    assert!(
        !returned_while_locked,
        "enqueue_stopped_scoped returned before SQLite commit finished"
    );
    assert_eq!(row_count(&fx.library), 1);
    outbox.shutdown();
}

fn spawn_account_b_auth_server() -> (
    String,
    std::sync::mpsc::Receiver<()>,
    Arc<AtomicBool>,
    JoinHandle<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind auth b");
    listener.set_nonblocking(true).expect("nonblocking");
    let url = format!("http://{}", listener.local_addr().expect("addr"));
    let (auth_sent_tx, auth_sent_rx) = std::sync::mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = Arc::clone(&stop);
    let handle = thread::spawn(move || {
        while !stop_bg.load(Ordering::Relaxed) {
            let mut stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                    continue;
                }
                Err(_) => break,
            };
            let _ = stream.set_nonblocking(false);
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let req = crate::jellyfin::playback_reporter::read_test_http_request(&mut stream);
            let (status, body, is_auth) = if req.request_line.starts_with("GET /System/Info/Public")
            {
                (
                    "200 OK",
                    r#"{"Version":"10.11.0","ServerName":"TestB","Id":"srv-b"}"#,
                    false,
                )
            } else if req
                .request_line
                .starts_with("POST /Users/AuthenticateByName")
            {
                (
                    "200 OK",
                    r#"{"AccessToken":"tok-b","ServerId":"srv-b","User":{"Id":"usr-b","Name":"UserB"}}"#,
                    true,
                )
            } else {
                ("503 Service Unavailable", "", false)
            };
            let resp = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
            if is_auth {
                let _ = auth_sent_tx.send(());
            }
        }
    });
    (url, auth_sent_rx, stop, handle)
}

fn stopped_row_count(library: &Library, account: &AccountKey, item_id: &str) -> i64 {
    library
        .with_connection(|con| {
            con.query_row(
                "SELECT count(*) FROM playstate_outbox
                 WHERE server_id = ?1 AND user_id = ?2 AND item_id = ?3 AND kind = 'stopped'",
                params![account.server_id(), account.user_id(), item_id],
                |r| r.get(0),
            )
        })
        .expect("stopped row count")
}

#[test]
fn enqueue_stopped_scoped_does_not_return_true_when_account_switch_discards_row() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("stopped-account-switch-race", 503, "srv-a", "usr-a");
    let outbox = PlaystateOutbox::new(fx.library.clone(), fx.session.clone());
    let (url_b, auth_sent_rx, stop_srv, srv_b) = spawn_account_b_auth_server();

    let (release_tx, blocker) = hold_sqlite_write_lock(&fx.library);
    assert!(outbox.enqueue_progress_scoped(
        &fx.scope,
        &entry("item-prog", "ps-prog", "DirectPlay", 10_000, false),
    ));
    let wait_in_flight = Instant::now() + Duration::from_secs(2);
    while outbox.lock_state().in_flight_write.is_none() && Instant::now() < wait_in_flight {
        thread::yield_now();
    }
    assert!(
        outbox.lock_state().in_flight_write.is_some(),
        "writer thread should be blocked in SQLite on Progress"
    );

    let outbox_bg = Arc::clone(&outbox);
    let scope_bg = fx.scope;
    let stop_thread = thread::spawn(move || {
        outbox_bg.enqueue_stopped_scoped(
            &scope_bg,
            &entry("item-stop", "ps-stop", "DirectPlay", 95_000, false),
        )
    });
    wait_stopped_admitted(&outbox, &fx.account, "item-stop", "ps-stop");

    let session_bg = Arc::clone(&fx.session);
    let switch_thread = thread::spawn(move || {
        session_bg
            .login(&url_b, "UserB", "pass")
            .expect("switch to account B")
    });
    auth_sent_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("auth B HTTP finished");
    let switch_deadline = Instant::now() + Duration::from_secs(2);
    while !fx.session.is_credential_commit_waiting() {
        assert!(
            Instant::now() < switch_deadline,
            "account B login did not reach commit_credentials operation_gate"
        );
        thread::yield_now();
    }

    let hold_state = outbox.lock_state();
    let _ = release_tx.send(());
    blocker.join().expect("blocker");
    let interleave_deadline = Instant::now() + Duration::from_secs(2);
    while fx.session.account_key().as_ref() == Some(&fx.account)
        && stopped_row_count(&fx.library, &fx.account, "item-stop") == 0
    {
        assert!(
            Instant::now() < interleave_deadline,
            "neither account switch nor Stopped commit completed after releasing SQLite lock"
        );
        thread::yield_now();
    }
    drop(hold_state);

    let accepted = stop_thread.join().expect("stop_thread");
    let _ = switch_thread.join().expect("switch_thread");
    stop_srv.store(true, Ordering::Relaxed);
    srv_b.join().expect("srv_b");

    let stopped_rows_a = stopped_row_count(&fx.library, &fx.account, "item-stop");
    outbox.shutdown();

    assert!(
        accepted,
        "enqueue_stopped_scoped must accept Account A's active Stopped report"
    );
    assert_eq!(
        stopped_rows_a, 1,
        "enqueue_stopped_scoped returned true even though account switch discarded the Stopped row"
    );
}

fn wait_stopped_admitted(
    outbox: &PlaystateOutbox,
    account: &AccountKey,
    item_id: &str,
    play_session_id: &str,
) {
    let deadline = Instant::now() + Duration::from_secs(2);
    while !outbox
        .lock_state()
        .stopped_sessions
        .iter()
        .any(|(acc, item, ps)| acc == account && item == item_id && ps == play_session_id)
    {
        assert!(
            Instant::now() < deadline,
            "Stopped was not admitted into stopped_sessions"
        );
        thread::yield_now();
    }
}

pub(super) fn install_stopped_abort_trigger(library: &Library, name: &str) {
    library
        .with_connection(|con| {
            con.execute_batch(&format!(
                "CREATE TRIGGER {name}
                 BEFORE INSERT ON playstate_outbox
                 WHEN NEW.kind = 'stopped'
                 BEGIN
                     SELECT RAISE(ABORT, 'injected stopped failure');
                 END;"
            ))
        })
        .expect("install abort trigger");
}

fn stored_kinds_for_item(library: &Library, account: &AccountKey, item_id: &str) -> Vec<String> {
    library
        .with_connection(|con| {
            let mut stmt = con.prepare(
                "SELECT kind FROM playstate_outbox
                 WHERE server_id = ?1 AND user_id = ?2 AND item_id = ?3
                 ORDER BY id ASC",
            )?;
            let rows = stmt.query_map(
                params![account.server_id(), account.user_id(), item_id],
                |r| r.get(0),
            )?;
            rows.collect()
        })
        .expect("query kinds")
}

#[test]
fn sqlite_rollback_during_stopped_does_not_drop_in_flight_start() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("stopped-rollback-start", 503, "srv-rb", "usr-rb");
    let outbox = PlaystateOutbox::new_manual(fx.library.clone(), fx.session);
    let permit = PlaystatePermit::for_test(fx.account.clone());
    let start_entry = entry("item-rb", "ps-rb", "DirectPlay", 0, false);
    let stopped_entry = entry("item-rb", "ps-rb", "DirectPlay", 45_000, false);

    let start_committed = Arc::new(Mutex::new(false));
    outbox.lock_state().in_flight_write = Some(InFlightWrite {
        account: fx.account.clone(),
        kind: OutboxKind::Start,
        entry: start_entry.clone(),
        start_committed: Some(Arc::clone(&start_committed)),
    });

    install_stopped_abort_trigger(&fx.library, "fail_stopped_once");

    assert!(
        !outbox.persist_stopped_atomic(&permit, &stopped_entry),
        "injected SQLite abort trigger must fail Stopped commit"
    );
    assert_eq!(
        row_count(&fx.library),
        0,
        "rolled-back Stopped transaction must leave zero rows in SQLite"
    );

    fx.library
        .with_connection(|con| con.execute_batch("DROP TRIGGER fail_stopped_once;"))
        .expect("drop abort trigger");

    let start_persisted = outbox.persist_async_write(
        &permit,
        OutboxKind::Start,
        &start_entry,
        Some(start_committed.as_ref()),
    );
    assert!(
        start_persisted,
        "in-flight Start must still commit after Stopped SQLite transaction rolled back"
    );
    assert!(
        outbox.persist_stopped_atomic(&permit, &stopped_entry),
        "retried Stopped must succeed after transient SQLite failure clears"
    );
    assert_eq!(
        stored_kinds_for_item(&fx.library, &fx.account, "item-rb"),
        vec!["start".to_string(), "stopped".to_string()],
        "both Start and Stopped must be durably present after rollback recovery"
    );
}

#[test]
fn sqlite_rollback_during_stopped_restores_queued_start() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("stopped-rollback-queued", 503, "srv-rbq", "usr-rbq");
    let outbox = PlaystateOutbox::new_manual(fx.library.clone(), fx.session);
    let permit = PlaystatePermit::for_test(fx.account.clone());
    let queued_start_entry = entry("item-rb-q", "ps-rb-q", "DirectPlay", 0, false);
    let queued_stopped_entry = entry("item-rb-q", "ps-rb-q", "DirectPlay", 60_000, false);

    outbox.lock_state().pending_writes.push_back(PendingWrite {
        seq: 1,
        scope: fx.scope,
        kind: OutboxKind::Start,
        entry: queued_start_entry,
    });
    install_stopped_abort_trigger(&fx.library, "fail_stopped_queued");

    assert!(
        !outbox.persist_stopped_atomic(&permit, &queued_stopped_entry),
        "injected SQLite abort trigger must fail queued-Start Stopped commit"
    );
    assert_eq!(
        outbox.lock_state().pending_writes.len(),
        1,
        "extracted queued Start must be restored to pending_writes on Stopped rollback"
    );

    fx.library
        .with_connection(|con| con.execute_batch("DROP TRIGGER fail_stopped_queued;"))
        .expect("drop abort trigger");
    assert!(
        outbox.persist_stopped_atomic(&permit, &queued_stopped_entry),
        "retried Stopped must commit restored queued Start and Stopped together"
    );
    assert_eq!(
        stored_kinds_for_item(&fx.library, &fx.account, "item-rb-q"),
        vec!["start".to_string(), "stopped".to_string()],
        "restored queued Start and retried Stopped must both commit"
    );
}

#[test]
fn sqlite_rollback_during_stopped_restores_queued_progress() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("stopped-rollback-progress", 204, "srv-rbp", "usr-rbp");
    let outbox = PlaystateOutbox::new(fx.library.clone(), fx.session);

    install_stopped_abort_trigger(&fx.library, "fail_stopped_progress");

    let (release_tx, blocker) = hold_sqlite_write_lock(&fx.library);
    assert!(outbox.enqueue_start_scoped(
        &fx.scope,
        &entry("item-rbp", "ps-rbp", "DirectPlay", 0, false),
    ));
    let wait_in_flight = Instant::now() + Duration::from_secs(2);
    while outbox.lock_state().in_flight_write.is_none() && Instant::now() < wait_in_flight {
        thread::yield_now();
    }
    assert!(
        outbox.lock_state().in_flight_write.is_some(),
        "writer thread should be blocked in SQLite on Start"
    );

    assert!(outbox.enqueue_progress_scoped(
        &fx.scope,
        &entry("item-rbp", "ps-rbp", "DirectPlay", 25_000, false),
    ));

    let outbox_stop = Arc::clone(&outbox);
    let scope_stop = fx.scope;
    let stop_thread = thread::spawn(move || {
        outbox_stop.enqueue_stopped_scoped(
            &scope_stop,
            &entry("item-rbp", "ps-rbp", "DirectPlay", 50_000, false),
        )
    });
    wait_stopped_admitted(&outbox, &fx.account, "item-rbp", "ps-rbp");

    let _ = release_tx.send(());
    blocker.join().expect("blocker");
    assert!(
        !stop_thread.join().expect("stop_thread"),
        "injected SQLite abort trigger must fail Stopped commit"
    );

    fx.library
        .with_connection(|con| con.execute_batch("DROP TRIGGER fail_stopped_progress;"))
        .expect("drop abort trigger");

    assert!(
        outbox.flush_active(Duration::from_secs(3)),
        "flush_active must deliver restored Start and Progress"
    );
    let paths: Vec<String> = fx.stub.received().into_iter().map(|r| r.path).collect();
    assert!(
        paths.iter().any(|p| p == "/Sessions/Playing/Progress"),
        "queued Progress must be restored and delivered when Stopped SQLite commit fails: {paths:?}"
    );
    outbox.shutdown();
}

#[test]
fn concurrent_stranded_drains_preserve_fifo_order() {
    #[derive(Debug, PartialEq, Eq)]
    enum DrainEvent {
        Contended,
        ProgressPersisting,
        Caller2Done,
    }

    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("concurrent-stranded-fifo", 503, "srv-cfifo", "usr-cfifo");
    let outbox = PlaystateOutbox::new_without_writer_thread(fx.library.clone(), fx.session);

    {
        let mut state = outbox.lock_state();
        state.queued_seq = 2;
        state.pending_writes.push_back(PendingWrite {
            seq: 1,
            scope: fx.scope.clone(),
            kind: OutboxKind::Start,
            entry: entry("item-cfifo", "ps-cfifo", "DirectPlay", 0, false),
        });
        state.pending_writes.push_back(PendingWrite {
            seq: 2,
            scope: fx.scope,
            kind: OutboxKind::Progress,
            entry: entry("item-cfifo", "ps-cfifo", "DirectPlay", 15_000, false),
        });
    }

    let (start_entered_tx, start_entered_rx) = std::sync::mpsc::channel();
    let (allow_start_tx, allow_start_rx) = std::sync::mpsc::channel();
    let (event_tx, event_rx) = std::sync::mpsc::channel();
    let allow_start_rx = Arc::new(Mutex::new(allow_start_rx));
    let start_entered_tx = Arc::new(Mutex::new(Some(start_entered_tx)));
    let progress_event_tx = event_tx.clone();
    outbox.set_before_persist_hook(Some(Arc::new(move |kind| match kind {
        OutboxKind::Start => {
            if let Some(tx) = start_entered_tx.lock().expect("tx").take() {
                let _ = tx.send(());
            }
            let _ = allow_start_rx.lock().expect("rx").recv();
        }
        OutboxKind::Progress => {
            let _ = progress_event_tx.send(DrainEvent::ProgressPersisting);
        }
        OutboxKind::Stopped | OutboxKind::StopEncoding => {}
    })));
    let contended_tx = event_tx.clone();
    outbox.set_drain_lock_contended_hook(Some(Arc::new(move || {
        let _ = contended_tx.send(DrainEvent::Contended);
    })));

    let outbox_1 = Arc::clone(&outbox);
    let caller_1 = thread::spawn(move || outbox_1.drain_stranded_pending_writes());
    start_entered_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("caller 1 entered Start persistence");

    let outbox_2 = Arc::clone(&outbox);
    let caller_2 = thread::spawn(move || {
        outbox_2.drain_stranded_pending_writes();
        let _ = event_tx.send(DrainEvent::Caller2Done);
    });

    let first_event = event_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("caller 2 must either contend on drain_lock or proceed");
    if first_event == DrainEvent::ProgressPersisting {
        let _ = event_rx.recv_timeout(Duration::from_secs(2));
    }
    let _ = allow_start_tx.send(());
    caller_1.join().expect("caller_1");
    caller_2.join().expect("caller_2");
    outbox.set_drain_lock_contended_hook(None);
    outbox.set_before_persist_hook(None);

    let kinds = stored_kinds_for_item(&fx.library, &fx.account, "item-cfifo");
    outbox.shutdown();
    assert_eq!(
        first_event,
        DrainEvent::Contended,
        "caller 2 must block on drain_lock while caller 1 persists Start"
    );
    assert_eq!(
        kinds,
        vec!["start".to_string(), "progress".to_string()],
        "concurrent stranded drains must commit Start before Progress in FIFO order"
    );
}

#[test]
fn stranded_pending_writes_drain_fifo_when_writer_exits_unexpectedly() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("stranded-drain", 204, "srv-strand", "usr-strand");
    let outbox = PlaystateOutbox::new_without_writer_thread(fx.library.clone(), fx.session);

    {
        let mut state = outbox.lock_state();
        state.queued_seq = 2;
        state.pending_writes.push_back(PendingWrite {
            seq: 1,
            scope: fx.scope.clone(),
            kind: OutboxKind::Start,
            entry: entry("item-s1", "ps-s1", "DirectPlay", 0, false),
        });
        state.pending_writes.push_back(PendingWrite {
            seq: 2,
            scope: fx.scope.clone(),
            kind: OutboxKind::Progress,
            entry: entry("item-s1", "ps-s1", "DirectPlay", 15_000, false),
        });
    }

    assert!(outbox.enqueue_progress_scoped(
        &fx.scope,
        &entry("item-s1", "ps-s1", "DirectPlay", 30_000, false),
    ));

    {
        let mut state = outbox.lock_state();
        state.queued_seq = state.queued_seq.saturating_add(1);
        let seq = state.queued_seq;
        state.pending_writes.push_back(PendingWrite {
            seq,
            scope: fx.scope.clone(),
            kind: OutboxKind::Start,
            entry: entry("item-s2", "ps-s2", "DirectPlay", 0, false),
        });
    }

    assert!(
        outbox.flush_active(Duration::from_secs(3)),
        "flush_active must drain stranded pending_writes and deliver them when writer exited"
    );
    assert!(
        outbox.lock_state().pending_writes.is_empty(),
        "no pending_writes may remain stranded after flush_active"
    );
    assert_eq!(row_count(&fx.library), 0);

    let paths: Vec<String> = fx.stub.received().into_iter().map(|r| r.path).collect();
    assert_eq!(
        paths.first().map(String::as_str),
        Some("/Sessions/Playing"),
        "stranded Start must be delivered before Progress in FIFO order: {paths:?}"
    );
    assert!(
        paths
            .iter()
            .filter(|p| p.as_str() == "/Sessions/Playing")
            .count()
            == 2,
        "both stranded Start entries must be delivered: {paths:?}"
    );
    assert!(
        paths
            .iter()
            .any(|p| p.as_str() == "/Sessions/Playing/Progress"),
        "Progress entry must also be delivered: {paths:?}"
    );
    outbox.shutdown();
}

#[test]
fn enqueue_and_flush_fall_back_synchronously_when_writer_thread_unavailable() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("no-writer-fallback", 503, "srv-nowriter", "usr-nowriter");
    let outbox = PlaystateOutbox::new_without_writer_thread(fx.library.clone(), fx.session);

    assert!(outbox.enqueue_progress_scoped(
        &fx.scope,
        &entry("item-nw", "ps-nw", "DirectPlay", 30_000, false),
    ));

    let outbox_bg = Arc::clone(&outbox);
    let scope_bg = fx.scope;
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let stop_thread = thread::spawn(move || {
        let accepted = outbox_bg.enqueue_stopped_scoped(
            &scope_bg,
            &entry("item-nw", "ps-nw", "DirectPlay", 90_000, false),
        );
        let _ = done_tx.send(accepted);
    });

    let stopped_result = done_rx.recv_timeout(Duration::from_millis(250));
    if stopped_result.is_err() {
        outbox.shutdown();
    } else {
        let _ = stop_thread.join();
    }

    let accepted =
        stopped_result.expect("enqueue_stopped_scoped hung when writer thread was unavailable");
    assert!(
        accepted,
        "enqueue_stopped_scoped should succeed via synchronous fallback"
    );
    assert_eq!(
        row_count(&fx.library),
        1,
        "Stopped report must be durably persisted to SQLite when writer thread is unavailable"
    );

    let flush_start = Instant::now();
    let _ = outbox.flush_active(Duration::from_millis(250));
    assert!(
        flush_start.elapsed() < Duration::from_millis(200),
        "flush_active stalled waiting on unavailable writer thread"
    );
    outbox.shutdown();
}

#[test]
fn sqlite_rollback_during_stopped_restores_multi_item_fifo_order() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("rollback-multi-fifo", 204, "srv-rmf", "usr-rmf");
    let outbox = PlaystateOutbox::new_without_writer_thread(fx.library.clone(), fx.session);
    let permit = PlaystatePermit::for_test(fx.account);
    {
        let mut state = outbox.lock_state();
        state.queued_seq = 3;
        for (seq, kind, ticks) in [
            (1, OutboxKind::Start, 0),
            (2, OutboxKind::Progress, 10_000),
            (3, OutboxKind::Progress, 20_000),
        ] {
            state.pending_writes.push_back(PendingWrite {
                seq,
                scope: fx.scope.clone(),
                kind,
                entry: entry("item-rmf", "ps-rmf", "DirectPlay", ticks, false),
            });
        }
    }
    install_stopped_abort_trigger(&fx.library, "fail_stopped_multi_fifo");

    assert!(
        !outbox.persist_stopped_atomic(
            &permit,
            &entry("item-rmf", "ps-rmf", "DirectPlay", 30_000, false),
        ),
        "injected SQLite abort trigger must fail Stopped commit"
    );
    let restored: Vec<(OutboxKind, i64)> = outbox
        .lock_state()
        .pending_writes
        .iter()
        .map(|w| (w.kind, w.entry.position_ticks))
        .collect();
    assert_eq!(
        restored,
        vec![
            (OutboxKind::Start, 0),
            (OutboxKind::Progress, 10_000),
            (OutboxKind::Progress, 20_000),
        ],
        "rollback must restore multi-item session writes in exact FIFO order"
    );

    fx.library
        .with_connection(|con| con.execute_batch("DROP TRIGGER fail_stopped_multi_fifo;"))
        .expect("drop abort trigger");
    let lib_hook = Arc::clone(&fx.library);
    outbox.set_before_persist_hook(Some(Arc::new(move |_| {
        let deadline = Instant::now() + Duration::from_secs(2);
        while row_count(&lib_hook) > 0 && Instant::now() < deadline {
            thread::yield_now();
        }
    })));
    assert!(outbox.flush_active(Duration::from_secs(5)));
    outbox.set_before_persist_hook(None);
    let delivered: Vec<(String, Option<i64>)> = fx
        .stub
        .received()
        .into_iter()
        .map(|r| (r.path, r.body["PositionTicks"].as_i64()))
        .collect();
    outbox.shutdown();
    assert_eq!(
        delivered,
        vec![
            ("/Sessions/Playing".to_string(), Some(0)),
            ("/Sessions/Playing/Progress".to_string(), Some(10_000)),
            ("/Sessions/Playing/Progress".to_string(), Some(20_000)),
        ],
        "restored entries must deliver in exact Start -> Progress(p1) -> Progress(p2) FIFO order"
    );
}

#[test]
fn stranded_drain_publishes_in_flight_start_for_concurrent_stopped() {
    let _guard = playstate_test_lock();
    let fx = open_scoped_fixture("stranded-in-flight", 503, "srv-sif", "usr-sif");
    let outbox = PlaystateOutbox::new_without_writer_thread(fx.library.clone(), fx.session);
    {
        let mut state = outbox.lock_state();
        state.queued_seq = 1;
        state.pending_writes.push_back(PendingWrite {
            seq: 1,
            scope: fx.scope.clone(),
            kind: OutboxKind::Start,
            entry: entry("item-sif", "ps-sif", "DirectPlay", 0, false),
        });
    }

    let (start_entered_tx, start_entered_rx) = std::sync::mpsc::channel();
    let (allow_start_tx, allow_start_rx) = std::sync::mpsc::channel();
    let start_entered_tx = Arc::new(Mutex::new(Some(start_entered_tx)));
    let allow_start_rx = Arc::new(Mutex::new(allow_start_rx));
    let kinds_on_stopped = Arc::new(Mutex::new(Vec::new()));
    let kinds_hook = Arc::clone(&kinds_on_stopped);
    let (lib_hook, acc_hook) = (Arc::clone(&fx.library), fx.account.clone());
    outbox.set_before_persist_hook(Some(Arc::new(move |kind| match kind {
        OutboxKind::Start => {
            if let Some(tx) = start_entered_tx.lock().expect("tx").take() {
                let _ = tx.send(());
            }
            let _ = allow_start_rx.lock().expect("rx").recv();
        }
        OutboxKind::Stopped => {
            *kinds_hook.lock().expect("kinds") =
                stored_kinds_for_item(&lib_hook, &acc_hook, "item-sif");
        }
        OutboxKind::Progress | OutboxKind::StopEncoding => {}
    })));

    let outbox_drain = Arc::clone(&outbox);
    let drain_thread = thread::spawn(move || outbox_drain.drain_stranded_pending_writes());
    start_entered_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("stranded drain entered Start persistence");
    let in_flight_published = outbox
        .lock_state()
        .in_flight_write
        .as_ref()
        .is_some_and(|w| {
            w.kind == OutboxKind::Start
                && w.entry.item_id == "item-sif"
                && w.start_committed.is_some()
        });

    let (outbox_stop, scope_stop) = (Arc::clone(&outbox), fx.scope);
    let stop_thread = thread::spawn(move || {
        outbox_stop.enqueue_stopped_scoped(
            &scope_stop,
            &entry("item-sif", "ps-sif", "DirectPlay", 50_000, false),
        )
    });
    wait_stopped_admitted(&outbox, &fx.account, "item-sif", "ps-sif");

    let _ = allow_start_tx.send(());
    drain_thread.join().expect("drain_thread");
    let stopped_accepted = stop_thread.join().expect("stop_thread");
    outbox.set_before_persist_hook(None);
    let kinds_before_stopped = kinds_on_stopped.lock().expect("kinds").clone();
    let final_kinds = stored_kinds_for_item(&fx.library, &fx.account, "item-sif");
    outbox.shutdown();

    assert!(
        in_flight_published,
        "stranded drain must publish in_flight_write"
    );
    assert!(stopped_accepted, "concurrent Stopped must persist");
    assert_eq!(kinds_before_stopped, vec!["start".to_string()]);
    assert_eq!(
        final_kinds,
        vec!["start".to_string(), "stopped".to_string()]
    );
}
