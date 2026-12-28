use std::sync::atomic::{AtomicBool, Ordering};

use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    AiError, AiModel, AiSource, LIST_AGENT, STREAM_AGENT, StreamEvent, StreamRequest,
    open_stream_response, read_json_response, safe_source_url, sse,
};

#[derive(Deserialize)]
struct ModelsPage {
    #[serde(default)]
    data: Vec<ModelEntry>,
}

#[derive(Deserialize)]
struct ModelEntry {
    id: String,
}

pub fn list_models(base: &str, key: &str) -> Result<Vec<AiModel>, AiError> {
    let response = LIST_AGENT
        .get(format!("{base}/v1/models"))
        .header("Authorization", &format!("Bearer {key}"))
        .call();
    let bytes = read_json_response("openai", response)?;
    let page = serde_json::from_slice::<ModelsPage>(&bytes).map_err(|_| AiError::Unavailable)?;
    let mut models = page
        .data
        .into_iter()
        .filter(|entry| is_chat_model(&entry.id))
        .map(|entry| AiModel {
            label: entry.id.clone(),
            id: entry.id,
            supports_web_search: true,
        })
        .collect::<Vec<_>>();
    models.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(models)
}

fn is_chat_model(id: &str) -> bool {
    let lower = id.to_ascii_lowercase();
    let blocked = [
        "embedding",
        "whisper",
        "tts",
        "dall-e",
        "moderation",
        "realtime",
        "audio",
        "transcribe",
        "image",
        "babbage",
        "davinci",
        "sora",
    ];
    !blocked.iter().any(|needle| lower.contains(needle))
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
        "instructions": request.system,
        "input": request.user,
        "store": false,
        "stream": true,
        "max_output_tokens": request.max_tokens
    });
    if request.web_search {
        body["tools"] = json!([{ "type": "web_search" }]);
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(AiError::Cancelled);
    }
    let response = STREAM_AGENT
        .post(format!("{base}/v1/responses"))
        .header("Authorization", &format!("Bearer {key}"))
        .send_json(body);
    let mut reader = open_stream_response("openai", response)?;
    sse::read_events(&mut reader, cancel, &mut |event_name, data| {
        handle_sse_event(event_name, data, on_event)
    })
}

fn handle_sse_event(
    event_name: &str,
    data: &str,
    on_event: &mut dyn FnMut(StreamEvent),
) -> Result<bool, AiError> {
    if data == "[DONE]" {
        return Ok(false);
    }
    let Ok(payload) = serde_json::from_str::<Value>(data) else {
        return Ok(true);
    };
    let kind = payload["type"].as_str().unwrap_or(event_name);
    match kind {
        "response.output_text.delta" => {
            if let Some(delta) = payload["delta"].as_str()
                && !delta.is_empty()
            {
                on_event(StreamEvent::Text(delta.to_string()));
            }
        }
        "response.output_text.annotation.added" => {
            emit_annotation(&payload["annotation"], on_event);
        }
        "response.output_item.added" | "response.output_item.done" => {
            handle_output_item(&payload["item"], on_event);
        }
        "response.refusal.delta" | "response.refusal.done" => return Err(AiError::Declined),
        "response.failed" => return Err(AiError::Unavailable),
        "response.completed" => return Ok(false),
        _ => {}
    }
    Ok(true)
}

fn handle_output_item(item: &Value, on_event: &mut dyn FnMut(StreamEvent)) {
    if item["type"].as_str() == Some("web_search_call")
        && let Some(query) = item["action"]["query"].as_str()
        && !query.trim().is_empty()
    {
        on_event(StreamEvent::Searching(query.trim().to_string()));
    }
    if let Some(sources) = item["action"]["sources"].as_array() {
        for source in sources {
            emit_annotation(source, on_event);
        }
    }
}

fn emit_annotation(node: &Value, on_event: &mut dyn FnMut(StreamEvent)) {
    let Some(url) = node["url"].as_str().and_then(safe_source_url) else {
        return;
    };
    let title = node["title"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&url)
        .to_string();
    on_event(StreamEvent::Source(AiSource { title, url }));
}
