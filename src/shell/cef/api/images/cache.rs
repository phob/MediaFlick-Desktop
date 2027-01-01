use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Condvar, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use crate::app::services::Services;
use crate::jellyfin::session::SessionScope;
use crate::preferences::AccountKey;
use crate::shell::cef::api::{ApiRequest, ApiResponse, stale_account_response};

static IMAGE_TEMPORARIES: AtomicUsize = AtomicUsize::new(0);
static PRUNE_RUNNING: AtomicBool = AtomicBool::new(false);

const IMAGE_CACHE_LIMITS: DiskLimits = DiskLimits {
    bytes: 1024 * 1024 * 1024,
    files: 50_000,
};
const PRUNE_EVERY_BYTES: u64 = 16 * 1024 * 1024;
const USE_RECORD_INTERVAL: Duration = Duration::from_secs(24 * 3600);
const RAM_CACHE_MAX_BYTES: usize = 48 * 1024 * 1024;
const RAM_CACHE_MAX_ENTRY_BYTES: usize = 4 * 1024 * 1024;
const IMAGE_WRITER_QUEUE_CAP: usize = 512;
const DISOWN_QUEUE_CAP: usize = 128;
const DISOWN_CHECK_COOLDOWN: Duration = Duration::from_secs(30);
const DISOWN_CACHE_MAX_ENTRIES: usize = 1_024;
const FLIGHT_WAIT_POLL: Duration = Duration::from_millis(25);

pub(super) struct DiskLimits {
    pub(super) bytes: u64,
    pub(super) files: usize,
}

struct RamImageEntry {
    bytes: Arc<[u8]>,
    content_type: Cow<'static, str>,
    stamp: u64,
    inserted_at: Instant,
    use_record_due: Instant,
}

pub(super) struct ImageMemoryCache {
    entries: HashMap<String, RamImageEntry>,
    lru: BTreeMap<u64, String>,
    total_bytes: usize,
    next_stamp: u64,
    max_bytes: usize,
    max_entry_bytes: usize,
}

impl Default for ImageMemoryCache {
    fn default() -> Self {
        Self::with_limits(RAM_CACHE_MAX_BYTES, RAM_CACHE_MAX_ENTRY_BYTES)
    }
}

impl ImageMemoryCache {
    pub(super) fn with_limits(max_bytes: usize, max_entry_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            lru: BTreeMap::new(),
            total_bytes: 0,
            next_stamp: 0,
            max_bytes,
            max_entry_bytes,
        }
    }

    pub(super) fn contains(&self, key: &str) -> bool {
        self.entries.contains_key(key)
    }

    pub(super) fn get(
        &mut self,
        key: &str,
        max_age: Option<Duration>,
    ) -> Option<(Arc<[u8]>, Cow<'static, str>)> {
        let expired = self
            .entries
            .get(key)
            .is_some_and(|entry| max_age.is_some_and(|limit| entry.inserted_at.elapsed() > limit));
        if expired {
            self.remove(key);
            return None;
        }
        let next_stamp = self.next_stamp.wrapping_add(1);
        self.next_stamp = next_stamp;
        let entry = self.entries.get_mut(key)?;
        let old_stamp = entry.stamp;
        entry.stamp = next_stamp;
        let bytes = Arc::clone(&entry.bytes);
        let content_type = entry.content_type.clone();
        self.lru.remove(&old_stamp);
        self.lru.insert(next_stamp, key.to_string());
        Some((bytes, content_type))
    }

    fn take_due_use_record(&mut self, key: &str) -> bool {
        let now = Instant::now();
        let Some(entry) = self
            .entries
            .get_mut(key)
            .filter(|entry| entry.use_record_due <= now)
        else {
            return false;
        };
        entry.use_record_due = now + USE_RECORD_INTERVAL;
        true
    }

    pub(super) fn insert(
        &mut self,
        key: String,
        bytes: Arc<[u8]>,
        content_type: Cow<'static, str>,
    ) {
        let size = bytes.len();
        if size == 0 || size > self.max_entry_bytes {
            return;
        }
        self.remove(&key);
        while self.total_bytes.saturating_add(size) > self.max_bytes {
            let Some((oldest_stamp, oldest_key)) = self
                .lru
                .first_key_value()
                .map(|(stamp, oldest)| (*stamp, oldest.clone()))
            else {
                break;
            };
            self.lru.remove(&oldest_stamp);
            if let Some(removed) = self.entries.remove(&oldest_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
            }
        }
        let stamp = self.next_stamp.wrapping_add(1);
        self.next_stamp = stamp;
        self.total_bytes = self.total_bytes.saturating_add(size);
        self.lru.insert(stamp, key.clone());
        let now = Instant::now();
        self.entries.insert(
            key,
            RamImageEntry {
                bytes,
                content_type,
                stamp,
                inserted_at: now,
                use_record_due: now + USE_RECORD_INTERVAL,
            },
        );
    }

    fn remove(&mut self, key: &str) {
        if let Some(removed) = self.entries.remove(key) {
            self.lru.remove(&removed.stamp);
            self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
        }
    }
}

