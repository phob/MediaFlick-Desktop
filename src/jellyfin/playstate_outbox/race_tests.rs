use std::io::Write;
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::params;
use serde_json::Value;

use super::tests::{SECRET_TOKEN, StubJellyfin, TempDbDir, entry, row_count, save_creds};
use super::{OutboxKind, OutboxRow, PlaystateOutbox};
use crate::app::services::ShellBridge;
use crate::jellyfin::api::ApiError;
use crate::jellyfin::playback_reporter::playstate_test_lock;
use crate::jellyfin::session::Session;
use crate::library::{Library, StoredCredentials};
use crate::preferences::AccountKey;

fn row_ticks(row: &OutboxRow) -> i64 {
    serde_json::from_str::<Value>(&row.payload_json).expect("payload json")["PositionTicks"]
        .as_i64()
        .expect("PositionTicks")
}

#[test]
fn empty_play_session_id_preserves_chronological_order_across_restarts() {
    let library = Arc::new(Library::open_in_memory().expect("open"));
    let session = Arc::new(Session::restore(
        library.clone(),
        Arc::new(ShellBridge::default()),
    ));
    let outbox = PlaystateOutbox::new_manual(library.clone(), session);
    let acc = AccountKey::new("srv-empty", "usr-empty").expect("acc");

    outbox.enqueue_stopped(&acc, &entry("item-x", "", "DirectPlay", 20_000, false));
    outbox.enqueue_start(&acc, &entry("item-x", "", "DirectPlay", 30_000, false));
    outbox.enqueue_stopped(&acc, &entry("item-x", "", "DirectPlay", 40_000, false));
    assert_eq!(row_count(&library), 2);

    let first = outbox
        .next_due_row_for_test(&acc, 1000)
        .expect("due")
        .expect("newer empty-session start must drain before newer stop");
    assert_eq!(first.kind, OutboxKind::Start);
    assert_eq!(row_ticks(&first), 30_000);
    outbox
        .record_outcome_for_test(&acc, first.id, first.revision, first.kind, Ok(()), 1000)
        .expect("ack");

    let second = outbox
        .next_due_row_for_test(&acc, 1001)
        .expect("due")
        .expect("newer empty-session stop must follow start");
    assert_eq!(second.kind, OutboxKind::Stopped);
    assert_eq!(row_ticks(&second), 40_000);
    outbox
        .record_outcome_for_test(&acc, second.id, second.revision, second.kind, Ok(()), 1001)
        .expect("ack");

    outbox.enqueue_start(&acc, &entry("item-y", "", "DirectPlay", 10_000, false));
    outbox.enqueue_stopped(&acc, &entry("item-y", "", "DirectPlay", 20_000, false));
    outbox.enqueue_start(&acc, &entry("item-y", "", "DirectPlay", 30_000, false));
    outbox.enqueue_progress(&acc, &entry("item-y", "", "DirectPlay", 35_000, false));
    outbox.enqueue_stopped(&acc, &entry("item-y", "", "DirectPlay", 40_000, false));

    let next_start = outbox
        .next_due_row_for_test(&acc, 1002)
        .expect("due")
        .expect("item-y latest start");
    assert_eq!(next_start.kind, OutboxKind::Start);
    assert_eq!(row_ticks(&next_start), 30_000);
    outbox
        .record_outcome_for_test(
            &acc,
            next_start.id,
            next_start.revision,
            next_start.kind,
            Ok(()),
            1002,
        )
        .expect("ack");

    let next_stop = outbox
        .next_due_row_for_test(&acc, 1003)
        .expect("due")
        .expect("item-y latest stopped");
    assert_eq!(next_stop.kind, OutboxKind::Stopped);
    assert_eq!(row_ticks(&next_stop), 40_000);
}

fn accept_within(listener: &TcpListener, deadline: Instant) -> Option<std::net::TcpStream> {
    while Instant::now() < deadline {
        match listener.accept() {
            Ok((stream, _)) => return Some(stream),
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => return None,
        }
    }
    None
}

