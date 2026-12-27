use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};

use crate::companion::CompanionSession;
use crate::integrations::ai::{
    self, AiError, AiSource, ProviderConfig, StreamEvent, StreamRequest,
};
use crate::jellyfin::api::ApiError;
use crate::jellyfin::session::SessionScope;
use crate::library::Library;

use super::ask::{self, AskTitle, DiscoveryScope, MAX_PICKS, Pick};
use super::brief::DiscoveryBrief;
use super::lines::{LineParser, StreamItem, StreamPick};
use super::prompts;
use super::rank;
use super::{DiscoveryTitle, TitleMedia, TitleRef};

const SEARCH_WORKERS: usize = 8;
const DEEPEN_SEEDS: usize = 10;
const DEEPEN_POOL_CAP: usize = 80;
const DEEPEN_MAX_ROUNDS: usize = 2;
const DEEPEN_MIN_GAIN: usize = 5;
const LIBRARY_LIMIT: usize = 250;
const RECALL_MAX_TOKENS: u32 = 8_000;
const RESEARCH_MAX_TOKENS: u32 = 16_000;
const DEEPEN_MAX_TOKENS: u32 = 8_000;
const REFINE_MAX_TOKENS: u32 = 12_000;

pub enum RunMode {
    Fresh {
        prompt: String,
        seed_title: Option<String>,
        scope: DiscoveryScope,
        web_search: bool,
        taste: Vec<(String, Option<i64>, TitleMedia)>,
    },
    Refine {
        prompts: Vec<String>,
        change: String,
        current: Vec<AskTitle>,
        brief: Option<DiscoveryBrief>,
        web_search: bool,
    },
    Deepen {
        prompt: String,
        brief: DiscoveryBrief,
        current: Vec<AskTitle>,
    },
}

pub enum RunUpdate {
    Phase(RunPhase),
    Brief(DiscoveryBrief),
    Searching(String),
    Checked(usize),
    Found(AskTitle),
    Dropped(TitleRef),
    Source(AiSource),
    Note(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunPhase {
    Planning,
    Researching,
    Deepening,
    Verifying,
}

pub struct RunOutcome {
    pub brief: Option<DiscoveryBrief>,
    pub web_search_note: Option<String>,
}

#[allow(
    clippy::too_many_arguments,
    reason = "dispatches discovery run mode with shared service handles"
)]
pub fn execute<F>(
    config: &ProviderConfig,
    companion: &CompanionSession,
    library: &Library,
    scope: &SessionScope,
    dismissed: &HashSet<TitleRef>,
    mode: RunMode,
    cancel: &AtomicBool,
    emit: F,
) -> Result<RunOutcome, AiError>
where
    F: Fn(RunUpdate) + Send + Sync,
{
    match mode {
        RunMode::Fresh {
            prompt,
            seed_title,
            scope: discovery_scope,
            web_search,
            taste,
        } => {
            if discovery_scope == DiscoveryScope::Library {
                execute_library(config, library, dismissed, &prompt, cancel, &emit)
            } else {
                execute_fresh(
                    config,
                    companion,
                    scope,
                    dismissed,
                    &prompt,
                    seed_title.as_deref(),
                    web_search,
                    &taste,
                    cancel,
                    &emit,
                )
            }
        }
        RunMode::Refine {
            prompts,
            change,
            current,
            brief,
            web_search,
        } => execute_refine(
            config, companion, scope, dismissed, &prompts, &change, &current, brief, web_search,
            cancel, &emit,
        ),
        RunMode::Deepen {
            prompt,
            brief,
            current,
        } => execute_deepen_only(
            config, companion, scope, dismissed, &prompt, brief, &current, cancel, &emit,
        ),
    }
}