static IMAGE_RAM_CACHE: LazyLock<Mutex<ImageMemoryCache>> =
    LazyLock::new(|| Mutex::new(ImageMemoryCache::default()));

pub(super) fn ram_contains(key: &str) -> bool {
    IMAGE_RAM_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .contains(key)
}

pub(super) fn ram_get(
    key: &str,
    max_age: Option<Duration>,
) -> Option<(Arc<[u8]>, Cow<'static, str>)> {
    IMAGE_RAM_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(key, max_age)
}

pub(super) fn ram_get_recording_use(
    key: &str,
    cache_path: &Path,
) -> Option<(Arc<[u8]>, Cow<'static, str>)> {
    let mut cache = IMAGE_RAM_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let image = cache.get(key, None)?;
    let record_due = cache.take_due_use_record(key);
    drop(cache);
    if record_due {
        let _ = record_use(cache_path);
    }
    Some(image)
}

#[cfg(test)]
pub(super) fn age_ram_entry(key: &str, age: Duration) {
    IMAGE_RAM_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entries
        .get_mut(key)
        .expect("RAM entry to age")
        .use_record_due -= age;
}

pub(super) fn ram_insert(key: String, bytes: Arc<[u8]>, content_type: Cow<'static, str>) {
    IMAGE_RAM_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(key, bytes, content_type);
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct InFlightImageKey {
    generation: u64,
    account: AccountKey,
    cache_key: String,
}

#[derive(Clone)]
enum FlightOutcome {
    Hit {
        bytes: Arc<[u8]>,
        content_type: Cow<'static, str>,
    },
    Failed(ApiResponse),
    Aborted,
}

enum FlightState {
    Running,
    Finished(FlightOutcome),
}

struct ImageFlight {
    id: u64,
    state: Mutex<FlightState>,
    finished: Condvar,
}

impl ImageFlight {
    fn new(id: u64) -> Self {
        Self {
            id,
            state: Mutex::new(FlightState::Running),
            finished: Condvar::new(),
        }
    }

    fn complete(&self, outcome: FlightOutcome) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        *state = FlightState::Finished(outcome);
        drop(state);
        self.finished.notify_all();
    }

    fn wait_step(&self) -> Option<FlightOutcome> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if let FlightState::Finished(outcome) = &*state {
            let outcome = outcome.clone();
            drop(state);
            return Some(outcome);
        }
        state = self
            .finished
            .wait_timeout(state, FLIGHT_WAIT_POLL)
            .unwrap_or_else(PoisonError::into_inner)
            .0;
        let outcome = match &*state {
            FlightState::Finished(outcome) => Some(outcome.clone()),
            FlightState::Running => None,
        };
        drop(state);
        outcome
    }

    fn wait(
        &self,
        services: &Services,
        scope: &SessionScope,
        request: &ApiRequest,
    ) -> Result<FlightOutcome, ApiResponse> {
        loop {
            if request.is_cancelled() {
                return Err(ApiResponse::error(499, "the browser abandoned the request"));
            }
            if !services.session.scope_is_current(scope) {
                return Err(stale_account_response());
            }
            if let Some(outcome) = self.wait_step() {
                return Ok(outcome);
            }
        }
    }
}

