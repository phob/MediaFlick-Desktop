use std::collections::HashSet;
use std::sync::atomic::AtomicBool;

use crate::integrations::ai::{self, AiError, ProviderConfig, StreamEvent, StreamRequest};
use crate::library::Library;

use super::TitleRef;
use super::ask::{AskTitle, MAX_PICKS};
use super::brief::DiscoveryBrief;
use super::lines::{LineParser, StreamItem};
use super::prompts;
use super::run::{RunOutcome, RunPhase, RunUpdate};

const LIBRARY_LIMIT: usize = 250;
const RECALL_MAX_TOKENS: u32 = 8_000;
const REFINE_MAX_TOKENS: u32 = 12_000;

pub(super) fn execute_library<F>(
    config: &ProviderConfig,
    library: &Library,
    dismissed: &HashSet<TitleRef>,
    prompt: &str,
    cancel: &AtomicBool,
    emit: &F,
) -> Result<RunOutcome, AiError>
where
    F: Fn(RunUpdate) + Send + Sync,
{
    emit(RunUpdate::Phase(RunPhase::Planning));
    let owned = library
        .unwatched_library_titles(LIBRARY_LIMIT)
        .map_err(|_| AiError::Unavailable)?
        .into_iter()
        .filter(|title| !dismissed.contains(&title.key()))
        .collect::<Vec<_>>();
    if owned.is_empty() {
        return Ok(RunOutcome {
            brief: Some(DiscoveryBrief::default().normalized(prompt)),
            web_search_note: None,
        });
    }
    let user = prompts::library_user_message(prompt, &owned);
    let request = StreamRequest {
        system: prompts::LIBRARY_SYSTEM,
        user: &user,
        web_search: false,
        max_tokens: RECALL_MAX_TOKENS,
    };
    let mut parser = LineParser::default();
    let mut brief: Option<DiscoveryBrief> = None;
    let mut seen = HashSet::new();
    let mut count = 0usize;

    let mut handle = |item: StreamItem| match item {
        StreamItem::Brief(parsed) => {
            let normalized = parsed.normalized(prompt);
            emit(RunUpdate::Brief(normalized.clone()));
            brief = Some(normalized);
        }
        StreamItem::SelectIndex { index, fit, reason } if fit >= 3 && count < MAX_PICKS => {
            if let Some(title) = index.checked_sub(1).and_then(|i| owned.get(i))
                && seen.insert(title.key())
            {
                count += 1;
                emit(RunUpdate::Checked(count));
                emit(RunUpdate::Found(AskTitle {
                    title: title.clone(),
                    reason,
                    fit,
                }));
            }
        }
        _ => {}
    };

    ai::stream(config, &request, cancel, &mut |event| {
        if let StreamEvent::Text(chunk) = event {
            for item in parser.push(&chunk) {
                handle(item);
            }
        }
    })?;
    for item in parser.finish() {
        handle(item);
    }
    Ok(RunOutcome {
        brief: Some(brief.unwrap_or_else(|| DiscoveryBrief::default().normalized(prompt))),
        web_search_note: None,
    })
}

#[allow(
    clippy::too_many_arguments,
    reason = "refines a library-scoped discovery strictly against local unwatched items"
)]
pub(super) fn execute_refine_library<F>(
    config: &ProviderConfig,
    library: &Library,
    dismissed: &HashSet<TitleRef>,
    prompts: &[String],
    change: &str,
    current: &[AskTitle],
    brief: Option<DiscoveryBrief>,
    cancel: &AtomicBool,
    emit: &F,
) -> Result<RunOutcome, AiError>
where
    F: Fn(RunUpdate) + Send + Sync,
{
    emit(RunUpdate::Phase(RunPhase::Planning));
    let mut active_keys: HashSet<TitleRef> =
        current.iter().map(|entry| entry.title.key()).collect();
    let remaining = library
        .unwatched_library_titles(LIBRARY_LIMIT)
        .map_err(|_| AiError::Unavailable)?
        .into_iter()
        .filter(|title| !dismissed.contains(&title.key()) && !active_keys.contains(&title.key()))
        .collect::<Vec<_>>();
    let user = prompts::refine_library_user_message(prompts, change, current, &remaining);
    let request = StreamRequest {
        system: prompts::REFINE_LIBRARY_SYSTEM,
        user: &user,
        web_search: false,
        max_tokens: REFINE_MAX_TOKENS,
    };
    let mut parser = LineParser::default();
    let mut current_brief = brief;
    let mut selected = HashSet::new();
    let mut checked = 0usize;

    let mut handle = |item: StreamItem| match item {
        StreamItem::Brief(parsed) => {
            let fallback = prompts.first().map_or(change, String::as_str);
            let normalized = parsed.normalized(fallback);
            emit(RunUpdate::Brief(normalized.clone()));
            current_brief = Some(normalized);
        }
        StreamItem::DropIndex(index) => {
            if let Some(dropped) = index.checked_sub(1).and_then(|i| current.get(i)) {
                let key = dropped.title.key();
                if active_keys.remove(&key) {
                    emit(RunUpdate::Dropped(key));
                }
            }
        }
        StreamItem::SelectIndex { index, fit, reason }
            if fit >= 3 && active_keys.len() < MAX_PICKS =>
        {
            if let Some(title) = index.checked_sub(1).and_then(|i| remaining.get(i))
                && selected.insert(title.key())
                && active_keys.insert(title.key())
            {
                checked += 1;
                emit(RunUpdate::Checked(checked));
                emit(RunUpdate::Found(AskTitle {
                    title: title.clone(),
                    reason,
                    fit,
                }));
            }
        }
        _ => {}
    };

    ai::stream(config, &request, cancel, &mut |event| {
        if let StreamEvent::Text(chunk) = event {
            for item in parser.push(&chunk) {
                handle(item);
            }
        }
    })?;
    for item in parser.finish() {
        handle(item);
    }
    Ok(RunOutcome {
        brief: current_brief,
        web_search_note: None,
    })
}