#[test]
fn in_flight_progress_ack_never_deletes_stopped_report() {
    let _guard = playstate_test_lock();
    let tmp = TempDbDir::new("inflight-stop");
    let library = Arc::new(Library::open(&tmp.db_path()).expect("open"));
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.set_nonblocking(true).expect("nonblocking");
    let server_url = format!("http://{}", listener.local_addr().expect("addr"));
    let acc = AccountKey::new("srv-race", "usr-race").expect("acc");
    library
        .save_credentials(&StoredCredentials {
            server_url: Some(server_url),
            user_id: Some(acc.user_id().to_string()),
            user_name: Some("Tester".to_string()),
            server_id: Some(acc.server_id().to_string()),
            device_id: "dev-race".to_string(),
            token: Some(SECRET_TOKEN.to_string()),
        })
        .expect("creds");

    let (seen_tx, seen_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let delivered = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
    let delivered_srv = Arc::clone(&delivered);
    let server = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(5);
        for idx in 0..2 {
            let Some(mut stream) = accept_within(&listener, deadline) else {
                break;
            };
            let _ = stream.set_nonblocking(false);
            let req = crate::jellyfin::playback_reporter::read_test_http_request(&mut stream);
            let parsed: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
            delivered_srv
                .lock()
                .expect("lock")
                .push((req.request_line, parsed));
            if idx == 0 {
                let _ = seen_tx.send(());
                let _ = release_rx.recv_timeout(Duration::from_secs(5));
            }
            let _ = stream.write_all(
                b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
            let _ = stream.flush();
        }
    });

    let session = Arc::new(Session::restore(
        library.clone(),
        Arc::new(ShellBridge::default()),
    ));
    let outbox = PlaystateOutbox::new(library.clone(), session);
    assert!(outbox.enqueue_progress(&acc, &entry("item-r", "ps-r", "DirectPlay", 100_000, false)));
    seen_rx
        .recv_timeout(Duration::from_secs(3))
        .expect("progress reached server");
    assert!(outbox.enqueue_stopped(&acc, &entry("item-r", "ps-r", "DirectPlay", 250_000, false)));
    release_tx.send(()).expect("release");

    assert!(outbox.flush_active(Duration::from_secs(5)));
    outbox.shutdown();
    server.join().expect("server");

    let entries = delivered.lock().expect("lock");
    assert_eq!(
        entries.len(),
        2,
        "both progress and stopped must be delivered"
    );
    assert!(entries[1].0.starts_with("POST /Sessions/Playing/Stopped"));
    assert_eq!(entries[1].1["PositionTicks"], 250_000);
    assert_eq!(row_count(&library), 0);
}

#[test]
fn immediate_transaction_prevents_read_to_write_upgrade_busy_snapshot() {
    let tmp = TempDbDir::new("immediate-tx");
    let library = Arc::new(Library::open(&tmp.db_path()).expect("open"));
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let library_a = Arc::clone(&library);
    let thread_a = thread::spawn(move || {
        library_a
            .with_immediate_transaction(|tx| {
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM playstate_outbox)",
                    [],
                    |row| row.get(0),
                )?;
                assert!(!exists);
                started_tx.send(()).expect("signal");
                thread::sleep(Duration::from_millis(80));
                tx.execute(
                    "INSERT INTO playstate_outbox (
                        server_id, user_id, item_id, play_session_id, kind,
                        position_ticks, is_paused, failed, play_method, device_id,
                        payload_json, attempts, next_retry_at, revision, created_at, updated_at
                     ) VALUES ('s1', 'u1', 'item-a', 'ps-a', 'start', 100, 0, 0, 'DirectPlay', 'd1', '{}', 0, 0, 0, 1, 1)",
                    [],
                )?;
                Ok(())
            })
            .expect("immediate tx insert")
    });
    let library_b = Arc::clone(&library);
    let thread_b = thread::spawn(move || {
        started_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("started");
        library_b
            .with_connection(|conn| {
                conn.execute(
                    "INSERT INTO playstate_outbox (
                        server_id, user_id, item_id, play_session_id, kind,
                        position_ticks, is_paused, failed, play_method, device_id,
                        payload_json, attempts, next_retry_at, revision, created_at, updated_at
                     ) VALUES ('s1', 'u1', 'item-b', 'ps-b', 'stopped', 200, 0, 0, 'DirectPlay', 'd1', '{}', 0, 0, 0, 1, 1)",
                    [],
                )
            })
            .expect("concurrent writer insert")
    });
    thread_a.join().expect("thread a");
    thread_b.join().expect("thread b");
    assert_eq!(row_count(&library), 2);
}

