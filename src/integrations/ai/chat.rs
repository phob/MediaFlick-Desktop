use std::sync::atomic::{AtomicBool, Ordering};

use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    AiError, AiModel, AiSource, LIST_AGENT, STREAM_AGENT, StreamEvent, StreamRequest,
    open_stream_response, read_json_response, safe_source_url, sse,
};

#[derive(Deserialize)]
struct OpenAiModelsPage {
    #[serde(default)]
    data: Vec<OpenAiModelEntry>,
}

#[derive(Deserialize)]
struct OpenAiModelEntry {
    id: String,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct OllamaTagsPage {
    #[serde(default)]
    models: Vec<OllamaTagEntry>,
}

#[derive(Deserialize)]
struct OllamaTagEntry {
    name: String,
}

pub fn list_models(
    base: &str,
    key: Option<&str>,
    openrouter: bool,
) -> Result<Vec<AiModel>, AiError> {
    let models_url = v1_endpoint(base, "models");
    let mut request = LIST_AGENT.get(&models_url);
    if let Some(key) = key {
        request = request.header("Authorization", &format!("Bearer {key}"));
    }
    let primary = read_json_response(
        if openrouter { "openrouter" } else { "custom" },
        request.call(),
    );
    match primary {
        Ok(bytes) => parse_openai_models(&bytes, openrouter),
        Err(error) if !openrouter => list_ollama_tags(base, key).or(Err(error)),
        Err(error) => Err(error),
    }
}

fn parse_openai_models(bytes: &[u8], openrouter: bool) -> Result<Vec<AiModel>, AiError> {
    let page =
        serde_json::from_slice::<OpenAiModelsPage>(bytes).map_err(|_| AiError::Unavailable)?;
    let mut models = page
        .data
        .into_iter()
        .map(|entry| {
            let label = entry
                .name
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| entry.id.clone());
            AiModel {
                id: entry.id,
                label,
                supports_web_search: openrouter,
            }
        })
        .collect::<Vec<_>>();
    models.sort_by(|left, right| left.label.cmp(&right.label));
    Ok(models)
}

fn list_ollama_tags(base: &str, key: Option<&str>) -> Result<Vec<AiModel>, AiError> {
    let root = base.strip_suffix("/v1").unwrap_or(base);
    let mut request = LIST_AGENT.get(format!("{root}/api/tags"));
    if let Some(key) = key {
        request = request.header("Authorization", &format!("Bearer {key}"));
    }
    let bytes = read_json_response("ollama", request.call())?;
    let page =
        serde_json::from_slice::<OllamaTagsPage>(&bytes).map_err(|_| AiError::Unavailable)?;
    let mut models = page
        .models
        .into_iter()
        .map(|entry| AiModel {
            label: entry.name.clone(),
            id: entry.name,
            supports_web_search: false,
        })
        .collect::<Vec<_>>();
    models.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(models)
}

pub fn stream(
    base: &str,
    key: Option<&str>,
    model: &str,
    openrouter: bool,
    request: &StreamRequest<'_>,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(StreamEvent),
) -> Result<(), AiError> {
    let mut body = json!({
        "model": model,
        "stream": true,
        "max_tokens": request.max_tokens,
        "messages": [
            { "role": "system", "content": request.system },
            { "role": "user", "content": request.user }
        ]
    });
    if openrouter && request.web_search {
        let mut plugin = json!({ "id": "web", "max_results": 8 });
        if model.to_ascii_lowercase().starts_with("google/") {
            plugin["engine"] = json!("exa");
        }
        body["plugins"] = json!([plugin]);
    }
    let url = v1_endpoint(base, "chat/completions");
    let mut call = STREAM_AGENT.post(&url);
    if let Some(key) = key {
        call = call.header("Authorization", &format!("Bearer {key}"));
    }
    if openrouter {
        call = call
            .header(
                "HTTP-Referer",
                "https://github.com/mediaflick/mediaflick-desktop",
            )
            .header("X-Title", "MediaFlick Desktop");
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(AiError::Cancelled);
    }
    let provider = if openrouter { "openrouter" } else { "custom" };
    let mut reader = open_stream_response(provider, call.send_json(body))?;
    sse::read_events(&mut reader, cancel, &mut |_event_name, data| {
        handle_sse_event(data, on_event)
    })
}

fn v1_endpoint(base: &str, leaf: &str) -> String {
    let trimmed = base.trim_end_matches('/');
    if trimmed.ends_with("/v1") {
        format!("{trimmed}/{leaf}")
    } else {
        format!("{trimmed}/v1/{leaf}")
    }
}

fn handle_sse_event(data: &str, on_event: &mut dyn FnMut(StreamEvent)) -> Result<bool, AiError> {
    if data == "[DONE]" {
        return Ok(false);
    }
    let Ok(payload) = serde_json::from_str::<Value>(data) else {
        return Ok(true);
    };
    let Some(choice) = payload["choices"].as_array().and_then(|list| list.first()) else {
        return Ok(true);
    };
    let delta = &choice["delta"];
    if let Some(text) = delta["content"].as_str()
        && !text.is_empty()
    {
        on_event(StreamEvent::Text(text.to_string()));
    }
    emit_annotations(&delta["annotations"], on_event);
    emit_annotations(&choice["message"]["annotations"], on_event);
    if choice["finish_reason"].as_str() == Some("content_filter") {
        return Err(AiError::Declined);
    }
    Ok(true)
}

fn emit_annotations(node: &Value, on_event: &mut dyn FnMut(StreamEvent)) {
    let Some(items) = node.as_array() else {
        return;
    };
    for item in items {
        let citation = if item["url_citation"].is_object() {
            &item["url_citation"]
        } else {
            item
        };
        let Some(url) = citation["url"].as_str().and_then(safe_source_url) else {
            continue;
        };
        let title = citation["title"]
            .as_str()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(&url)
            .to_string();
        on_event(StreamEvent::Source(AiSource { title, url }));
    }
}
