use super::IpcCommandFailure;
use super::test_server::{COMMAND_CONNECTION, FakeMpv};
use serde_json::json;
use std::time::Duration;

#[test]
fn one_persistent_writer_carries_every_command_and_matches_replies_by_id() {
    let fake = FakeMpv::start(|command| {
        let id = command["request_id"].clone();
        match command["command"][0].as_str() {
            Some("first") => vec![
                json!({ "event": "property-change", "name": "pause", "data": true }),
                json!({ "request_id": 999_999, "error": "success" }),
                json!({ "request_id": id, "error": "success" }),
            ],
            Some("rejected") => {
                vec![json!({ "request_id": id, "error": "property unavailable" })]
            }
            Some("late") => Vec::new(),
            Some("after-async") => vec![
                json!({ "request_id": 4, "error": "success" }),
                json!({ "request_id": id, "error": "success" }),
            ],
            _ => vec![json!({ "request_id": id, "error": "success" })],
        }
    });
    let (worker, events) = fake.connect();
    let send = |name: &str, id: i64| {
        worker.send_with_timeout(
            json!({ "command": [name], "request_id": id }),
            Duration::from_secs(5),
        )
    };

    assert!(send("first", 1).is_ok());
    assert!(matches!(
        send("rejected", 2),
        Err(IpcCommandFailure::Rejected(_))
    ));
    assert!(
        send("after-rejection", 3).is_ok(),
        "a rejection keeps the writer"
    );
    assert!(worker.is_writer_alive());
    for expected in ["first", "rejected", "after-rejection"] {
        assert_eq!(
            fake.next_command_on(COMMAND_CONNECTION)["command"][0],
            expected
        );
    }

    let asynchronous = worker.send_with_timeout(
        json!({ "command": ["late"], "request_id": 4, "async": true }),
        Duration::from_secs(5),
    );
    assert!(asynchronous.is_ok());
    assert!(send("after-async", 5).is_ok());
    for expected in ["late", "after-async"] {
        assert_eq!(
            fake.next_command_on(COMMAND_CONNECTION)["command"][0],
            expected
        );
    }

    fake.send_event(&json!({ "event": "file-loaded" }));
    let event = events
        .recv_timeout(Duration::from_secs(5))
        .expect("event through the reader connection");
    assert_eq!(event.name, "file-loaded");
    fake.finish(worker);
}

#[test]
fn a_command_reply_slower_than_the_event_poll_is_accepted_within_its_deadline() {
    let fake = FakeMpv::start(|command| {
        std::thread::sleep(Duration::from_millis(2_500));
        vec![json!({ "request_id": command["request_id"].clone(), "error": "success" })]
    });
    let (worker, _events) = fake.connect();

    let reply = worker.send_with_timeout(
        json!({ "command": ["sub-add", "https://example.test/sub.srt", "select"], "request_id": 1 }),
        Duration::from_secs(10),
    );

    assert!(
        reply.is_ok(),
        "{:?}",
        reply.err().map(|error| error.to_string())
    );
    assert!(worker.is_writer_alive());
    fake.finish(worker);
}

#[test]
fn disconnect_returns_promptly_while_server_keeps_streams_open() {
    let fake = FakeMpv::start(|command| {
        std::thread::sleep(Duration::from_millis(200));
        vec![json!({ "request_id": command["request_id"].clone(), "error": "success" })]
    });
    let (worker, _events) = fake.connect();
    let timed_out = worker.send_with_timeout(
        json!({ "command": ["get_property", "chapter-list"], "request_id": 1 }),
        Duration::from_millis(20),
    );
    assert!(matches!(timed_out, Err(IpcCommandFailure::Transport(_))));
    assert!(!worker.is_writer_alive());

    let started = std::time::Instant::now();
    worker.disconnect();
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "disconnect blocked for {:?}",
        started.elapsed()
    );
    fake.stop();
}

