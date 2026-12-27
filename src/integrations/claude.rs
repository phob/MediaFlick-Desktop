use std::fmt;
use std::sync::LazyLock;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::discovery::ask::{INSTRUCTIONS, Pick, Question};

const API: &str = "https://api.anthropic.com";
const API_VERSION: &str = "2026-10-21";
const FALLBACK_BETA: &str = "server-side-fallback-2026-07-01";
const MODEL: &str = "claude-opus-5-6";
const MAX_TOKENS: u32 = 16_000;
const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;
const MAX_KEY_BYTES: usize = 512;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(240);

static AGENT: LazyLock<ureq::Agent> = LazyLock::new(|| {
    ureq::Agent::config_builder()
        .timeout_connect(Some(CONNECT_TIMEOUT))
        .timeout_global(Some(REQUEST_TIMEOUT))
        .max_redirects(0)
        .http_status_as_error(false)
        .user_agent(format!("mediaflick-desktop/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
});

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaudeError {
    KeyRejected,
    NoCredit,
    Busy,
    Declined,
    Unavailable,
}

impl fmt::Display for ClaudeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::KeyRejected => "Claude did not accept this key.",
            Self::NoCredit => "Your Claude account has no credit left.",
            Self::Busy => "Claude is busy. Try again in a minute.",
            Self::Declined => "Claude declined this request. Try other words.",
            Self::Unavailable => "Claude did not answer. Try again.",
        })
    }
}

#[derive(Deserialize)]
struct Answer {
    stop_reason: Option<String>,
    #[serde(default)]
    content: Vec<Value>,
}

#[derive(Deserialize)]
struct Picks {
    picks: Vec<Pick>,
}

pub fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= MAX_KEY_BYTES && key.bytes().all(|byte| byte.is_ascii_graphic())
}

pub fn check_key(key: &str) -> Result<(), ClaudeError> {
    check_key_at(API, key)
}

pub fn pick_titles(key: &str, question: &Question) -> Result<Vec<Pick>, ClaudeError> {
    pick_titles_at(API, key, question)
}

fn check_key_at(api: &str, key: &str) -> Result<(), ClaudeError> {
    let response = AGENT
        .get(format!("{api}/v1/models/{MODEL}"))
        .header("x-api-key", key)
        .header("anthropic-version", API_VERSION)
        .call();
    read(response).map(|_| ())
}

fn pick_titles_at(api: &str, key: &str, question: &Question) -> Result<Vec<Pick>, ClaudeError> {
    let response = AGENT
        .post(format!("{api}/v1/messages"))
        .header("x-api-key", key)
        .header("anthropic-version", API_VERSION)
        .header("anthropic-beta", FALLBACK_BETA)
        .send_json(request_body(question));
    let answer =
        serde_json::from_slice::<Answer>(&read(response)?).map_err(|_| ClaudeError::Unavailable)?;
    match answer.stop_reason.as_deref() {
        Some("end_turn") => {}
        Some("refusal") => return Err(ClaudeError::Declined),
        other => {
            tracing::warn!(target: "claude", stop_reason = other, "Claude returned no usable answer");
            return Err(ClaudeError::Unavailable);
        }
    }
    answer
        .content
        .iter()
        .rev()
        .find(|block| block["type"] == "text")
        .and_then(|block| block["text"].as_str())
        .and_then(|text| serde_json::from_str::<Picks>(text).ok())
        .map(|answer| answer.picks)
        .ok_or(ClaudeError::Unavailable)
}

fn request_body(question: &Question) -> Value {
    json!({
        "model": MODEL,
        "max_tokens": MAX_TOKENS,
        "fallbacks": "default",
        "system": INSTRUCTIONS,
        "messages": [{ "role": "user", "content": question.message() }],
        "output_config": {
            "effort": "low",
            "format": {
                "type": "json_schema",
                "schema": {
                    "type": "object",
                    "properties": {
                        "picks": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "title": { "type": "string" },
                                    "originalTitle": { "type": "string" },
                                    "year": { "type": "integer" },
                                    "mediaType": { "type": "string", "enum": ["movie", "tv"] },
                                    "reason": { "type": "string" }
                                },
                                "required": ["title", "originalTitle", "year", "mediaType", "reason"],
                                "additionalProperties": false
                            }
                        }
                    },
                    "required": ["picks"],
                    "additionalProperties": false
                }
            }
        }
    })
}