fn execute_library<F>(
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

struct SharedState {
    brief: Mutex<Option<DiscoveryBrief>>,
    confirmed: Mutex<Vec<AskTitle>>,
    confirmed_keys: Mutex<HashSet<TitleRef>>,
    queued_picks: Mutex<HashSet<(TitleMedia, String, i64)>>,
    checked: AtomicUsize,
    seen_sources: Mutex<HashSet<String>>,
    web_search_note: Mutex<Option<String>>,
}

impl SharedState {
    fn new(
        dismissed: &HashSet<TitleRef>,
        existing: &[AskTitle],
        brief: Option<DiscoveryBrief>,
    ) -> Self {
        let mut confirmed_keys = dismissed.clone();
        for item in existing {
            confirmed_keys.insert(item.title.key());
        }
        Self {
            brief: Mutex::new(brief),
            confirmed: Mutex::new(existing.to_vec()),
            confirmed_keys: Mutex::new(confirmed_keys),
            queued_picks: Mutex::new(HashSet::new()),
            checked: AtomicUsize::new(0),
            seen_sources: Mutex::new(HashSet::new()),
            web_search_note: Mutex::new(None),
        }
    }

    fn confirmed_count(&self) -> usize {
        self.confirmed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
    }

    fn covered_names(&self) -> Vec<String> {
        self.confirmed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .take(80)
            .map(|item| match item.title.year {
                Some(year) => format!("{} ({year})", item.title.title),
                None => item.title.title.clone(),
            })
            .collect()
    }

    fn current_brief(&self) -> Option<DiscoveryBrief> {
        self.brief
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn set_brief(&self, brief: DiscoveryBrief) {
        *self
            .brief
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(brief);
    }

    fn try_queue_pick(&self, pick: &Pick) -> bool {
        if pick.fit < 3 || self.confirmed_count() >= MAX_PICKS {
            return false;
        }
        let key = ask::normalized_pick_key(pick);
        self.queued_picks
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(key)
    }

    fn record_confirmed(&self, item: AskTitle) -> bool {
        let mut keys = self
            .confirmed_keys
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut list = self
            .confirmed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if list.len() >= MAX_PICKS || !keys.insert(item.title.key()) {
            return false;
        }
        drop(keys);
        list.push(item);
        true
    }

    fn record_source(&self, source: &AiSource) -> bool {
        self.seen_sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(source.url.clone())
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "orchestrates fresh multi-stage discovery with shared handles"
)]
fn execute_fresh<F>(
    config: &ProviderConfig,
    companion: &CompanionSession,
    scope: &SessionScope,
    dismissed: &HashSet<TitleRef>,
    prompt: &str,
    seed_title: Option<&str>,
    web_search: bool,
    taste: &[(String, Option<i64>, TitleMedia)],
    cancel: &AtomicBool,
    emit: &F,
) -> Result<RunOutcome, AiError>
where
    F: Fn(RunUpdate) + Send + Sync,
{
    emit(RunUpdate::Phase(RunPhase::Planning));
    let state = Arc::new(SharedState::new(dismissed, &[], None));
    let use_web = web_search && config.kind.supports_web_search();

    let (recall_res, research_res) = std::thread::scope(|threads| {
        let (pick_tx, pick_rx) = mpsc::channel::<Pick>();
        let pick_rx = Arc::new(Mutex::new(pick_rx));
        let mut workers = Vec::with_capacity(SEARCH_WORKERS);
        for _ in 0..SEARCH_WORKERS {
            let rx = pick_rx.clone();
            let worker_state = state.clone();
            workers.push(threads.spawn(move || {
                run_verifier_worker(companion, scope, &rx, &worker_state, cancel, emit);
            }));
        }

        let (brief_tx, brief_rx) = mpsc::channel::<(DiscoveryBrief, Vec<String>)>();
        let research_tx = pick_tx.clone();
        let research_state = state.clone();
        let research_handle = threads.spawn(move || {
            let Ok((brief, covered)) = brief_rx.recv() else {
                return Ok(());
            };
            if !use_web || cancel.load(Ordering::Relaxed) {
                return Ok(());
            }
            emit(RunUpdate::Phase(RunPhase::Researching));
            run_research_stage(
                config,
                prompt,
                &brief,
                &covered,
                &research_state,
                &research_tx,
                cancel,
                emit,
            )
        });

        let recall_user = prompts::recall_user_message(prompt, seed_title, taste);
        let recall_res = run_recall_stage(
            config,
            prompt,
            &recall_user,
            &state,
            &pick_tx,
            Some(brief_tx),
            cancel,
            emit,
        );
        drop(pick_tx);

        let research_res = research_handle.join().unwrap_or(Ok(()));
        emit(RunUpdate::Phase(RunPhase::Verifying));
        for worker in workers {
            let _ = worker.join();
        }
        (recall_res, research_res)
    });

    if let Err(error) = recall_res
        && state.confirmed_count() == 0
    {
        return Err(error);
    }
    if let Err(error) = research_res
        && state.confirmed_count() == 0
    {
        return Err(error);
    }

    let brief = state
        .current_brief()
        .unwrap_or_else(|| DiscoveryBrief::default().normalized(prompt));
    if !cancel.load(Ordering::Relaxed)
        && state.confirmed_count() > 0
        && state.confirmed_count() < MAX_PICKS
    {
        run_deepen_rounds(
            config, companion, scope, prompt, &brief, &state, cancel, emit,
        );
    }

    Ok(RunOutcome {
        brief: Some(brief),
        web_search_note: state
            .web_search_note
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone(),
    })
}

#[allow(
    clippy::too_many_arguments,
    reason = "runs streaming recall and forwards picks to verifier"
)]
fn run_recall_stage<F>(
    config: &ProviderConfig,
    prompt: &str,
    user_message: &str,
    state: &SharedState,
    pick_tx: &mpsc::Sender<Pick>,
    mut brief_tx: Option<mpsc::Sender<(DiscoveryBrief, Vec<String>)>>,
    cancel: &AtomicBool,
    emit: &F,
) -> Result<(), AiError>
where
    F: Fn(RunUpdate) + Send + Sync,
{
    let request = StreamRequest {
        system: prompts::RECALL_SYSTEM,
        user: user_message,
        web_search: false,
        max_tokens: RECALL_MAX_TOKENS,
    };
    let mut parser = LineParser::default();
    let mut recall_titles = Vec::new();
    let mut brief_sent = false;

    let mut process = |item: StreamItem| match item {
        StreamItem::Brief(parsed) => {
            let normalized = parsed.normalized(prompt);
            state.set_brief(normalized.clone());
            emit(RunUpdate::Brief(normalized.clone()));
            if !brief_sent && let Some(tx) = brief_tx.take() {
                brief_sent = true;
                let _ = tx.send((normalized, Vec::new()));
            }
        }
        StreamItem::Pick(parsed) => {
            recall_titles.push(format!("{} ({})", parsed.title, parsed.year));
            enqueue_stream_pick(parsed, state, pick_tx);
        }
        _ => {}
    };

    let result = ai::stream(config, &request, cancel, &mut |event| {
        if let StreamEvent::Text(chunk) = event {
            for item in parser.push(&chunk) {
                process(item);
            }
        }
    });
    for item in parser.finish() {
        process(item);
    }
    if !brief_sent && let Some(tx) = brief_tx.take() {
        let fallback = DiscoveryBrief::default().normalized(prompt);
        state.set_brief(fallback.clone());
        emit(RunUpdate::Brief(fallback.clone()));
        let _ = tx.send((fallback, recall_titles));
    }
    result
}