#[test]
fn enqueue_start_and_progress_survive_concurrent_wal_writes() {
    let tmp = TempDbDir::new("wal-enqueue");
    let library = Arc::new(Library::open(&tmp.db_path()).expect("open"));
    let session = Arc::new(Session::restore(
        library.clone(),
        Arc::new(ShellBridge::default()),
    ));
    let outbox = PlaystateOutbox::new_manual(library.clone(), session);
    let acc = AccountKey::new("srv-wal", "usr-wal").expect("acc");
    let stop = Arc::new(AtomicBool::new(false));
    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    let stop_w = Arc::clone(&stop);
    let library_w = Arc::clone(&library);
    let writer = thread::spawn(move || {
        let mut seq: i64 = 0;
        let _ = ready_tx.send(());
        while !stop_w.load(Ordering::Relaxed) {
            seq += 1;
            let _ = library_w.with_connection(|conn| {
                conn.execute(
                    "INSERT INTO playstate_outbox (
                        server_id, user_id, item_id, play_session_id, kind,
                        position_ticks, is_paused, failed, play_method, device_id,
                        payload_json, attempts, next_retry_at, revision, created_at, updated_at
                     ) VALUES ('srv-bg', 'usr-bg', 'item-bg', 'ps-bg', 'progress', ?1, 0, 0, 'DirectPlay', 'd1', '{}', 0, 0, 0, 1, ?1)
                     ON CONFLICT (server_id, user_id, item_id, play_session_id, kind)
                     DO UPDATE SET position_ticks = excluded.position_ticks, updated_at = excluded.updated_at",
                    params![seq],
                )
            });
        }
    });
    ready_rx
        .recv_timeout(Duration::from_secs(3))
        .expect("ready");
    let mut start_failures = 0;
    let mut progress_failures = 0;
    for i in 0..200 {
        let ps = format!("ps-{i}");
        if !outbox.enqueue_start(&acc, &entry("item-c", &ps, "DirectPlay", 10_000, false)) {
            start_failures += 1;
        }
        if !outbox.enqueue_progress(&acc, &entry("item-c", &ps, "DirectPlay", 20_000, false)) {
            progress_failures += 1;
        }
    }
    stop.store(true, Ordering::Relaxed);
    writer.join().expect("writer");
    assert_eq!(start_failures, 0, "start drops under concurrent WAL writes");
    assert_eq!(
        progress_failures, 0,
        "progress drops under concurrent WAL writes"
    );
}

