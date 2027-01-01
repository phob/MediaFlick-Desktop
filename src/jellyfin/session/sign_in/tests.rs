use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};

use super::find_server;
use crate::jellyfin::api::{ApiError, JellyfinClient};
use crate::jellyfin::session::Session;
use crate::library::Library;

const TLS_HANDSHAKE: u8 = 0x16;
const TLS: &str = "TLS handshake";
const PASSWORD: &str = "correct horse";
const INFO: &str = r#"{"ServerName":"Home","Version":"12.0.0","Id":"server"}"#;
const SIGNED_IN: &str = r#"{"AccessToken":"tok","ServerId":"server","User":{"Id":"uid","Name":"alice","Policy":{"EnableAllFolders":true}}}"#;

struct Reply {
    status: &'static str,
    location: Option<&'static str>,
    body: &'static str,
}

fn ok(body: &'static str) -> Reply {
    Reply {
        status: "200 OK",
        location: None,
        body,
    }
}

fn redirect(status: &'static str) -> Reply {
    Reply {
        status,
        location: Some("/elsewhere"),
        body: "",
    }
}

fn redirect_to_jellyfin(request: &str) -> Reply {
    if request.contains("/elsewhere") {
        ok(INFO)
    } else {
        redirect("301 Moved Permanently")
    }
}

struct PlainServer {
    host: String,
    seen: Arc<Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}

impl PlainServer {
    fn start(answer: impl Fn(&str) -> Reply + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.set_nonblocking(true).expect("nonblocking");
        let host = listener.local_addr().expect("address").to_string();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let worker = thread::spawn({
            let (seen, stop) = (Arc::clone(&seen), Arc::clone(&stop));
            move || {
                while !stop.load(Ordering::Relaxed) {
                    let Ok((mut stream, _)) = listener.accept() else {
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    };
                    stream.set_nonblocking(false).expect("blocking");
                    let request = read_request(&mut stream);
                    seen.lock().expect("seen").push(request.clone());
                    if request == TLS {
                        continue;
                    }
                    let reply = answer(&request);
                    let location = reply
                        .location
                        .map(|target| format!("Location: {target}\r\n"))
                        .unwrap_or_default();
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {}\r\n{location}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        reply.status,
                        reply.body.len(),
                        reply.body
                    );
                }
            }
        });
        Self {
            host,
            seen,
            stop,
            worker: Some(worker),
        }
    }

    fn jellyfin() -> Self {
        Self::start(|request| {
            if request.starts_with("POST /Users/AuthenticateByName") {
                ok(SIGNED_IN)
            } else if request.starts_with("GET /System/Info/Public") {
                ok(INFO)
            } else {
                ok("false")
            }
        })
    }

    fn url(&self) -> String {
        format!("http://{}", self.host)
    }

    fn seen(&self) -> Vec<String> {
        self.seen.lock().expect("seen").clone()
    }
}

impl Drop for PlainServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn read_request(stream: &mut TcpStream) -> String {
    let mut first = [0];
    if stream.peek(&mut first).unwrap_or(0) == 1 && first[0] == TLS_HANDSHAKE {
        return TLS.to_string();
    }
    let mut reader = BufReader::new(stream);
    let mut request = String::new();
    reader.read_line(&mut request).expect("request line");
    let mut length = 0;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).expect("header") == 0 || line == "\r\n" {
            break;
        }
        if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = value.trim().parse().expect("content length");
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).expect("body");
    request.push_str(&String::from_utf8_lossy(&body));
    request
}

fn session() -> Session {
    Session::restore(
        Arc::new(Library::open_in_memory().expect("library")),
        Arc::default(),
    )
}

fn assert_stopped_at_redirect<T>(result: Result<T, ApiError>, seen: &[String]) {
    let error = result.err().expect("a redirect stops the sign-in");
    assert!(error.to_string().contains("redirects"), "{error}");
    assert!(
        !seen.iter().any(|request| request.contains("/elsewhere")),
        "{seen:?}"
    );
}

#[test]
fn an_address_without_a_scheme_is_tried_over_https_before_http() {
    let server = PlainServer::jellyfin();
    let found = session().connect(&server.host, None).expect("connect");

    let seen = server.seen();
    assert_eq!(seen[0], TLS);
    assert!(seen[1].starts_with("GET /System/Info/Public"), "{seen:?}");
    assert_eq!(found.server_url, server.url());
}