#[allow(
    clippy::too_many_arguments,
    reason = "runs web research stage with fallback on tool rejection"
)]
fn run_research_stage<F>(
    config: &ProviderConfig,
    prompt: &str,
    brief: &DiscoveryBrief,
    initial_covered: &[String],
    state: &SharedState,
    pick_tx: &mpsc::Sender<Pick>,
    cancel: &AtomicBool,
    emit: &F,
) -> Result<(), AiError>
where
    F: Fn(RunUpdate) + Send + Sync,
{
    let mut covered = initial_covered.to_vec();
    for name in state.covered_names() {
        if !covered.contains(&name) {
            covered.push(name);
        }
    }
    let user = prompts::research_user_message(prompt, brief, &covered);
    let request = StreamRequest {
        system: prompts::RESEARCH_SYSTEM,
        user: &user,
        web_search: true,
        max_tokens: RESEARCH_MAX_TOKENS,
    };
    let mut parser = LineParser::default();
    let result = ai::stream(config, &request, cancel, &mut |event| match event {
        StreamEvent::Text(chunk) => {
            for item in parser.push(&chunk) {
                if let StreamItem::Pick(parsed) = item {
                    enqueue_stream_pick(parsed, state, pick_tx);
                }
            }
        }
        StreamEvent::Searching(query) => emit(RunUpdate::Searching(query)),
        StreamEvent::Source(source) => {
            if state.record_source(&source) {
                emit(RunUpdate::Source(source));
            }
        }
    });
    for item in parser.finish() {
        if let StreamItem::Pick(parsed) = item {
            enqueue_stream_pick(parsed, state, pick_tx);
        }
    }
    match result {
        Err(AiError::WebSearchUnsupported) => {
            let note = "Searched without web".to_string();
            *state
                .web_search_note
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(note.clone());
            emit(RunUpdate::Note(note));
            Ok(())
        }
        other => other,
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "runs catalog deepening rounds using Seerr related titles"
)]
fn run_deepen_rounds<F>(
    config: &ProviderConfig,
    companion: &CompanionSession,
    scope: &SessionScope,
    prompt: &str,
    brief: &DiscoveryBrief,
    state: &Arc<SharedState>,
    cancel: &AtomicBool,
    emit: &F,
) where
    F: Fn(RunUpdate) + Send + Sync,
{
    let mut used_seeds = HashSet::new();
    for _ in 0..DEEPEN_MAX_ROUNDS {
        if cancel.load(Ordering::Relaxed) || state.confirmed_count() >= MAX_PICKS {
            break;
        }
        let seeds = pick_deepen_seeds(state, &mut used_seeds);
        if seeds.is_empty() {
            break;
        }
        emit(RunUpdate::Phase(RunPhase::Deepening));
        let pool = fetch_related_pool(companion, scope, &seeds, brief, state, cancel);
        if pool.len() < 4 || cancel.load(Ordering::Relaxed) {
            break;
        }
        let before = state.confirmed_count();
        let covered = state.covered_names();
        let user = prompts::deepen_user_message(prompt, brief, &covered, &pool);
        let request = StreamRequest {
            system: prompts::DEEPEN_SYSTEM,
            user: &user,
            web_search: false,
            max_tokens: DEEPEN_MAX_TOKENS,
        };
        let _ = run_deepen_stream(
            config, companion, scope, &request, &pool, state, cancel, emit,
        );
        let gained = state.confirmed_count().saturating_sub(before);
        if gained < DEEPEN_MIN_GAIN {
            break;
        }
    }
}

