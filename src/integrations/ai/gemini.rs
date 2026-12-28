use std::sync::atomic::{AtomicBool, Ordering};

use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    AiError, AiModel, LIST_AGENT, STREAM_AGENT, StreamEvent, StreamRequest, open_stream_response,
    read_json_response, sse,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelsPage {
    #[serde(default)]
    models: Vec<ModelEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelEntry {
    name: String,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    supported_generation_methods: Vec<String>,
}

pub fn list_models(base: &str, key: &str) -> Result<Vec<AiModel>, AiError> {
    let response = LIST_AGENT
        .get(format!("{base}/v1beta/models?pageSize=100"))
        .header("x-goog-api-key", key)
        .call();
    let bytes = read_json_response("gemini", response)?;
    let page = serde_json::from_slice::<ModelsPage>(&bytes).map_err(|_| AiError::Unavailable)?;
    let mut models = page
        .models
        .into_iter()
        .filter(|entry| {
            entry
                .supported_generation_methods
                .iter()
                .any(|method| method == "generateContent")
        })
        .map(|entry| {
            let id = entry
                .name
                .strip_prefix("models/")
                .unwrap_or(&entry.name)
                .to_string();
            let label = entry
                .display_name
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| id.clone());
            AiModel {
                id,
                label,
                supports_web_search: false,
            }
        })
        .collect::<Vec<_>>();
    models.sort_by(|left, right| left.label.cmp(&right.label));
    Ok(models)
}

pub fn stream(
    base: &str,
    key: &str,
    model: &str,
    request: &StreamRequest<'_>,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(StreamEvent),
) -> Result<(), AiError> {
    let model_id = model.strip_prefix("models/").unwrap_or(model);
    let body = json!({
        "systemInstruction": { "parts": [{ "text": request.system }] },
        "contents": [{ "role": "user", "parts": [{ "text": request.user }] }],
        "generationConfig": { "maxOutputTokens": request.max_tokens }
    });
    if cancel.load(Ordering::Relaxed) {
        return Err(AiError::Cancelled);
    }
    let response = STREAM_AGENT
        .post(format!(
            "{base}/v1beta/models/{model_id}:streamGenerateContent?alt=sse"
        ))
        .header("x-goog-api-key", key)
        .send_json(body);
    let mut reader = open_stream_response("gemini", response)?;
    sse::read_events(&mut reader, cancel, &mut |_event_name, data| {
        handle_sse_event(data, on_event)
    })
}

fn handle_sse_event(data: &str, on_event: &mut dyn FnMut(StreamEvent)) -> Result<bool, AiError> {
    let Ok(payload) = serde_json::from_str::<Value>(data) else {
        return Ok(true);
    };
    if let Some(reason) = payload["promptFeedback"]["blockReason"].as_str()
        && !reason.is_empty()
    {
        return Err(AiError::Declined);
    }
    let Some(candidate) = payload["candidates"]
        .as_array()
        .and_then(|list| list.first())
    else {
        return Ok(true);
    };
    if let Some(parts) = candidate["content"]["parts"].as_array() {
        for part in parts {
            if let Some(text) = part["text"].as_str()
                && !text.is_empty()
            {
                on_event(StreamEvent::Text(text.to_string()));
            }
        }
    }
    if let Some(reason) = candidate["finishReason"].as_str()
        && matches!(
            reason,
            "SAFETY" | "RECITATION" | "PROHIBITED_CONTENT" | "BLOCKLIST"
        )
    {
        return Err(AiError::Declined);
    }
    Ok(true)
}