#[derive(Default)]
struct InFlightMap {
    next_id: u64,
    entries: HashMap<InFlightImageKey, Arc<ImageFlight>>,
}

#[derive(Default)]
pub(super) struct InFlightImages {
    active: Mutex<InFlightMap>,
    #[cfg(test)]
    waiter_claims: (Mutex<usize>, Condvar),
}

struct ImageFlightGuard<'a> {
    coordinator: &'a InFlightImages,
    key: InFlightImageKey,
    flight: Arc<ImageFlight>,
    finished: bool,
}

impl ImageFlightGuard<'_> {
    fn finish(mut self, outcome: FlightOutcome) {
        self.release(outcome);
        self.finished = true;
    }

    fn release(&mut self, outcome: FlightOutcome) {
        let mut active = self
            .coordinator
            .active
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if active
            .entries
            .get(&self.key)
            .is_some_and(|entry| entry.id == self.flight.id)
        {
            active.entries.remove(&self.key);
        }
        drop(active);
        self.flight.complete(outcome);
    }
}

impl Drop for ImageFlightGuard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.release(FlightOutcome::Aborted);
            self.finished = true;
        }
    }
}

enum FlightClaim<'a> {
    Leader(ImageFlightGuard<'a>),
    Waiter(Arc<ImageFlight>),
}

impl InFlightImages {
    fn claim(&self, key: InFlightImageKey) -> FlightClaim<'_> {
        let mut active = self.active.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(existing) = active.entries.get(&key) {
            let flight = Arc::clone(existing);
            drop(active);
            #[cfg(test)]
            {
                let mut count = self
                    .waiter_claims
                    .0
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                *count += 1;
                drop(count);
                self.waiter_claims.1.notify_all();
            }
            return FlightClaim::Waiter(flight);
        }
        active.next_id = active.next_id.wrapping_add(1);
        let flight = Arc::new(ImageFlight::new(active.next_id));
        active.entries.insert(key.clone(), Arc::clone(&flight));
        drop(active);
        FlightClaim::Leader(ImageFlightGuard {
            coordinator: self,
            key,
            flight,
            finished: false,
        })
    }

    pub(super) fn run(
        &self,
        services: &Services,
        scope: &SessionScope,
        request: &ApiRequest,
        cache_key: &str,
        fetch: impl Fn() -> Result<(Arc<[u8]>, Cow<'static, str>), ApiResponse>,
    ) -> Result<(Arc<[u8]>, Cow<'static, str>), ApiResponse> {
        for _ in 0..2 {
            let key = InFlightImageKey {
                generation: scope.generation(),
                account: scope.account().clone(),
                cache_key: cache_key.to_string(),
            };
            match self.claim(key) {
                FlightClaim::Leader(guard) => match fetch() {
                    Ok((bytes, content_type)) => {
                        guard.finish(FlightOutcome::Hit {
                            bytes: Arc::clone(&bytes),
                            content_type: content_type.clone(),
                        });
                        return Ok((bytes, content_type));
                    }
                    Err(response) => {
                        if response.status == 499 {
                            guard.finish(FlightOutcome::Aborted);
                        } else {
                            guard.finish(FlightOutcome::Failed(response.clone()));
                        }
                        return Err(response);
                    }
                },
                FlightClaim::Waiter(flight) => match flight.wait(services, scope, request)? {
                    FlightOutcome::Hit {
                        bytes,
                        content_type,
                    } => return Ok((bytes, content_type)),
                    FlightOutcome::Failed(response) => return Err(response),
                    FlightOutcome::Aborted => {}
                },
            }
        }
        fetch()
    }

    #[cfg(test)]
    pub(super) fn wait_for_waiters(&self, expected: usize, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut count = self
            .waiter_claims
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        while *count < expected {
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                return false;
            };
            let (next, result) = self
                .waiter_claims
                .1
                .wait_timeout(count, remaining)
                .unwrap_or_else(PoisonError::into_inner);
            count = next;
            if result.timed_out() && *count < expected {
                return false;
            }
        }
        true
    }
}