fn pick_deepen_seeds(state: &SharedState, used: &mut HashSet<TitleRef>) -> Vec<TitleRef> {
    let mut snapshot = state
        .confirmed
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    snapshot.sort_by(|left, right| {
        right
            .fit
            .cmp(&left.fit)
            .then_with(|| rank::compare_weighted_rating(&left.title, &right.title))
    });
    snapshot
        .into_iter()
        .map(|item| item.title.key())
        .filter(|key| used.insert(*key))
        .take(DEEPEN_SEEDS)
        .collect()
}

fn fetch_related_pool(
    companion: &CompanionSession,
    scope: &SessionScope,
    seeds: &[TitleRef],
    brief: &DiscoveryBrief,
    state: &SharedState,
    cancel: &AtomicBool,
) -> Vec<DiscoveryTitle> {
    let related = std::thread::scope(|threads| {
        seeds
            .iter()
            .take(SEARCH_WORKERS)
            .map(|seed| {
                threads.spawn(move || {
                    if cancel.load(Ordering::Relaxed) {
                        return Vec::new();
                    }
                    companion
                        .related_titles(scope, *seed)
                        .unwrap_or_else(|_| Vec::new())
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .flat_map(|handle| handle.join().unwrap_or_else(|_| Vec::new()))
            .collect::<Vec<_>>()
    });
    let known = state
        .confirmed_keys
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let mut seen = known;
    let mut pool = Vec::new();
    for title in related {
        if brief.matches(&title) && seen.insert(title.key()) {
            pool.push(title);
            if pool.len() >= DEEPEN_POOL_CAP {
                break;
            }
        }
    }
    pool
}

#[allow(
    clippy::too_many_arguments,
    reason = "streams deepen selections and verifies extra picks"
)]
fn run_deepen_stream<F>(
    config: &ProviderConfig,
    companion: &CompanionSession,
    scope: &SessionScope,
    request: &StreamRequest<'_>,
    pool: &[DiscoveryTitle],
    state: &Arc<SharedState>,
    cancel: &AtomicBool,
    emit: &F,
) -> Result<(), AiError>
where
    F: Fn(RunUpdate) + Send + Sync,
{
    std::thread::scope(|threads| {
        let (pick_tx, pick_rx) = mpsc::channel::<Pick>();
        let pick_rx = Arc::new(Mutex::new(pick_rx));
        let mut workers = Vec::with_capacity(SEARCH_WORKERS);
        for _ in 0..SEARCH_WORKERS {
            let rx = pick_rx.clone();
            let worker_state = state.clone();
            workers.push(threads.spawn(move || {
                run_verifier_worker(companion, scope, &rx, &worker_state, cancel, emit);
            }));
        }
        let mut parser = LineParser::default();
        let handle_item = |item: StreamItem| match item {
            StreamItem::SelectIndex { index, fit, reason } if fit >= 3 => {
                if let Some(title) = index.checked_sub(1).and_then(|i| pool.get(i)) {
                    let asked = AskTitle {
                        title: title.clone(),
                        reason,
                        fit,
                    };
                    if state.record_confirmed(asked.clone()) {
                        let checked = state.checked.fetch_add(1, Ordering::Relaxed) + 1;
                        emit(RunUpdate::Checked(checked));
                        emit(RunUpdate::Found(asked));
                    }
                }
            }
            StreamItem::Pick(parsed) => enqueue_stream_pick(parsed, state, &pick_tx),
            _ => {}
        };
        let result = ai::stream(config, request, cancel, &mut |event| {
            if let StreamEvent::Text(chunk) = event {
                for item in parser.push(&chunk) {
                    handle_item(item);
                }
            }
        });
        for item in parser.finish() {
            handle_item(item);
        }
        drop(pick_tx);
        for worker in workers {
            let _ = worker.join();
        }
        result
    })
}

#[allow(
    clippy::too_many_arguments,
    reason = "refines existing discovery list in place"
)]
fn execute_refine<F>(
    config: &ProviderConfig,
    companion: &CompanionSession,
    scope: &SessionScope,
    dismissed: &HashSet<TitleRef>,
    prompts: &[String],
    change: &str,
    current: &[AskTitle],
    brief: Option<DiscoveryBrief>,
    web_search: bool,
    cancel: &AtomicBool,
    emit: &F,
) -> Result<RunOutcome, AiError>
where
    F: Fn(RunUpdate) + Send + Sync,
{
    emit(RunUpdate::Phase(RunPhase::Researching));
    let state = Arc::new(SharedState::new(dismissed, current, brief));
    let user = prompts::refine_user_message(prompts, change, current);
    let request = StreamRequest {
        system: prompts::REFINE_SYSTEM,
        user: &user,
        web_search: web_search && config.kind.supports_web_search(),
        max_tokens: REFINE_MAX_TOKENS,
    };

    let result = std::thread::scope(|threads| {
        let (pick_tx, pick_rx) = mpsc::channel::<Pick>();
        let pick_rx = Arc::new(Mutex::new(pick_rx));
        let mut workers = Vec::with_capacity(SEARCH_WORKERS);
        for _ in 0..SEARCH_WORKERS {
            let rx = pick_rx.clone();
            let worker_state = state.clone();
            workers.push(threads.spawn(move || {
                run_verifier_worker(companion, scope, &rx, &worker_state, cancel, emit);
            }));
        }
        let mut parser = LineParser::default();
        let handle_item = |item: StreamItem| match item {
            StreamItem::Brief(parsed) => {
                let fallback = prompts.first().map(String::as_str).unwrap_or(change);
                let normalized = parsed.normalized(fallback);
                state.set_brief(normalized.clone());
                emit(RunUpdate::Brief(normalized));
            }
            StreamItem::DropIndex(index) => {
                if let Some(dropped) = index.checked_sub(1).and_then(|i| current.get(i)) {
                    let key = dropped.title.key();
                    state
                        .confirmed
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .retain(|entry| entry.title.key() != key);
                    emit(RunUpdate::Dropped(key));
                }
            }
            StreamItem::Pick(parsed) => enqueue_stream_pick(parsed, &state, &pick_tx),
            _ => {}
        };
        let stream_res = ai::stream(config, &request, cancel, &mut |event| match event {
            StreamEvent::Text(chunk) => {
                for item in parser.push(&chunk) {
                    handle_item(item);
                }
            }
            StreamEvent::Searching(query) => emit(RunUpdate::Searching(query)),
            StreamEvent::Source(source) => {
                if state.record_source(&source) {
                    emit(RunUpdate::Source(source));
                }
            }
        });
        for item in parser.finish() {
            handle_item(item);
        }
        drop(pick_tx);
        for worker in workers {
            let _ = worker.join();
        }
        stream_res
    });

    if let Err(AiError::WebSearchUnsupported) = result {
        let note = "Searched without web".to_string();
        emit(RunUpdate::Note(note.clone()));
        return execute_refine(
            config,
            companion,
            scope,
            dismissed,
            prompts,
            change,
            current,
            state.current_brief(),
            false,
            cancel,
            emit,
        )
        .map(|mut outcome| {
            outcome.web_search_note = Some(note);
            outcome
        });
    }
    result?;
    Ok(RunOutcome {
        brief: state.current_brief(),
        web_search_note: None,
    })
}