#[test]
fn late_playback_stop_after_account_deletion_never_enqueues_outbox_row() {
    let _guard = playstate_test_lock();
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let server_url = format!("http://{}", listener.local_addr().expect("addr"));
    drop(listener);

    let env = crate::app::services::test_support::TestServices::signed_in(&server_url);
    let scope = env.services.session.scope().expect("scope");
    let mut request = crate::playback::PlaybackRequest::new(format!(
        "{server_url}/Videos/item-del/stream?api_key=token"
    ));
    request.item_id = Some("item-del".to_string());
    request.play_session_id = Some("ps-del".to_string());
    request.play_method = Some("DirectPlay".to_string());
    request.device_id = Some("dev-del".to_string());
    request.headers = vec![crate::playback::HttpHeader {
        name: "X-Emby-Token".to_string(),
        value: "token".to_string(),
    }];
    request.session_scope = Some(scope.clone());
    request.playstate_outbox = Some(Arc::clone(&env.services.playstate_outbox));

    let reporter =
        crate::jellyfin::playback_reporter::PlaybackReporter::from_launch(&request).expect("rep");
    reporter.report_start(&crate::playback::ReportingState::default());

    crate::app::services::delete_local_account_data(&env.services)
        .expect("delete local account data");

    reporter.report_progress(&crate::playback::ReportingState {
        position_ticks: 50_000,
        ..Default::default()
    });
    reporter.report_stopped(
        &crate::playback::ReportingState {
            position_ticks: 60_000,
            ..Default::default()
        },
        false,
    );
    assert!(!env.services.playstate_outbox.enqueue_stopped_scoped(
        &scope,
        &entry("item-del", "ps-del-2", "DirectPlay", 70_000, false),
    ));

    env.services.playstate_outbox.shutdown();
    assert_eq!(row_count(&env.services.library), 0);
}

type RecordedStops = Arc<Mutex<Vec<(Option<String>, String)>>>;
type HoldGate = (std::sync::mpsc::Sender<()>, Arc<(Mutex<bool>, Condvar)>);

struct MockAuthPlaystateServer {
    url: String,
    stop: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
    stops: RecordedStops,
}