#[test]
fn shutdown_returns_promptly_while_server_keeps_streams_open() {
    let fake = FakeMpv::start(|command| {
        vec![json!({ "request_id": command["request_id"].clone(), "error": "success" })]
    });
    let (worker, events) = fake.connect();
    let ready = worker.send_with_timeout(
        json!({ "command": ["get_property", "pause"], "request_id": 1 }),
        Duration::from_secs(5),
    );
    assert!(ready.is_ok(), "command connection not ready: {ready:?}");
    fake.send_event(&json!({ "event": "file-loaded" }));
    let event = events
        .recv_timeout(Duration::from_secs(5))
        .expect("event through the reader connection");
    assert_eq!(event.name, "file-loaded");

    let started = std::time::Instant::now();
    worker.shutdown();
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "shutdown blocked for {:?}",
        started.elapsed()
    );
    let recv_after = events.try_recv();
    assert!(
        matches!(recv_after, Err(std::sync::mpsc::TryRecvError::Disconnected)),
        "expected reader channel disconnected after shutdown, got {recv_after:?}"
    );
    fake.stop();
}

#[test]
fn disconnect_stops_reader_thread_while_server_keeps_streams_open() {
    let fake = FakeMpv::start(|command| {
        vec![json!({ "request_id": command["request_id"].clone(), "error": "success" })]
    });
    let (worker, events) = fake.connect();
    let ready = worker.send_with_timeout(
        json!({ "command": ["get_property", "pause"], "request_id": 1 }),
        Duration::from_secs(5),
    );
    assert!(ready.is_ok(), "command connection not ready: {ready:?}");
    fake.send_event(&json!({ "event": "file-loaded" }));
    let event = events
        .recv_timeout(Duration::from_secs(5))
        .expect("event through the reader connection");
    assert_eq!(event.name, "file-loaded");

    let started = std::time::Instant::now();
    worker.disconnect();
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "disconnect blocked for {:?}",
        started.elapsed()
    );
    let recv_after = events.try_recv();
    assert!(
        matches!(recv_after, Err(std::sync::mpsc::TryRecvError::Disconnected)),
        "expected reader channel disconnected after disconnect, got {recv_after:?}"
    );
    fake.stop();
}

#[test]
fn cancel_until_done_retries_when_first_cancel_precedes_blocking_io() {
    use std::sync::{Arc, Condvar, Mutex, mpsc};

    struct CancelState {
        in_blocking_io: bool,
        cancelled: bool,
        calls: usize,
    }

    let shared = Arc::new((
        Mutex::new(CancelState {
            in_blocking_io: false,
            cancelled: false,
            calls: 0,
        }),
        Condvar::new(),
    ));
    let (done_tx, done_rx) = mpsc::channel();
    let (first_cancel_tx, first_cancel_rx) = mpsc::channel();

    let worker_shared = Arc::clone(&shared);
    let worker = std::thread::spawn(move || {
        let _done = super::DoneGuard(done_tx);
        first_cancel_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("first cancel observed before entering blocking IO");
        let (lock, cvar) = &*worker_shared;
        let mut state = lock.lock().expect("lock cancel state");
        state.in_blocking_io = true;
        while !state.cancelled {
            let (next, wait) = cvar
                .wait_timeout(state, Duration::from_secs(5))
                .expect("wait for retry cancel");
            state = next;
            if wait.timed_out() {
                break;
            }
        }
        drop(state);
    });

    let cancel_shared = Arc::clone(&shared);
    let (joined_tx, joined_rx) = mpsc::channel();
    let joiner = std::thread::spawn(move || {
        super::cancel_until_done(worker, &done_rx, || {
            let (lock, cvar) = &*cancel_shared;
            let mut state = lock.lock().expect("lock cancel state");
            state.calls += 1;
            let is_first = state.calls == 1;
            let should_notify = !is_first && state.in_blocking_io;
            if should_notify {
                state.cancelled = true;
            }
            drop(state);
            if is_first {
                let _ = first_cancel_tx.send(());
            } else if should_notify {
                cvar.notify_all();
            }
        });
        let _ = joined_tx.send(());
    });

    let result = joined_rx.recv_timeout(Duration::from_secs(2));
    if result.is_err() {
        let (lock, cvar) = &*shared;
        let mut state = lock.lock().expect("unlock stalled worker");
        state.cancelled = true;
        drop(state);
        cvar.notify_all();
    }
    let _ = joiner.join();
    assert!(
        result.is_ok(),
        "cancel_until_done stalled when first cancel preceded blocking IO"
    );
    let calls = shared.0.lock().expect("read cancel count").calls;
    assert!(
        calls >= 2,
        "expected retry cancel after first missed blocking IO, got {calls} call(s)"
    );
}