#[allow(
    clippy::too_many_arguments,
    reason = "runs explicit deepen round on existing discovery"
)]
fn execute_deepen_only<F>(
    config: &ProviderConfig,
    companion: &CompanionSession,
    scope: &SessionScope,
    dismissed: &HashSet<TitleRef>,
    prompt: &str,
    brief: DiscoveryBrief,
    current: &[AskTitle],
    cancel: &AtomicBool,
    emit: &F,
) -> Result<RunOutcome, AiError>
where
    F: Fn(RunUpdate) + Send + Sync,
{
    let state = Arc::new(SharedState::new(dismissed, current, Some(brief.clone())));
    run_deepen_rounds(
        config, companion, scope, prompt, &brief, &state, cancel, emit,
    );
    Ok(RunOutcome {
        brief: Some(brief),
        web_search_note: None,
    })
}

fn enqueue_stream_pick(parsed: StreamPick, state: &SharedState, pick_tx: &mpsc::Sender<Pick>) {
    let pick = Pick {
        title: parsed.title,
        original_title: parsed.original_title,
        year: parsed.year,
        media_type: parsed.media_type,
        fit: parsed.fit,
        reason: parsed.reason,
    };
    if state.try_queue_pick(&pick) {
        let _ = pick_tx.send(pick);
    }
}

