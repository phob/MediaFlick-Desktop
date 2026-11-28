use std::io::Write;
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::tests::{SECRET_TOKEN, TempDbDir, entry, row_count};
use super::{OutboxKind, OutboxRow, PlaystateOutbox};
use crate::app::services::ShellBridge;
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