#[test]
fn a_password_for_an_address_without_a_scheme_never_goes_over_http() {
    let server = PlainServer::jellyfin();
    let result = session().login(&server.host, "alice", PASSWORD);

    assert!(matches!(result, Err(ApiError::Transport(_))), "{result:?}");
    let seen = server.seen();
    assert!(seen.iter().all(|request| request == TLS), "{seen:?}");
}

#[test]
fn an_explicit_http_address_still_signs_in() {
    let server = PlainServer::jellyfin();
    let session = session();
    session
        .login(&server.url(), "alice", PASSWORD)
        .expect("sign in");

    assert!(session.is_authenticated());
    assert!(!server.seen().contains(&TLS.to_string()));
}

#[test]
fn a_redirecting_address_never_receives_the_password() {
    let server = PlainServer::start(redirect_to_jellyfin);
    let result = session().login(&server.url(), "alice", PASSWORD);

    let seen = server.seen();
    assert_stopped_at_redirect(result, &seen);
    assert!(
        !seen.iter().any(|request| request.contains(PASSWORD)),
        "{seen:?}"
    );
}

#[test]
fn a_redirected_sign_in_request_is_not_followed() {
    for status in ["302 Found", "307 Temporary Redirect"] {
        let server = PlainServer::start(move |request| {
            if request.starts_with("POST") {
                redirect(status)
            } else {
                ok(INFO)
            }
        });
        let result = session().login(&server.url(), "alice", PASSWORD);
        assert_stopped_at_redirect(result, &server.seen());
    }
}

#[test]
fn quick_connect_does_not_follow_redirects() {
    let server = PlainServer::start(|_| redirect("302 Found"));
    let session = session();
    let started = session.quick_connect_start(&server.url());
    assert_stopped_at_redirect(started, &server.seen());
    let polled = session.quick_connect_poll(&server.url(), "secret", None);
    assert_stopped_at_redirect(polled, &server.seen());
}

#[test]
fn an_http_address_that_redirects_is_not_offered_for_an_address_without_a_scheme() {
    let server = PlainServer::start(redirect_to_jellyfin);
    let result = session().connect(&server.host, None);

    assert!(matches!(result, Err(ApiError::Transport(_))));
    assert_eq!(server.seen()[0], TLS);
}

fn find_through(https_url: &str, http_url: &str) -> Result<String, ApiError> {
    find_server("media.example.com", |url| {
        let stand_in = if url == "https://media.example.com" {
            https_url
        } else {
            http_url
        };
        JellyfinClient::new(stand_in, "device", None)
    })
    .map(|(url, _, _)| url)
}

#[test]
fn the_server_check_does_not_follow_redirects() {
    let https = PlainServer::start(redirect_to_jellyfin);
    let http = PlainServer::jellyfin();
    let found = find_through(&https.url(), &http.url());
    assert_stopped_at_redirect(found, &https.seen());
    assert!(http.seen().is_empty(), "{:?}", http.seen());

    let typed = PlainServer::start(redirect_to_jellyfin);
    let connected = session().connect(&typed.url(), None);
    assert_stopped_at_redirect(connected, &typed.seen());
}

#[test]
fn quick_connect_is_not_offered_when_its_check_redirects() {
    let server = PlainServer::start(|request| {
        if request.contains("/QuickConnect/Enabled") {
            redirect("302 Found")
        } else if request.contains("/elsewhere") {
            ok("true")
        } else {
            ok(INFO)
        }
    });
    let found = session().connect(&server.url(), None).expect("connect");

    assert!(!found.quick_connect);
    assert!(
        !server
            .seen()
            .iter()
            .any(|request| request.contains("/elsewhere"))
    );
}

#[test]
fn the_http_check_after_https_is_tried_once() {
    let no_https = TcpListener::bind("127.0.0.1:0").expect("bind");
    let closed = format!("http://{}", no_https.local_addr().expect("address"));
    drop(no_https);
    let http = PlainServer::start(|_| Reply {
        status: "503 Service Unavailable",
        location: None,
        body: "",
    });

    let found = find_through(&closed, &http.url());
    assert_eq!(found, Err(ApiError::Status { status: 503 }));
    assert_eq!(http.seen().len(), 1);
}