fn read(
    response: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<Vec<u8>, ClaudeError> {
    let mut response = response.map_err(|error| {
        tracing::warn!(target: "claude", "could not reach Claude: {error}");
        ClaudeError::Unavailable
    })?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        tracing::warn!(target: "claude", status, "Claude refused the request");
        return Err(match status {
            401 | 403 => ClaudeError::KeyRejected,
            402 => ClaudeError::NoCredit,
            429 | 529 => ClaudeError::Busy,
            _ => ClaudeError::Unavailable,
        });
    }
    response
        .body_mut()
        .with_config()
        .limit(MAX_RESPONSE_BYTES)
        .read_to_vec()
        .map_err(|_| ClaudeError::Unavailable)
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread::JoinHandle;

    use super::*;
    use crate::discovery::TitleMedia;

    fn serve(status: &'static str, body: &str) -> (String, JoinHandle<(String, String)>) {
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
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .expect("response");
            (head, String::from_utf8(sent).expect("UTF-8"))
        });
        (address, server)
    }

    fn question() -> Question {
        Question {
            prompts: vec!["cozy 80s sci-fi".to_string()],
            previous: Vec::new(),
        }
    }

    #[test]
    fn a_question_carries_only_the_typed_text_and_reads_the_last_text_block() {
        let picks = r#"{"picks":[{"title":"Cocoon","originalTitle":"Cocoon","year":1985,"mediaType":"movie","reason":"Warm."}]}"#;
        let (address, server) = serve(
            "200 OK",
            &json!({
                "stop_reason": "end_turn",
                "content": [
                    { "type": "thinking", "thinking": "" },
                    { "type": "text", "text": "{\"picks\":[" },
                    { "type": "text", "text": picks }
                ]
            })
            .to_string(),
        );

        let answer = pick_titles_at(&address, "sk-ant-test", &question()).expect("picks");
        let (head, body) = server.join().expect("server");
        let sent = serde_json::from_str::<Value>(&body).expect("JSON");

        assert_eq!(answer.len(), 1);
        assert_eq!(answer[0].media_type, TitleMedia::Movie);
        assert!(head.contains("sk-ant-test"));
        assert_eq!(sent["messages"].as_array().map(Vec::len), Some(1));
        assert_eq!(sent["messages"][0]["content"], "Request: cozy 80s sci-fi\n");
    }

    #[test]
    fn unusable_answers_become_a_reason_the_user_can_act_on() {
        for (status, body, expected) in [
            ("401 Unauthorized", "{}", ClaudeError::KeyRejected),
            ("402 Payment Required", "{}", ClaudeError::NoCredit),
            ("529 Overloaded", "{}", ClaudeError::Busy),
            ("302 Found", "{}", ClaudeError::Unavailable),
            (
                "200 OK",
                r#"{"stop_reason":"refusal","content":[]}"#,
                ClaudeError::Declined,
            ),
            (
                "200 OK",
                r#"{"stop_reason":"schema_enforcement_failed","content":[{"type":"text","text":"{\"picks\":[]}"}]}"#,
                ClaudeError::Unavailable,
            ),
        ] {
            let (address, server) = serve(status, body);
            assert_eq!(
                pick_titles_at(&address, "key", &question()),
                Err(expected),
                "{status} {body}"
            );
            server.join().expect("server");
        }
    }

    #[test]
    fn a_key_is_checked_without_asking_a_question() {
        let (address, server) = serve("200 OK", "{}");

        assert_eq!(check_key_at(&address, "sk-ant-test"), Ok(()));
        let (head, body) = server.join().expect("server");

        assert!(head.starts_with("GET /v1/models/"));
        assert!(body.is_empty());
    }

    #[test]
    fn a_key_cannot_carry_line_breaks_or_spaces() {
        assert!(valid_key("sk-ant-api03-abc_DEF-123"));
        for key in ["", "sk ant", "sk-ant\r\nx: y", "schlüssel"] {
            assert!(!valid_key(key), "{key:?}");
        }
    }
}
