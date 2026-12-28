use std::sync::atomic::{AtomicBool, Ordering};

use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    AiError, AiModel, AiSource, LIST_AGENT, STREAM_AGENT, StreamEvent, StreamRequest,
    open_stream_response, read_json_response, safe_source_url, sse,
};

const API_VERSION: &str = "2026-10-21";
const WEB_SEARCH_TOOL_TYPE: &str = "web_search_20250305";
const MAX_WEB_SEARCHES: u32 = 8;

#[derive(Deserialize)]
struct ModelsPage {
    #[serde(default)]
    data: Vec<ModelEntry>,
}

#[derive(Deserialize)]
struct ModelEntry {
    id: String,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    capabilities: Option<Value>,
}

pub fn list_models(base: &str, key: &str) -> Result<Vec<AiModel>, AiError> {
    let response = LIST_AGENT
        .get(format!("{base}/v1/models?limit=100"))
        .header("x-api-key", key)
        .header("anthropic-version", API_VERSION)
        .call();
    let bytes = read_json_response("anthropic", response)?;
    let page = serde_json::from_slice::<ModelsPage>(&bytes).map_err(|_| AiError::Unavailable)?;
    Ok(page
        .data
        .into_iter()
        .map(|entry| {
            let supports_web_search = entry
                .capabilities
                .as_ref()
                .and_then(|caps| caps.pointer("/server_tools/web_search/supported"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let label = entry
                .display_name
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| entry.id.clone());
            AiModel {
                id: entry.id,
                label,
                supports_web_search,
            }
        })
        .collect())
}

pub fn check_model(base: &str, key: &str, model: &str) -> Result<(), AiError> {
    let response = LIST_AGENT
        .get(format!("{base}/v1/models/{model}"))
        .header("x-api-key", key)
        .header("anthropic-version", API_VERSION)
        .call();
    read_json_response("anthropic", response).map(|_| ())
}

pub fn stream(
    base: &str,
    key: &str,
    model: &str,
    request: &StreamRequest<'_>,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(StreamEvent),
) -> Result<(), AiError> {
    let mut body = json!({
        "model": model,
        "max_tokens": request.max_tokens,
        "stream": true,
        "system": request.system,
        "messages": [{ "role": "user", "content": request.user }]
    });
    if request.web_search {
        body["tools"] = json!([{
            "type": WEB_SEARCH_TOOL_TYPE,
            "name": "web_search",
            "max_uses": MAX_WEB_SEARCHES
        }]);
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(AiError::Cancelled);
    }
    let response = STREAM_AGENT
        .post(format!("{base}/v1/messages"))
        .header("x-api-key", key)
        .header("anthropic-version", API_VERSION)
        .send_json(body);
    let mut reader = open_stream_response("anthropic", response)?;
    let mut state = StreamState::default();
    sse::read_events(&mut reader, cancel, &mut |event_name, data| {
        handle_sse_event(event_name, data, &mut state, on_event)
    })?;
    if state.stop_reason.as_deref() == Some("refusal") {
        return Err(AiError::Declined);
    }
    Ok(())
}

#[derive(Default)]
struct StreamState {
    in_web_search_use: bool,
    search_input: String,
    stop_reason: Option<String>,
}

fn handle_sse_event(
    event_name: &str,
    data: &str,
    state: &mut StreamState,
    on_event: &mut dyn FnMut(StreamEvent),
) -> Result<bool, AiError> {
    let Ok(payload) = serde_json::from_str::<Value>(data) else {
        return Ok(true);
    };
    let kind = payload["type"].as_str().unwrap_or(event_name);
    match kind {
        "content_block_start" => handle_block_start(&payload["content_block"], state, on_event),
        "content_block_delta" => handle_block_delta(&payload["delta"], state, on_event),
        "content_block_stop" => finish_block(state, on_event),
        "message_delta" => {
            if let Some(reason) = payload["delta"]["stop_reason"].as_str() {
                state.stop_reason = Some(reason.to_string());
            }
        }
        "message_stop" => return Ok(false),
        "error" => {
            let error_type = payload["error"]["type"].as_str().unwrap_or_default();
            if error_type == "overloaded_error" || error_type == "rate_limit_error" {
                return Err(AiError::Busy);
            }
            return Err(AiError::Unavailable);
        }
        _ => {}
    }
    Ok(true)
}

fn handle_block_start(
    block: &Value,
    state: &mut StreamState,
    on_event: &mut dyn FnMut(StreamEvent),
) {
    match block["type"].as_str() {
        Some("server_tool_use") if block["name"].as_str() == Some("web_search") => {
            state.in_web_search_use = true;
            state.search_input.clear();
            if let Some(query) = block["input"]["query"].as_str()
                && !query.trim().is_empty()
            {
                on_event(StreamEvent::Searching(query.trim().to_string()));
                state.in_web_search_use = false;
            }
        }
        Some("web_search_tool_result") => emit_search_result_sources(block, on_event),
        _ => {}
    }
}

fn handle_block_delta(
    delta: &Value,
    state: &mut StreamState,
    on_event: &mut dyn FnMut(StreamEvent),
) {
    match delta["type"].as_str() {
        Some("text_delta") => {
            if let Some(text) = delta["text"].as_str()
                && !text.is_empty()
            {
                on_event(StreamEvent::Text(text.to_string()));
            }
        }
        Some("input_json_delta") if state.in_web_search_use => {
            if let Some(partial) = delta["partial_json"].as_str() {
                state.search_input.push_str(partial);
            }
        }
        Some("citations_delta") => emit_citation(&delta["citation"], on_event),
        _ => {}
    }
}

fn finish_block(state: &mut StreamState, on_event: &mut dyn FnMut(StreamEvent)) {
    if !state.in_web_search_use {
        return;
    }
    state.in_web_search_use = false;
    if let Ok(input) = serde_json::from_str::<Value>(&state.search_input)
        && let Some(query) = input["query"].as_str()
        && !query.trim().is_empty()
    {
        on_event(StreamEvent::Searching(query.trim().to_string()));
    }
    state.search_input.clear();
}

fn emit_search_result_sources(block: &Value, on_event: &mut dyn FnMut(StreamEvent)) {
    let Some(items) = block["content"].as_array() else {
        return;
    };
    for item in items {
        emit_citation(item, on_event);
    }
}

fn emit_citation(item: &Value, on_event: &mut dyn FnMut(StreamEvent)) {
    let Some(url) = item["url"].as_str().and_then(safe_source_url) else {
        return;
    };
    let title = item["title"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&url)
        .to_string();
    on_event(StreamEvent::Source(AiSource { title, url }));
}