static IN_FLIGHT_IMAGES: LazyLock<InFlightImages> = LazyLock::new(InFlightImages::default);

pub(super) fn run_single_flight(
    services: &Services,
    scope: &SessionScope,
    request: &ApiRequest,
    cache_key: &str,
    fetch: impl Fn() -> Result<(Arc<[u8]>, Cow<'static, str>), ApiResponse>,
) -> Result<(Arc<[u8]>, Cow<'static, str>), ApiResponse> {
    IN_FLIGHT_IMAGES.run(services, scope, request, cache_key, fetch)
}

struct ImageWriteJob {
    path: PathBuf,
    bytes: Arc<[u8]>,
    #[cfg(test)]
    ack: Option<SyncSender<()>>,
}

#[derive(Default)]
struct PruneSchedule {
    written_since_prune: HashMap<PathBuf, u64>,
}

impl PruneSchedule {
    fn record_write(
        &mut self,
        directory: &Path,
        bytes: u64,
        start_prune: impl FnOnce(PathBuf) -> bool,
    ) {
        let written = self
            .written_since_prune
            .entry(directory.to_path_buf())
            .or_insert(PRUNE_EVERY_BYTES);
        *written = written.saturating_add(bytes);
        if *written >= PRUNE_EVERY_BYTES && start_prune(directory.to_path_buf()) {
            *written = 0;
        }
    }
}

static IMAGE_WRITER: LazyLock<SyncSender<ImageWriteJob>> = LazyLock::new(|| {
    let (sender, receiver) = mpsc::sync_channel::<ImageWriteJob>(IMAGE_WRITER_QUEUE_CAP);
    crate::app::threads::spawn_named("image-cache-writer", move || {
        let mut prune_schedule = PruneSchedule::default();
        while let Ok(job) = receiver.recv() {
            #[cfg(test)]
            if let Some(done) = job.ack {
                let _ = done.send(());
                continue;
            }
            let Some(parent) = job.path.parent() else {
                continue;
            };
            if std::fs::create_dir_all(parent).is_err()
                || replace_cached(parent, &job.path, &job.bytes).is_err()
            {
                continue;
            }
            prune_schedule.record_write(parent, job.bytes.len() as u64, trigger_async_prune);
        }
    });
    sender
});

struct PruneFlagGuard;

impl Drop for PruneFlagGuard {
    fn drop(&mut self) {
        PRUNE_RUNNING.store(false, Ordering::Release);
    }
}

fn trigger_async_prune(directory: PathBuf) -> bool {
    if PRUNE_RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
        .is_err()
    {
        return false;
    }
    crate::app::threads::spawn_named("image-cache-prune", move || {
        let _guard = PruneFlagGuard;
        prune_image_cache(&directory, &IMAGE_CACHE_LIMITS);
    });
    true
}

pub(super) fn enqueue_store_image(path: PathBuf, bytes: Arc<[u8]>) {
    let _ = IMAGE_WRITER.try_send(ImageWriteJob {
        path,
        bytes,
        #[cfg(test)]
        ack: None,
    });
}

#[cfg(test)]
pub(super) fn flush_image_writer() {
    let (tx, rx) = mpsc::sync_channel(1);
    if IMAGE_WRITER
        .send(ImageWriteJob {
            path: PathBuf::new(),
            bytes: Arc::from([]),
            ack: Some(tx),
        })
        .is_ok()
    {
        let _ = rx.recv_timeout(Duration::from_secs(5));
    }
}

pub(super) fn replace_cached(parent: &Path, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let counter = IMAGE_TEMPORARIES.fetch_add(1, Ordering::Relaxed);
    let temporary = parent.join(format!(".{name}.tmp-{}-{counter}", std::process::id()));
    let result = std::fs::File::create_new(&temporary)
        .and_then(|mut file| file.write_all(bytes))
        .and_then(|()| std::fs::rename(&temporary, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

pub(super) fn read_recording_use(path: &Path) -> std::io::Result<Vec<u8>> {
    let bytes = std::fs::read(path)?;
    let _ = record_use(path);
    Ok(bytes)
}

fn record_use(path: &Path) -> std::io::Result<()> {
    let last_use = std::fs::metadata(path)?.modified()?;
    if last_use
        .elapsed()
        .is_ok_and(|age| age < USE_RECORD_INTERVAL)
    {
        return Ok(());
    }
    std::fs::File::options()
        .write(true)
        .open(path)?
        .set_modified(SystemTime::now())
}

pub(super) fn prune_image_cache(directory: &Path, limits: &DiskLimits) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    let mut images = entries
        .flatten()
        .filter_map(|entry| {
            let metadata = entry.metadata().ok()?;
            Some((metadata.modified().ok()?, metadata.len(), entry.path()))
        })
        .collect::<Vec<_>>();
    let mut bytes = images.iter().map(|(_, size, _)| size).sum::<u64>();
    let mut files = images.len();
    if bytes <= limits.bytes && files <= limits.files {
        return;
    }
    let target_bytes = limits.bytes / 10 * 9;
    let target_files = limits.files * 9 / 10;
    images.sort_by_key(|(last_use, ..)| *last_use);
    let mut removed = 0_usize;
    for (_, size, path) in images {
        if bytes <= target_bytes && files <= target_files {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            bytes -= size;
            files -= 1;
            removed += 1;
        }
    }
    tracing::debug!(target: "app.api", removed, bytes, files, "pruned the image cache");
}

struct DisownJob {
    services: Arc<Services>,
    scope: SessionScope,
    item_id: String,
}

static DISOWN_SEEN: LazyLock<Mutex<HashMap<(u64, String), Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static DISOWN_WORKER: LazyLock<SyncSender<DisownJob>> = LazyLock::new(|| {
    let (sender, receiver) = mpsc::sync_channel::<DisownJob>(DISOWN_QUEUE_CAP);
    crate::app::threads::spawn_named("image-disown-check", move || {
        while let Ok(job) = receiver.recv() {
            super::forget_if_server_disowns(&job.services, &job.scope, &job.item_id);
        }
    });
    sender
});

pub(super) fn schedule_disownment_check(
    services: &Arc<Services>,
    scope: &SessionScope,
    item_id: &str,
) {
    let key = (scope.generation(), item_id.to_string());
    let now = Instant::now();
    let should_check = {
        let mut seen = DISOWN_SEEN.lock().unwrap_or_else(PoisonError::into_inner);
        if seen
            .get(&key)
            .is_some_and(|checked_at| now.duration_since(*checked_at) < DISOWN_CHECK_COOLDOWN)
        {
            false
        } else {
            if seen.len() >= DISOWN_CACHE_MAX_ENTRIES {
                seen.retain(|_, checked_at| {
                    now.duration_since(*checked_at) < DISOWN_CHECK_COOLDOWN
                });
                if seen.len() >= DISOWN_CACHE_MAX_ENTRIES {
                    seen.clear();
                }
            }
            seen.insert(key, now);
            true
        }
    };
    if should_check {
        let _ = DISOWN_WORKER.try_send(DisownJob {
            services: Arc::clone(services),
            scope: scope.clone(),
            item_id: item_id.to_string(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1024 * 1024;

    #[test]
    fn a_directory_is_pruned_on_its_first_write_and_after_every_16_mib() {
        let mut schedule = PruneSchedule::default();
        let mut write = |directory: &str, bytes, can_start| {
            let mut asked = false;
            schedule.record_write(Path::new(directory), bytes, |_| {
                asked = true;
                can_start
            });
            asked
        };

        assert!(write("artwork", 1, true), "first write of the session");
        assert!(!write("artwork", 15 * MIB, true), "15 MiB written");
        assert!(write("trickplay", 1, true), "its own first write");
        assert!(write("artwork", MIB, false), "16 MiB written");
        assert!(write("artwork", 1, true), "retried after a busy prune");
        assert!(!write("artwork", 16 * MIB - 1, true), "counted from zero");
        assert!(write("artwork", 1, true), "another 16 MiB written");
    }
}