#[test]
fn a_server_that_answers_over_https_is_never_replaced_by_its_http_address() {
    for (status, found) in [("200 OK", true), ("503 Service Unavailable", false)] {
        let https = PlainServer::start(move |_| Reply {
            status,
            location: None,
            body: INFO,
        });
        let http = PlainServer::jellyfin();
        match find_through(&https.url(), &http.url()) {
            Ok(url) if found => assert_eq!(url, "https://media.example.com"),
            Err(ApiError::Status { status: 503 }) if !found => {}
            other => panic!("{status}: {other:?}"),
        }
        assert_eq!(https.seen().len(), 1);
        assert!(http.seen().is_empty(), "{:?}", http.seen());
    }
}

const TYPE_HTTP: &str = "type http:// before its address";

fn plain(status: &'static str, body: &'static str) -> Reply {
    Reply {
        status,
        location: None,
        body,
    }
}

fn message<T>(result: Result<T, ApiError>) -> String {
    result.err().expect("the check fails").to_string()
}

fn serve_untrusted_certificate() -> (String, thread::JoinHandle<()>) {
    let signed = rcgen::generate_simple_self_signed(["127.0.0.1".to_string()]).expect("sign");
    let key = PrivateKeyDer::from(PrivatePkcs8KeyDer::from(signed.signing_key.serialize_der()));
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .expect("protocol versions")
    .with_no_client_auth()
    .with_single_cert(vec![signed.cert.der().clone()], key)
    .expect("certificate");
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let url = format!("https://{}", listener.local_addr().expect("address"));
    let worker = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let mut tls = rustls::ServerConnection::new(Arc::new(config)).expect("connection");
        while tls.is_handshaking() && tls.complete_io(&mut stream).is_ok() {}
    });
    (url, worker)
}

#[test]
fn an_untrusted_certificate_is_reported_and_never_replaced_by_http() {
    let (https, worker) = serve_untrusted_certificate();
    let http = PlainServer::jellyfin();
    let error = message(find_through(&https, &http.url()));
    worker.join().expect("server");

    assert!(error.contains("secure connection"), "{error}");
    assert!(error.contains("certificate"), "{error}");
    assert!(error.contains(TYPE_HTTP), "{error}");
    assert!(http.seen().is_empty(), "{:?}", http.seen());
}

#[test]
fn an_https_address_that_does_not_answer_in_time_is_never_replaced_by_http() {
    let silent = TcpListener::bind("127.0.0.1:0").expect("bind");
    let https = format!("https://{}", silent.local_addr().expect("address"));
    let http = PlainServer::jellyfin();
    let error = message(find_through(&https, &http.url()));

    assert!(error.contains("timeout"), "{error}");
    assert!(error.contains(TYPE_HTTP), "{error}");
    assert!(http.seen().is_empty(), "{:?}", http.seen());
}

#[test]
fn a_port_that_only_speaks_http_falls_back_to_http() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let https = format!("https://{}", listener.local_addr().expect("address"));
    let worker = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let _ = stream.read(&mut [0; 4096]).expect("client hello");
        stream
            .write_all(
                b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .expect("response");
    });
    let http = PlainServer::jellyfin();
    let found = find_through(&https, &http.url());
    worker.join().expect("server");

    assert_eq!(found, Ok("http://media.example.com".to_string()));
}

#[test]
fn another_site_on_https_gets_a_hint_to_type_http() {
    for (status, body) in [
        ("404 Not Found", ""),
        ("401 Unauthorized", ""),
        ("200 OK", "<html>Router</html>"),
    ] {
        let https = PlainServer::start(move |_| plain(status, body));
        let http = PlainServer::jellyfin();
        let error = message(find_through(&https.url(), &http.url()));

        assert!(error.contains(TYPE_HTTP), "{status}: {error}");
        assert!(http.seen().is_empty(), "{status}: {:?}", http.seen());
    }
}

#[test]
fn a_server_that_is_starting_over_http_reports_its_own_error() {
    let server = PlainServer::start(|_| plain("503 Service Unavailable", ""));
    let result = session().connect(&server.host, None);

    assert_eq!(result.err(), Some(ApiError::Status { status: 503 }));
    assert_eq!(server.seen().len(), 2);
    assert_eq!(server.seen()[0], TLS);
}
