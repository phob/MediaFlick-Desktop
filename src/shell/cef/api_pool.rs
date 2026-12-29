use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, PoisonError};

use cef::{Callback, ImplCallback};

use crate::app::urls::percent_decode;

use super::api::{self, ApiRequest};
use super::app_scheme::{ResponseState, store_response};

const FAST_LOCAL_WORKERS: usize = 8;
const INTERACTIVE_UPSTREAM_WORKERS: usize = 16;
const BULK_ARTWORK_WORKERS: usize = 16;

static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
static POOL: OnceLock<ApiPool> = OnceLock::new();

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Lane {
    FastLocal,
    InteractiveUpstream,
    BulkArtwork,
}

pub(super) struct ApiJob {
    pub(super) request: ApiRequest,
    pub(super) state: Arc<Mutex<ResponseState>>,
    pub(super) callback: Arc<Mutex<Option<Callback>>>,
}

impl ApiJob {
    fn cancel(&self) {
        self.request.cancelled.store(true, Ordering::Release);
        let callback = self
            .callback
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(callback) = callback {
            callback.cancel();
        }
    }

    fn run(self) {
        if self.request.cancelled.load(Ordering::Acquire) || SHUTTING_DOWN.load(Ordering::Acquire) {
            self.cancel();
            return;
        }
        let response = api::handle(&self.request);
        if self.request.cancelled.load(Ordering::Acquire) || SHUTTING_DOWN.load(Ordering::Acquire) {
            self.cancel();
            return;
        }
        store_response(&self.request, &self.state, response);
        let callback = self
            .callback
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(callback) = callback {
            if self.request.cancelled.load(Ordering::Acquire)
                || SHUTTING_DOWN.load(Ordering::Acquire)
            {
                callback.cancel();
            } else {
                callback.cont();
            }
        }
    }
}

#[derive(Default)]
struct LaneQueue {
    jobs: VecDeque<ApiJob>,
    shutting_down: bool,
}

struct LanePool {
    queue: Arc<(Mutex<LaneQueue>, Condvar)>,
}

impl LanePool {
    fn new(prefix: &'static str, workers: usize) -> Self {
        let queue = Arc::new((Mutex::new(LaneQueue::default()), Condvar::new()));
        for index in 0..workers {
            let shared = Arc::clone(&queue);
            crate::app::threads::spawn_named(&format!("{prefix}-{index}"), move || {
                worker_loop(&shared);
            });
        }
        Self { queue }
    }

    fn submit(&self, job: ApiJob) {
        let (lock, available) = &*self.queue;
        let mut queue = lock.lock().unwrap_or_else(PoisonError::into_inner);
        if queue.shutting_down {
            drop(queue);
            job.cancel();
            return;
        }
        queue.jobs.push_back(job);
        drop(queue);
        available.notify_one();
    }

    fn shutdown(&self) {
        let (lock, available) = &*self.queue;
        let drained = {
            let mut queue = lock.lock().unwrap_or_else(PoisonError::into_inner);
            queue.shutting_down = true;
            std::mem::take(&mut queue.jobs)
        };
        available.notify_all();
        for job in drained {
            job.cancel();
        }
    }
}

fn worker_loop(shared: &(Mutex<LaneQueue>, Condvar)) {
    let (lock, available) = shared;
    loop {
        let job = {
            let mut queue = lock.lock().unwrap_or_else(PoisonError::into_inner);
            while queue.jobs.is_empty() && !queue.shutting_down {
                queue = available
                    .wait(queue)
                    .unwrap_or_else(PoisonError::into_inner);
            }
            if queue.shutting_down {
                return;
            }
            queue.jobs.pop_front()
        };
        if let Some(job) = job {
            job.run();
        }
    }
}

struct ApiPool {
    fast_local: LanePool,
    interactive_upstream: LanePool,
    bulk_artwork: LanePool,
}

impl ApiPool {
    fn new() -> Self {
        Self {
            fast_local: LanePool::new("cef-api-fast", FAST_LOCAL_WORKERS),
            interactive_upstream: LanePool::new("cef-api-upstream", INTERACTIVE_UPSTREAM_WORKERS),
            bulk_artwork: LanePool::new("cef-api-artwork", BULK_ARTWORK_WORKERS),
        }
    }

    fn submit(&self, lane: Lane, job: ApiJob) {
        match lane {
            Lane::FastLocal => self.fast_local.submit(job),
            Lane::InteractiveUpstream => self.interactive_upstream.submit(job),
            Lane::BulkArtwork => self.bulk_artwork.submit(job),
        }
    }

