use std::io::BufRead;
use std::sync::atomic::{AtomicBool, Ordering};

use super::AiError;

const MAX_STREAM_BYTES: usize = 16 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 512 * 1024;

pub fn read_events<R: BufRead>(
    reader: &mut R,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(&str, &str) -> Result<bool, AiError>,
) -> Result<(), AiError> {
    let mut event_name = String::new();
    let mut data_lines: Vec<String> = Vec::new();
    let mut total_bytes = 0usize;
    let mut line = String::new();

    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(AiError::Cancelled);
        }
        line.clear();
        let read = reader.read_line(&mut line).map_err(|error| {
            if cancel.load(Ordering::Relaxed) {
                AiError::Cancelled
            } else {
                tracing::warn!(target: "ai", "SSE read failed: {error}");
                AiError::Unavailable
            }
        })?;
        if read == 0 {
            if !data_lines.is_empty() {
                let payload = data_lines.join("\n");
                let _ = on_event(&event_name, &payload)?;
            }
            return Ok(());
        }
        total_bytes = total_bytes.saturating_add(read);
        if read > MAX_LINE_BYTES || total_bytes > MAX_STREAM_BYTES {
            return Err(AiError::Unavailable);
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            if !data_lines.is_empty() {
                let payload = data_lines.join("\n");
                let keep_going = on_event(&event_name, &payload)?;
                event_name.clear();
                data_lines.clear();
                if !keep_going {
                    return Ok(());
                }
            } else {
                event_name.clear();
            }
            continue;
        }
        if trimmed.starts_with(':') {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("event:") {
            event_name.clear();
            event_name.push_str(rest.trim());
        } else if let Some(rest) = trimmed.strip_prefix("data:") {
            let value = rest.strip_prefix(' ').unwrap_or(rest);
            data_lines.push(value.to_string());
        }
    }
}
