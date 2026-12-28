use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::atomic::AtomicBool;
use std::thread::JoinHandle;

use super::*;

fn serve(
    status: &'static str,
    content_type: &'static str,
    body: &str,
) -> (String, JoinHandle<(String, String)>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = format!("http://{}", listener.local_addr().expect("address"));
    let body = body.to_string();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let mut reader = BufReader::new(stream.try_clone().expect("clone"));
        let mut head = String::new();
        let mut length = 0;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).expect("header");
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse().expect("length");
            }
            if line == "\r\n" {
                break;
            }
            head.push_str(&line);
        }
        let mut sent = vec![0; length];
        reader.read_exact(&mut sent).expect("body");
        write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .expect("response");
        (head, String::from_utf8(sent).expect("UTF-8"))
    });
    (address, server)
}

#[test]
fn custom_urls_enforce_https_outside_local_hosts() {
    assert_eq!(
        validate_custom_url("https://api.example.com/v1/"),
        Ok("https://api.example.com/v1".to_string())
    );
    assert_eq!(
        validate_custom_url("http://localhost:11434/v1"),
        Ok("http://localhost:11434/v1".to_string())
    );
    assert_eq!(
        validate_custom_url("http://192.168.1.50:11434"),
        Ok("http://192.168.1.50:11434".to_string())
    );
    for invalid in [
        "",
        "http://api.example.com/v1",
        "ftp://localhost/v1",
        "https://user:pass@example.com/v1",
        "https://example.com/v1?x=1",
        "https://example.com/v1#frag",
    ] {
        assert_eq!(
            validate_custom_url(invalid),
            Err(AiError::InvalidUrl),
            "{invalid}"
        );
    }
}