fn run_verifier_worker<F>(
    companion: &CompanionSession,
    scope: &SessionScope,
    rx: &Mutex<mpsc::Receiver<Pick>>,
    state: &SharedState,
    cancel: &AtomicBool,
    emit: &F,
) where
    F: Fn(RunUpdate) + Send + Sync,
{
    loop {
        if cancel.load(Ordering::Relaxed) || state.confirmed_count() >= MAX_PICKS {
            break;
        }
        let next = rx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .recv();
        let Ok(pick) = next else {
            break;
        };
        if cancel.load(Ordering::Relaxed) || state.confirmed_count() >= MAX_PICKS {
            break;
        }
        let confirmed = confirm_single_pick(companion, scope, &pick);
        let checked = state.checked.fetch_add(1, Ordering::Relaxed) + 1;
        emit(RunUpdate::Checked(checked));
        let Some(title) = confirmed else {
            continue;
        };
        if let Some(brief) = state.current_brief()
            && !brief.matches(&title)
        {
            continue;
        }
        let asked = AskTitle {
            title,
            reason: pick.reason,
            fit: pick.fit,
        };
        if state.record_confirmed(asked.clone()) {
            emit(RunUpdate::Found(asked));
        }
    }
}

fn confirm_single_pick(
    companion: &CompanionSession,
    scope: &SessionScope,
    pick: &Pick,
) -> Option<DiscoveryTitle> {
    let primary_term = ask::sanitize_search_term(&pick.title);
    if !primary_term.is_empty()
        && let Ok(candidates) = search_with_retry(companion, scope, &primary_term)
        && let Some(found) = ask::confirmed(pick, candidates)
    {
        return Some(found);
    }
    let original_term = ask::sanitize_search_term(&pick.original_title);
    if !original_term.is_empty()
        && ask::plain(&original_term) != ask::plain(&primary_term)
        && let Ok(candidates) = search_with_retry(companion, scope, &original_term)
    {
        return ask::confirmed(pick, candidates);
    }
    None
}

fn search_with_retry(
    companion: &CompanionSession,
    scope: &SessionScope,
    query: &str,
) -> Result<Vec<DiscoveryTitle>, ApiError> {
    match companion.find_titles(scope, query) {
        Ok(titles) => Ok(titles),
        Err(ApiError::AccountChanged | ApiError::Unauthorized | ApiError::Cancelled) => {
            Err(ApiError::AccountChanged)
        }
        Err(_) => companion.find_titles(scope, query),
    }
}