#[cfg(unix)]
#[test]
fn unix_ipc_path_stays_under_sun_len_for_long_temp_dirs_and_preserves_short_dirs() {
    let short_dir = std::path::PathBuf::from("/tmp/mf-short");
    let short_path = super::build_unix_ipc_path(&short_dir, 42, 123_456, 7);
    assert!(
        short_path.starts_with("/tmp/mf-short/"),
        "expected short path to stay in preferred_dir, got {short_path}"
    );
    assert!(
        short_path.len() < 96,
        "short path too long: {}",
        short_path.len()
    );

    let long_segment = "a".repeat(85);
    let long_dir = std::path::PathBuf::from(format!("/tmp/{long_segment}"));
    let bounded = super::build_unix_ipc_path(&long_dir, 999_999, u128::MAX / 2, 12345);
    assert!(
        bounded.len() < 96,
        "IPC socket path {} bytes exceeds 96-byte SUN_LEN margin: {bounded}",
        bounded.len()
    );
    assert!(
        bounded.starts_with("/tmp/"),
        "expected /tmp fallback for long dir, got {bounded}"
    );

    let listener = std::os::unix::net::UnixListener::bind(&bounded)
        .expect("bind UnixListener on bounded IPC socket path");
    drop(listener);
    super::cleanup_ipc_path(&bounded);
    assert!(!std::path::Path::new(&bounded).exists());
}

#[test]
fn send_batch_pipelines_commands_on_single_persistent_writer() {
    let fake = FakeMpv::start(|command| {
        let id = command["request_id"].clone();
        match command["command"][0].as_str() {
            Some("reject") => vec![json!({ "request_id": id, "error": "property unavailable" })],
            _ => vec![json!({ "request_id": id, "error": "success", "data": id })],
        }
    });
    let (worker, _events) = fake.connect();
    let results = worker
        .send_batch_with_timeout(
            vec![
                json!({ "command": ["first"], "request_id": 10 }),
                json!({ "command": ["reject"], "request_id": 11 }),
                json!({ "command": ["third"], "request_id": 12 }),
            ],
            Duration::from_secs(5),
        )
        .expect("batch transport succeeds");
    assert_eq!(results.len(), 3);
    assert_eq!(results[0].as_ref().expect("first ok"), &json!(10));
    assert!(matches!(results[1], Err(IpcCommandFailure::Rejected(_))));
    assert_eq!(results[2].as_ref().expect("third ok"), &json!(12));
    assert!(worker.is_writer_alive());
    for expected in ["first", "reject", "third"] {
        assert_eq!(
            fake.next_command_on(COMMAND_CONNECTION)["command"][0],
            expected
        );
    }
    fake.finish(worker);
}

#[test]
fn send_batch_rejects_duplicate_request_ids_without_hanging() {
    let fake = FakeMpv::start(|command| {
        let id = command["request_id"].clone();
        vec![json!({ "request_id": id, "error": "success", "data": id })]
    });
    let (worker, _events) = fake.connect();
    let result = worker.send_batch_with_timeout(
        vec![
            json!({ "command": ["first"], "request_id": 42 }),
            json!({ "command": ["second"], "request_id": 42 }),
        ],
        Duration::from_millis(200),
    );
    match result {
        Err(IpcCommandFailure::Rejected(err)) => {
            assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);
        }
        other => panic!("expected Rejected(InvalidInput) for duplicate request_id, got {other:?}"),
    }
    assert!(
        worker.is_writer_alive(),
        "rejected batch must keep persistent writer alive"
    );
    let follow_up = worker
        .send_with_timeout(
            json!({ "command": ["ping"], "request_id": 43 }),
            Duration::from_secs(2),
        )
        .expect("subsequent command succeeds on same persistent writer");
    assert_eq!(follow_up, json!(43));
    fake.finish(worker);
}