#[test]
fn anthropic_stream_emits_search_queries_sources_and_text() {
    let body = concat!(
        "event: content_block_start\n",
        "data: {\"type\":\"content_block_start\",\"content_block\":{\"type\":\"server_tool_use\",\"name\":\"web_search\",\"input\":{}}}\n\n",
        "event: content_block_delta\n",
        "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"query\\\":\\\"cozy 80s sci-fi\\\"}\"}}\n\n",
        "event: content_block_stop\n",
        "data: {\"type\":\"content_block_stop\"}\n\n",
        "event: content_block_start\n",
        "data: {\"type\":\"content_block_start\",\"content_block\":{\"type\":\"web_search_tool_result\",\"content\":[{\"url\":\"https://example.com/list\",\"title\":\"Cozy Sci-Fi\"}]}}\n\n",
        "event: content_block_delta\n",
        "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"{\\\"kind\\\":\\\"brief\\\"}\\n\"}}\n\n",
        "event: message_stop\n",
        "data: {\"type\":\"message_stop\"}\n\n"
    );
    let (address, server) = serve("200 OK", "text/event-stream", body);
    let cancel = AtomicBool::new(false);
    let mut events = Vec::new();
    let req = StreamRequest {
        system: "sys",
        user: "usr",
        web_search: true,
        max_tokens: 1000,
    };

    anthropic::stream(
        &StreamCall {
            base: &address,
            key: Some("sk-ant-test"),
            model: "claude-opus-5-6",
            request: &req,
            cancel: &cancel,
        },
        &mut |event| {
            events.push(event);
        },
    )
    .expect("stream");
    let (_, sent) = server.join().expect("server");

    assert!(sent.contains("\"web_search\""));
    assert_eq!(
        events,
        vec![
            StreamEvent::Searching("cozy 80s sci-fi".to_string()),
            StreamEvent::Source(AiSource {
                title: "Cozy Sci-Fi".to_string(),
                url: "https://example.com/list".to_string(),
            }),
            StreamEvent::Text("{\"kind\":\"brief\"}\n".to_string()),
        ]
    );
}

#[test]
fn openai_responses_stream_emits_text_search_and_citations() {
    let body = concat!(
        "data: {\"type\":\"response.output_item.done\",\"item\":{\"type\":\"web_search_call\",\"action\":{\"query\":\"underwater 90s sci-fi\",\"sources\":[{\"url\":\"https://example.org/deep\",\"title\":\"Deep Sea\"}]}}}\n\n",
        "data: {\"type\":\"response.output_text.delta\",\"delta\":\"hello \"}\n\n",
        "data: {\"type\":\"response.output_text.delta\",\"delta\":\"world\"}\n\n",
        "data: {\"type\":\"response.completed\"}\n\n"
    );
    let (address, server) = serve("200 OK", "text/event-stream", body);
    let cancel = AtomicBool::new(false);
    let mut events = Vec::new();
    let req = StreamRequest {
        system: "sys",
        user: "usr",
        web_search: true,
        max_tokens: 1000,
    };

    responses::stream(
        &StreamCall {
            base: &address,
            key: Some("sk-openai"),
            model: "gpt-5",
            request: &req,
            cancel: &cancel,
        },
        &mut |event| {
            events.push(event);
        },
    )
    .expect("stream");
    let (_, sent) = server.join().expect("server");
    let body = serde_json::from_str::<serde_json::Value>(&sent).expect("json");

    assert_eq!(body["store"], false);
    assert_eq!(body["tools"][0]["type"], "web_search");
    assert_eq!(
        events,
        vec![
            StreamEvent::Searching("underwater 90s sci-fi".to_string()),
            StreamEvent::Source(AiSource {
                title: "Deep Sea".to_string(),
                url: "https://example.org/deep".to_string(),
            }),
            StreamEvent::Text("hello ".to_string()),
            StreamEvent::Text("world".to_string()),
        ]
    );
}

#[test]
fn openrouter_forces_exa_for_google_models_and_parses_citations() {
    let body = concat!(
        "data: {\"choices\":[{\"delta\":{\"content\":\"line1\\n\",\"annotations\":[{\"url_citation\":{\"url\":\"https://film.example/1\",\"title\":\"List\"}}]}}]}\n\n",
        "data: [DONE]\n\n"
    );
    let (address, server) = serve("200 OK", "text/event-stream", body);
    let cancel = AtomicBool::new(false);
    let mut events = Vec::new();
    let req = StreamRequest {
        system: "sys",
        user: "usr",
        web_search: true,
        max_tokens: 1000,
    };

    chat::stream(
        &StreamCall {
            base: &address,
            key: Some("sk-or-test"),
            model: "google/gemini-2.5-pro",
            request: &req,
            cancel: &cancel,
        },
        true,
        &mut |event| events.push(event),
    )
    .expect("stream");
    let (_, sent) = server.join().expect("server");
    let body = serde_json::from_str::<serde_json::Value>(&sent).expect("json");

    assert_eq!(body["plugins"][0]["engine"], "exa");
    assert_eq!(
        events,
        vec![
            StreamEvent::Text("line1\n".to_string()),
            StreamEvent::Source(AiSource {
                title: "List".to_string(),
                url: "https://film.example/1".to_string(),
            }),
        ]
    );
}

#[test]
fn gemini_stream_puts_key_in_header_and_emits_text() {
    let body = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"pick\"}]}}]}\n\n";
    let (address, server) = serve("200 OK", "text/event-stream", body);
    let cancel = AtomicBool::new(false);
    let mut events = Vec::new();
    let req = StreamRequest {
        system: "sys",
        user: "usr",
        web_search: false,
        max_tokens: 1000,
    };

    gemini::stream(
        &StreamCall {
            base: &address,
            key: Some("gemini-secret"),
            model: "gemini-2.5-pro",
            request: &req,
            cancel: &cancel,
        },
        &mut |event| {
            events.push(event);
        },
    )
    .expect("stream");
    let (head, _) = server.join().expect("server");

    assert!(head.contains("x-goog-api-key: gemini-secret"));
    assert!(!head.contains("key=gemini-secret"));
    assert_eq!(events, vec![StreamEvent::Text("pick".to_string())]);
}

#[test]
fn keys_cannot_carry_whitespace_or_control_chars() {
    assert!(valid_key("sk-ant-api03-abc_DEF-123"));
    for key in ["", "sk ant", "sk-ant\r\nx: y", "schlüssel"] {
        assert!(!valid_key(key), "{key:?}");
    }
}

#[test]
fn precancelled_stream_returns_cancelled_without_sending_http_request() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.set_nonblocking(true).expect("nonblocking");
    let address = format!("http://{}", listener.local_addr().expect("address"));
    let cancel = AtomicBool::new(true);
    let req = StreamRequest {
        system: "sys",
        user: "usr",
        web_search: false,
        max_tokens: 100,
    };
    let config = ProviderConfig {
        kind: ProviderKind::Custom,
        api_key: None,
        base_url: Some(address.clone()),
        model: "local-model".to_string(),
        web_search: false,
    };

    assert_eq!(
        stream(&config, &req, &cancel, &mut |_| {}),
        Err(AiError::Cancelled)
    );
    assert_eq!(
        chat::stream(
            &StreamCall {
                base: &address,
                key: None,
                model: "local-model",
                request: &req,
                cancel: &cancel,
            },
            false,
            &mut |_| {}
        ),
        Err(AiError::Cancelled)
    );
    assert!(listener.accept().is_err());
}