    fn shutdown(&self) {
        self.fast_local.shutdown();
        self.interactive_upstream.shutdown();
        self.bulk_artwork.shutdown();
    }
}

pub(super) fn classify_lane(request: &ApiRequest) -> Lane {
    let Some(path) = request.path.strip_prefix("/api/") else {
        return Lane::FastLocal;
    };
    let segments = path.split('/').collect::<Vec<_>>();
    match segments.as_slice() {
        ["image", id, image_type] => {
            if api::images::is_image_cached(
                &percent_decode(id),
                &percent_decode(image_type),
                request,
            ) {
                Lane::FastLocal
            } else {
                Lane::BulkArtwork
            }
        }
        ["seerr", "image", size, file] => {
            if api::images::is_tmdb_cached(&percent_decode(size), &percent_decode(file)) {
                Lane::FastLocal
            } else {
                Lane::BulkArtwork
            }
        }
        ["collections", "provider-artwork"] => {
            let cached = request
                .param("size")
                .zip(request.param("path"))
                .is_some_and(|(size, path)| api::images::is_tmdb_cached(&size, &path));
            if cached {
                Lane::FastLocal
            } else {
                Lane::BulkArtwork
            }
        }
        ["trickplay", ..] => Lane::BulkArtwork,
        ["items"] => {
            if request.param("personId").is_some() {
                Lane::InteractiveUpstream
            } else {
                Lane::FastLocal
            }
        }
        ["status"]
        | ["startup"]
        | ["home"]
        | ["billboard"]
        | ["items", ..]
        | ["libraries"]
        | ["libraries", _, "items" | "letters" | "options" | "latest"]
        | ["settings"]
        | ["settings", ..]
        | ["shell", ..]
        | ["player", ..]
        | ["recovery", ..]
        | ["i18n", ..]
        | ["update", ..]
        | ["sync"]
        | ["sync", ..]
        | ["collections", "artwork", _] => Lane::FastLocal,
        _ => Lane::InteractiveUpstream,
    }
}

pub(super) fn submit(job: ApiJob) {
    if SHUTTING_DOWN.load(Ordering::Acquire) {
        job.cancel();
        return;
    }
    let lane = classify_lane(&job.request);
    POOL.get_or_init(ApiPool::new).submit(lane, job);
}

pub(super) fn shutdown() {
    SHUTTING_DOWN.store(true, Ordering::Release);
    if let Some(pool) = POOL.get() {
        pool.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::{Lane, classify_lane};
    use crate::shell::cef::api::{ApiRequest, RawBody};

    fn request(method: &str, path: &str, query: &str) -> ApiRequest {
        ApiRequest {
            method: method.to_string(),
            path: path.to_string(),
            query: query.to_string(),
            body: RawBody::new(Vec::new()),
            range: None,
            cancelled: Default::default(),
        }
    }

    #[test]
    fn classifies_local_upstream_and_artwork_lanes() {
        assert_eq!(
            classify_lane(&request("GET", "/app.js", "")),
            Lane::FastLocal
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/status", "")),
            Lane::FastLocal
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/items", "limit=60")),
            Lane::FastLocal
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/items", "personId=person-1&limit=60")),
            Lane::InteractiveUpstream
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/libraries", "")),
            Lane::FastLocal
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/libraries/lib-1/items", "limit=60")),
            Lane::FastLocal
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/libraries/lib-1/letters", "")),
            Lane::FastLocal
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/libraries/lib-1/options", "")),
            Lane::FastLocal
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/libraries/lib-1/latest", "limit=24")),
            Lane::FastLocal
        );
        assert_eq!(
            classify_lane(&request("POST", "/api/player/command", "")),
            Lane::FastLocal
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/item/abc/about", "")),
            Lane::InteractiveUpstream
        );
        assert_eq!(
            classify_lane(&request("POST", "/api/technical/batch", "")),
            Lane::InteractiveUpstream
        );
        assert_eq!(
            classify_lane(&request(
                "GET",
                "/api/image/uncached-id-xyz/Primary",
                "tag=none"
            )),
            Lane::BulkArtwork
        );
        assert_eq!(
            classify_lane(&request(
                "GET",
                "/api/collections/provider-artwork",
                "size=w342&path=/uncached999.jpg"
            )),
            Lane::BulkArtwork
        );
        assert_eq!(
            classify_lane(&request("GET", "/api/trickplay/item1/320/0", "")),
            Lane::BulkArtwork
        );
    }
}