impl MockAuthPlaystateServer {
    fn start(hold_old_token_401: Option<HoldGate>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.set_nonblocking(true).expect("nonblocking");
        let url = format!("http://{}", listener.local_addr().expect("addr"));
        let stop = Arc::new(AtomicBool::new(false));
        let stops = Arc::new(Mutex::new(Vec::new()));
        let stop_srv = Arc::clone(&stop);
        let stops_srv = Arc::clone(&stops);
        let hold = hold_old_token_401.map(|(tx, gate)| (Arc::new(Mutex::new(Some(tx))), gate));
        let handle = thread::spawn(move || {
            let mut conns = Vec::new();
            while !stop_srv.load(Ordering::Relaxed) {
                let Some(mut stream) =
                    accept_within(&listener, Instant::now() + Duration::from_millis(50))
                else {
                    continue;
                };
                let stops_conn = Arc::clone(&stops_srv);
                let hold_conn = hold.clone();
                conns.push(thread::spawn(move || {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let req = crate::jellyfin::playback_reporter::read_test_http_request(&mut stream);
                    let (status, body) = if req.request_line.starts_with("GET /System/Info/Public") {
                        (
                            "200 OK",
                            r#"{"Version":"10.11.0","ServerName":"Test","Id":"server"}"#,
                        )
                    } else if req.request_line.starts_with("POST /Users/AuthenticateByName") {
                        (
                            "200 OK",
                            r#"{"AccessToken":"fresh-token","ServerId":"server","User":{"Id":"user","Name":"Tester"}}"#,
                        )
                    } else if req.request_line.starts_with("POST /Sessions/Playing/Stopped") {
                        stops_conn
                            .lock()
                            .expect("lock")
                            .push((req.token.clone(), req.body.clone()));
                        if req.body.contains("\"item-403\"") {
                            ("403 Forbidden", "")
                        } else if let Some((tx_slot, gate)) = hold_conn
                            && req.token.as_deref() == Some("token")
                        {
                            if let Some(tx) = tx_slot.lock().expect("tx").take() {
                                let _ = tx.send(());
                            }
                            let (lock, cvar) = &*gate;
                            let mut guard = lock.lock().expect("gate");
                            let deadline = Instant::now() + Duration::from_secs(5);
                            while !*guard {
                                let rem = deadline.saturating_duration_since(Instant::now());
                                if rem.is_zero() {
                                    break;
                                }
                                let (next, _) = cvar.wait_timeout(guard, rem).expect("wait");
                                guard = next;
                            }
                            drop(guard);
                            ("401 Unauthorized", "")
                        } else if req.body.contains("\"item-401\"") {
                            ("401 Unauthorized", "")
                        } else {
                            ("204 No Content", "")
                        }
                    } else {
                        ("204 No Content", "")
                    };
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                }));
            }
            for conn in conns {
                let _ = conn.join();
            }
        });
        Self {
            url,
            stop,
            handle: Some(handle),
            stops,
        }
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for MockAuthPlaystateServer {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[test]
fn token_expiry_preserves_stopped_report_and_drains_after_reauth() {
    let _guard = playstate_test_lock();
    let mut server = MockAuthPlaystateServer::start(None);
    let env = crate::app::services::test_support::TestServices::signed_in(&server.url);
    let old_scope = env.services.session.scope().expect("scope");

    let mut request = crate::playback::PlaybackRequest::new(format!(
        "{}/Videos/item-exp/stream?api_key=token",
        server.url
    ));
    request.item_id = Some("item-exp".to_string());
    request.play_session_id = Some("ps-exp".to_string());
    request.play_method = Some("DirectPlay".to_string());
    request.device_id = Some("dev-exp".to_string());
    request.headers = vec![crate::playback::HttpHeader {
        name: "X-Emby-Token".to_string(),
        value: "token".to_string(),
    }];
    request.session_scope = Some(old_scope.clone());
    request.playstate_outbox = Some(Arc::clone(&env.services.playstate_outbox));

    let reporter =
        crate::jellyfin::playback_reporter::PlaybackReporter::from_launch(&request).expect("rep");
    env.services
        .session
        .note_scoped_error(&old_scope, &ApiError::Unauthorized);

    reporter.report_progress(&crate::playback::ReportingState {
        position_ticks: 80_000,
        ..Default::default()
    });
    reporter.report_stopped(
        &crate::playback::ReportingState {
            position_ticks: 95_000,
            ..Default::default()
        },
        false,
    );
    assert_eq!(row_count(&env.services.library), 1);

    env.services
        .session
        .login(&server.url, "Tester", "pass")
        .expect("re-login");
    env.services
        .playstate_outbox
        .wake_account(old_scope.account());
    assert!(
        env.services
            .playstate_outbox
            .flush_active(Duration::from_secs(5))
    );

    env.services.playstate_outbox.shutdown();
    server.shutdown();

    assert_eq!(row_count(&env.services.library), 0);
    let stops = server.stops.lock().expect("stops");
    assert_eq!(stops.len(), 1);
    assert_eq!(stops[0].0.as_deref(), Some("fresh-token"));
    let body: Value = serde_json::from_str(&stops[0].1).expect("body json");
    drop(stops);
    assert_eq!(body["PositionTicks"], 95_000);
}

#[test]
fn stale_401_from_old_token_does_not_pause_outbox_after_reauth() {
    let _guard = playstate_test_lock();
    let (in_flight_tx, in_flight_rx) = std::sync::mpsc::channel();
    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let mut server = MockAuthPlaystateServer::start(Some((in_flight_tx, Arc::clone(&gate))));

    let env = crate::app::services::test_support::TestServices::signed_in(&server.url);
    let scope1 = env.services.session.scope().expect("scope");

    assert!(env.services.playstate_outbox.enqueue_stopped_scoped(
        &scope1,
        &entry("item-s401", "ps-s401", "DirectPlay", 120_000, false),
    ));

    in_flight_rx
        .recv_timeout(Duration::from_secs(3))
        .expect("old request reached server");

    env.services
        .session
        .login(&server.url, "Tester", "pass")
        .expect("re-login");
    env.services.playstate_outbox.wake_account(scope1.account());

    {
        let mut released = gate.0.lock().expect("lock");
        *released = true;
        drop(released);
        gate.1.notify_all();
    }

    assert!(
        env.services
            .playstate_outbox
            .flush_active(Duration::from_secs(5))
    );

    env.services.playstate_outbox.shutdown();
    server.shutdown();

    assert_eq!(row_count(&env.services.library), 0);
    let stops = server.stops.lock().expect("stops");
    assert_eq!(stops.len(), 2);
    assert_eq!(stops[0].0.as_deref(), Some("token"));
    assert_eq!(stops[1].0.as_deref(), Some("fresh-token"));
    drop(stops);
}

#[test]
fn current_token_401_expires_session_while_403_does_not() {
    let _guard = playstate_test_lock();
    let mut server = MockAuthPlaystateServer::start(None);
    let env = crate::app::services::test_support::TestServices::signed_in(&server.url);
    let scope = env.services.session.scope().expect("scope");

    assert!(env.services.playstate_outbox.enqueue_stopped_scoped(
        &scope,
        &entry("item-403", "ps-403", "DirectPlay", 10_000, false),
    ));
    assert!(
        env.services
            .playstate_outbox
            .flush_active(Duration::from_secs(5))
    );
    assert_eq!(row_count(&env.services.library), 0);
    assert!(!env.services.session.status().expired);

    assert!(env.services.playstate_outbox.enqueue_stopped_scoped(
        &scope,
        &entry("item-401", "ps-401", "DirectPlay", 20_000, false),
    ));
    let deadline = Instant::now() + Duration::from_secs(3);
    while !env.services.session.status().expired && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(25));
    }

    let expired = env.services.session.status().expired;
    env.services.playstate_outbox.shutdown();
    server.shutdown();

    assert!(expired);
    assert_eq!(row_count(&env.services.library), 1);
}

#[test]
fn startup_with_pending_deletion_never_replays_queued_playstate() {
    let _guard = playstate_test_lock();
    let mut server = MockAuthPlaystateServer::start(None);
    let tmp = TempDbDir::new("startup-pending-del");
    let library = Arc::new(Library::open(&tmp.db_path()).expect("open"));
    let acc = AccountKey::new("server", "user").expect("acc");
    library
        .save_credentials(&StoredCredentials {
            server_url: Some(server.url.clone()),
            user_id: Some(acc.user_id().to_string()),
            user_name: Some("Tester".to_string()),
            server_id: Some(acc.server_id().to_string()),
            device_id: "dev-del".to_string(),
            token: Some("token".to_string()),
        })
        .expect("creds");

    let seed_session = Arc::new(Session::restore(
        library.clone(),
        Arc::new(ShellBridge::default()),
    ));
    let seed_scope = seed_session.scope().expect("seed scope");
    let seed_outbox = PlaystateOutbox::new_manual(library.clone(), seed_session);
    assert!(seed_outbox.enqueue_stopped_scoped(
        &seed_scope,
        &entry("item-pend", "ps-pend", "DirectPlay", 50_000, false),
    ));
    assert_eq!(row_count(&library), 1);

    let deletions_path = tmp.db_path().with_file_name("pending-deletions.json");
    let pending_deletions =
        crate::preferences::PendingDeletionService::open(deletions_path).expect("deletions");
    pending_deletions
        .begin(crate::preferences::PendingDeletion {
            account: acc,
            artwork_ids: Vec::new(),
        })
        .expect("begin deletion");

    let session = Arc::new(Session::restore(
        library.clone(),
        Arc::new(ShellBridge::default()),
    ));
    crate::app::services::mark_pending_deletions_on_session(&session, &pending_deletions);
    let outbox = PlaystateOutbox::new(library.clone(), session.clone());
    if let Ok(scope) = session.scope() {
        outbox.wake_account(scope.account());
    }
    thread::sleep(Duration::from_millis(250));
    let _ = outbox.flush_active(Duration::from_secs(2));

    outbox.shutdown();
    server.shutdown();

    let stops = server.stops.lock().expect("stops");
    let count = stops.len();
    drop(stops);
    assert_eq!(count, 0);
    assert_eq!(row_count(&library), 1);
}

#[test]
fn async_writer_preserves_start_queued_before_stopped_and_rejects_late_progress() {
    let _guard = playstate_test_lock();
    let dir = TempDbDir::new("start-before-stop");
    let stub = StubJellyfin::start_on_port(0, 204);
    let acc = AccountKey::new("srv-sbs", "usr-sbs").expect("acc");
    let library = Arc::new(Library::open(&dir.db_path()).expect("open"));
    save_creds(
        &library,
        &stub.base_url(),
        acc.server_id(),
        acc.user_id(),
        SECRET_TOKEN,
    );
    let session = Arc::new(Session::restore(
        library.clone(),
        Arc::new(ShellBridge::default()),
    ));
    let scope = session.scope().expect("scope");
    let outbox = PlaystateOutbox::new(library.clone(), session);

    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let db_for_blocker = library;
    let blocker = std::thread::spawn(move || {
        db_for_blocker
            .with_immediate_transaction(|_tx| {
                let _ = locked_tx.send(());
                let _ = release_rx.recv();
                Ok(())
            })
            .expect("hold write tx");
    });
    locked_rx.recv().expect("tx locked");

    assert!(outbox.enqueue_start_scoped(&scope, &entry("item-1", "ps-1", "DirectPlay", 0, false)));
    assert!(outbox.enqueue_progress_scoped(
        &scope,
        &entry("item-1", "ps-1", "DirectPlay", 10_000, false)
    ));
    let outbox_stop = Arc::clone(&outbox);
    let scope_stop = scope.clone();
    let stop_thread = thread::spawn(move || {
        assert!(outbox_stop.enqueue_stopped_scoped(
            &scope_stop,
            &entry("item-1", "ps-1", "DirectPlay", 20_000, false)
        ));
    });
    let admit_deadline = Instant::now() + Duration::from_secs(2);
    while outbox.enqueue_progress_scoped(
        &scope,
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
    let paths: Vec<String> = stub.received().into_iter().map(|r| r.path).collect();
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
        let library = Arc::new(Library::open_in_memory().expect("open"));
        let session = Arc::new(Session::restore(
            library.clone(),
            Arc::new(ShellBridge::default()),
        ));
        let outbox = PlaystateOutbox::new_manual(library.clone(), session);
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
            let expected_id: i64 = library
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
        proptest::prop_assert_eq!(row_count(&library), 0);
    }
}

#[test]
fn dropping_outbox_without_shutdown_exits_writer_and_unregisters_from_flush_registered() {
    let _guard = playstate_test_lock();
    let dir = TempDbDir::new("drop-no-shutdown");
    let library = Arc::new(Library::open(&dir.db_path()).expect("open"));
    let session = Arc::new(Session::restore(
        library.clone(),
        Arc::new(ShellBridge::default()),
    ));
    let outbox = PlaystateOutbox::new(library, session);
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
    let dir = TempDbDir::new("stopped-durable");
    let stub = StubJellyfin::start_on_port(0, 503);
    let acc = AccountKey::new("srv-dur", "usr-dur").expect("acc");
    let library = Arc::new(Library::open(&dir.db_path()).expect("open"));
    save_creds(
        &library,
        &stub.base_url(),
        acc.server_id(),
        acc.user_id(),
        SECRET_TOKEN,
    );
    let session = Arc::new(Session::restore(
        library.clone(),
        Arc::new(ShellBridge::default()),
    ));
    let scope = session.scope().expect("scope");
    let outbox = PlaystateOutbox::new(library.clone(), session);

    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let db_for_blocker = library.clone();
    let blocker = thread::spawn(move || {
        db_for_blocker
            .with_immediate_transaction(|_tx| {
                let _ = locked_tx.send(());
                let _ = release_rx.recv();
                Ok(())
            })
            .expect("hold write tx");
    });
    locked_rx.recv().expect("tx locked");

    let outbox_bg = Arc::clone(&outbox);
    let scope_bg = scope;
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
    assert_eq!(row_count(&library), 1);
    outbox.shutdown();
}
