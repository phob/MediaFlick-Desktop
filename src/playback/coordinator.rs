use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use crate::app::threads::spawn_named;
use crate::preferences::{FullscreenBehavior, PlayerPreferences};

use super::model::{AudioNowPlaying, AudioPhase, allocate_playback_id, ticks_to_milliseconds};
use super::queue::{AudioQueue, AudioTrack};
use super::{
    AudioSource, AudioStart, BackendEvent, NativeWindowHandle, NowPlaying, PlaybackContent,
    PlaybackErrorCode, PlaybackEvent, PlaybackFailure, PlaybackOwner, PlaybackRequest,
    PlayerBackend, PlayerCommand, PlayerSnapshot, PreparedAudio, StopReason,
};

const PREVIOUS_RESTARTS_AFTER_MS: f64 = 3000.0;
const ACCOUNT_CHECK_INTERVAL: Duration = Duration::from_millis(500);

static NEXT_QUEUE_ID: AtomicU64 = AtomicU64::new(1);

pub struct AudioPlan {
    queue: AudioQueue,
    start: AudioStart,
}

impl AudioPlan {
    pub fn new(tracks: Vec<AudioTrack>, start_index: usize, start: AudioStart) -> Option<Self> {
        let queue_id = NEXT_QUEUE_ID.fetch_add(1, Ordering::Relaxed);
        Some(Self {
            queue: AudioQueue::new(queue_id, tracks, start_index)?,
            start,
        })
    }

    pub fn first_item_id(&self) -> &str {
        self.queue.current().track.item_id()
    }
}

pub struct PlaybackCoordinator {
    shared: Arc<Shared>,
    commands: Sender<Command>,
    installed: AtomicU64,
}

struct Shared {
    backend: Mutex<Arc<dyn PlayerBackend>>,
    player_path: Mutex<Option<String>>,
    published: Mutex<Published>,
}

impl Shared {
    fn backend(&self) -> Arc<dyn PlayerBackend> {
        Arc::clone(&self.backend.lock().unwrap_or_else(PoisonError::into_inner))
    }

    fn player_path(&self, prepared: String) -> String {
        self.player_path
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .unwrap_or(prepared)
    }

    fn publish(&self, published: Published) {
        *self
            .published
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = published;
    }

    fn project(&self, snapshot: PlayerSnapshot) -> PlayerSnapshot {
        project(
            snapshot,
            &self
                .published
                .lock()
                .unwrap_or_else(PoisonError::into_inner),
        )
    }
}

#[derive(Clone)]
enum Published {
    Video,
    Audio {
        view: Box<AudioNowPlaying>,
        load: Option<i64>,
    },
}

fn project(mut snapshot: PlayerSnapshot, published: &Published) -> PlayerSnapshot {
    match published {
        Published::Video => {
            snapshot.now_playing = snapshot.active.then_some(NowPlaying::Video);
        }
        Published::Audio { view, load } => {
            if load.is_none() || snapshot.playback_id != *load {
                snapshot = PlayerSnapshot {
                    active: true,
                    item_id: Some(view.current.item_id.clone()),
                    duration_ms: view.current.runtime_ticks.map(ticks_to_milliseconds),
                    volume: snapshot.volume,
                    mute: snapshot.mute,
                    ..PlayerSnapshot::default()
                };
            }
            snapshot.now_playing = Some(NowPlaying::Audio(view.clone()));
        }
    }
    snapshot
}

enum Command {
    Video {
        path: String,
        fullscreen: FullscreenBehavior,
        request: Box<PlaybackRequest>,
        owner: Arc<dyn PlaybackOwner>,
    },
    Audio {
        plan: Box<AudioPlan>,
        source: Arc<dyn AudioSource>,
    },
    Control(PlayerCommand),
    StopAndWait {
        ack: Sender<()>,
        timeout: Duration,
    },
    Prepared {
        ticket: u64,
        result: Result<Box<PreparedAudio>, String>,
    },
    Backend {
        installation: u64,
        event: Box<BackendEvent>,
    },
    BackendReplaced {
        installation: u64,
    },
}

impl PlaybackCoordinator {
    pub fn new(
        shell: Sender<PlaybackEvent>,
        make_backend: impl FnOnce(Sender<BackendEvent>) -> Box<dyn PlayerBackend>,
    ) -> Self {
        let (commands, inbox) = mpsc::channel();
        let backend = make_backend(relay_backend_events(commands.clone(), 0));
        let shared = Arc::new(Shared {
            backend: Mutex::new(Arc::from(backend)),
            player_path: Mutex::new(None),
            published: Mutex::new(Published::Video),
        });
        let actor = Actor {
            shared: shared.clone(),
            shell,
            worker: spawn_preparation_worker(commands.clone()),
            installation: 0,
            session: Session::Idle,
            live: None,
            ending: None,
            ticket: 0,
            inhibitor: super::inhibit::SleepInhibitor::new(),
        };
        spawn_named("playback-coordinator", move || actor.run(&inbox));
        Self {
            shared,
            commands,
            installed: AtomicU64::new(0),
        }
    }

    pub fn replace(
        &self,
        make_backend: impl FnOnce(Sender<BackendEvent>) -> Box<dyn PlayerBackend>,
    ) {
        let installation = self.installed.fetch_add(1, Ordering::Relaxed) + 1;
        let _ = self
            .commands
            .send(Command::BackendReplaced { installation });
        let backend = make_backend(relay_backend_events(self.commands.clone(), installation));
        let retired = std::mem::replace(
            &mut *self
                .shared
                .backend
                .lock()
                .unwrap_or_else(PoisonError::into_inner),
            Arc::from(backend),
        );
        *self
            .shared
            .player_path
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
        if let Err(error) = thread::Builder::new()
            .name("playback-retire".to_string())
            .spawn(move || retired.shutdown())
        {
            tracing::warn!(target: "playback", "failed to spawn retired-backend shutdown thread: {error}");
        }
    }

    pub fn warm(&self, path: String, fullscreen: FullscreenBehavior) {
        *self
            .shared
            .player_path
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(path.clone());
        self.shared.backend().warm(path, fullscreen);
    }

    pub fn native_window(&self, timeout: Duration) -> Option<NativeWindowHandle> {
        self.shared.backend().native_window(timeout)
    }

    #[cfg(target_os = "linux")]
    pub fn wayland_ui(&self, timeout: Duration) -> Option<crate::players::mpv::WaylandUiHandle> {
        self.shared.backend().wayland_ui(timeout)
    }

    #[cfg(target_os = "linux")]
    pub fn present_overlay(
        &self,
        frame: super::NativeOverlayFrame,
        timeout: Duration,
    ) -> Result<super::OverlayPresentation, String> {
        let response = self.shared.backend().submit_overlay(frame)?;
        match response.recv_timeout(timeout) {
            Ok(result) => result.map(super::OverlayPresentation::Presented),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                Ok(super::OverlayPresentation::TimedOut(response))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("native UI presentation did not complete: channel disconnected".to_string())
            }
        }
    }

    pub fn open(
        &self,
        path: String,
        fullscreen: FullscreenBehavior,
        request: PlaybackRequest,
        owner: Arc<dyn PlaybackOwner>,
    ) {
        let _ = self.commands.send(Command::Video {
            path,
            fullscreen,
            request: Box::new(request),
            owner,
        });
    }

    pub fn play_audio(&self, plan: AudioPlan, source: Arc<dyn AudioSource>) {
        let _ = self.commands.send(Command::Audio {
            plan: Box::new(plan),
            source,
        });
    }

    pub fn control(&self, command: PlayerCommand) {
        let _ = self.commands.send(Command::Control(command));
    }

    pub fn stop_and_wait(&self, timeout: Duration) -> bool {
        let (ack, ack_rx) = mpsc::channel();
        if self
            .commands
            .send(Command::StopAndWait { ack, timeout })
            .is_err()
        {
            return false;
        }
        ack_rx.recv_timeout(timeout).is_ok()
    }

    pub fn configure(&self, preferences: PlayerPreferences) {
        self.shared.backend().set_preferences(preferences);
    }

    pub fn snapshot(&self) -> PlayerSnapshot {
        self.shared.project(self.shared.backend().snapshot())
    }

    pub fn release_external_runtime(&self) {
        self.shared.backend().release_external_runtime();
    }

    pub fn shutdown(&self) {
        self.shared.backend().shutdown();
    }
}

fn relay_backend_events(commands: Sender<Command>, installation: u64) -> Sender<BackendEvent> {
    let (events, received) = mpsc::channel();
    spawn_named("playback-backend-relay", move || {
        while let Ok(event) = received.recv() {
            let command = Command::Backend {
                installation,
                event: Box::new(event),
            };
            if commands.send(command).is_err() {
                return;
            }
        }
    });
    events
}

struct Job {
    ticket: u64,
    track: AudioTrack,
    start: AudioStart,
    source: Arc<dyn AudioSource>,
}

fn spawn_preparation_worker(commands: Sender<Command>) -> Sender<Job> {
    let (jobs, received) = mpsc::channel::<Job>();
    spawn_named("playback-prepare", move || {
        while let Ok(mut job) = received.recv() {
            while let Ok(newer) = received.try_recv() {
                job = newer;
            }
            let result = job.source.prepare(&job.track, job.start).map(Box::new);
            if commands
                .send(Command::Prepared {
                    ticket: job.ticket,
                    result,
                })
                .is_err()
            {
                return;
            }
        }
    });
    jobs
}

enum Session {
    Idle,
    Video {
        load_id: i64,
        item_id: Option<String>,
        owner: Arc<dyn PlaybackOwner>,
    },
    Audio {
        queue: Box<AudioQueue>,
        source: Arc<dyn AudioSource>,
        start: AudioStart,
        phase: Phase,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Preparing { ticket: u64 },
    Loading { load_id: i64 },
    Playing { load_id: i64 },
}

impl Phase {
    fn load_id(self) -> Option<i64> {
        match self {
            Self::Preparing { .. } => None,
            Self::Loading { load_id } | Self::Playing { load_id } => Some(load_id),
        }
    }

    fn view(self) -> AudioPhase {
        match self {
            Self::Preparing { .. } => AudioPhase::Preparing,
            Self::Loading { .. } => AudioPhase::Loading,
            Self::Playing { .. } => AudioPhase::Playing,
        }
    }
}

struct Ending {
    load_id: i64,
    view: AudioNowPlaying,
}

struct Actor {
    shared: Arc<Shared>,
    shell: Sender<PlaybackEvent>,
    worker: Sender<Job>,
    installation: u64,
    session: Session,
    live: Option<i64>,
    ending: Option<Ending>,
    ticket: u64,
    inhibitor: super::inhibit::SleepInhibitor,
}

impl Actor {
    fn run(mut self, inbox: &Receiver<Command>) {
        loop {
            match inbox.recv_timeout(ACCOUNT_CHECK_INTERVAL) {
                Ok(command) => self.handle(command),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            match &self.session {
                Session::Audio { source, .. } if !source.is_current() => {
                    tracing::info!(target: "playback", "the account that started the audio queue is no longer signed in; stopping it");
                    self.stop_audio(StopReason::Stop);
                }
                Session::Video { owner, .. } if !owner.is_current() => {
                    tracing::info!(target: "playback", "the account that started the video is no longer signed in; stopping it");
                    self.end_session();
                    self.shared.backend().control(PlayerCommand::Stop);
                }
                _ => {}
            }
        }
    }

    fn handle(&mut self, command: Command) {
        match command {
            Command::Video {
                path,
                fullscreen,
                mut request,
                owner,
            } => {
                if !owner.is_current() {
                    tracing::info!(
                        target: "playback",
                        "dropped a queued video load for an account that is no longer signed in"
                    );
                    return;
                }
                self.abandon_audio();
                let load_id = allocate_playback_id();
                request.load_id = load_id;
                request.content = PlaybackContent::Video;
                request.queue = None;
                self.session = Session::Video {
                    load_id,
                    item_id: request.item_id.clone(),
                    owner,
                };
                self.live = Some(load_id);
                self.shared.publish(Published::Video);
                let path = self.shared.player_path(path);
                self.shared.backend().load(path, fullscreen, *request);
            }
            Command::Audio { plan, source } => {
                self.abandon_audio();
                tracing::info!(
                    target: "playback",
                    first = plan.first_item_id(),
                    entries = plan.queue.report().entries.len(),
                    "starting an audio queue"
                );
                let AudioPlan { queue, start } = *plan;
                self.session = Session::Audio {
                    queue: Box::new(queue),
                    source,
                    start,
                    phase: Phase::Preparing { ticket: 0 },
                };
                self.prepare_current();
            }
            Command::Control(command) => self.control(command),
            Command::StopAndWait { ack, timeout } => self.stop_and_wait(&ack, timeout),
            Command::Prepared { ticket, result } => self.prepared(ticket, result),
            Command::Backend {
                installation,
                event,
            } => {
                if installation == self.installation {
                    self.backend_event(*event);
                } else {
                    tracing::debug!(target: "playback", installation, ?event, "dropped an event of a retired player");
                }
            }
            Command::BackendReplaced { installation } => {
                self.installation = installation;
                self.live = None;
                let ending = self.ending.take();
                let ended = match &self.session {
                    Session::Audio { queue, phase, .. } => {
                        Some(synthetic_stop(queue.view(phase.view()), StopReason::Quit))
                    }
                    Session::Video {
                        load_id, item_id, ..
                    } => Some(PlayerSnapshot {
                        playback_id: Some(*load_id),
                        item_id: item_id.clone(),
                        stop_reason: Some(StopReason::Quit),
                        now_playing: Some(NowPlaying::Video),
                        ..PlayerSnapshot::default()
                    }),
                    Session::Idle => {
                        ending.map(|ending| synthetic_stop(ending.view, StopReason::Quit))
                    }
                };
                self.end_session();
                if let Some(ended) = ended {
                    self.emit_stopped(ended);
                }
            }
        }
    }

    fn control(&mut self, command: PlayerCommand) {
        let Session::Audio {
            queue,
            start,
            phase,
            ..
        } = &mut self.session
        else {
            if !matches!(
                command,
                PlayerCommand::NextTrack | PlayerCommand::PreviousTrack
            ) {
                self.shared.backend().control(command);
            }
            return;
        };
        match command {
            PlayerCommand::NextTrack => {
                if queue.advance() {
                    *start = AudioStart::Default;
                    self.prepare_current();
                }
            }
            PlayerCommand::PreviousTrack => {
                let load = phase.load_id();
                let backend = self.shared.backend();
                let position = load
                    .map(|_| backend.snapshot())
                    .filter(|snapshot| snapshot.playback_id == load)
                    .map_or(0.0, |snapshot| snapshot.position_ms);
                if position > PREVIOUS_RESTARTS_AFTER_MS || !queue.has_previous() {
                    if load.is_some() {
                        backend.control(PlayerCommand::SeekMilliseconds(0.0));
                    }
                } else if queue.retreat() {
                    *start = AudioStart::Default;
                    self.prepare_current();
                }
            }
            PlayerCommand::Stop => self.stop_audio(StopReason::Stop),
            PlayerCommand::MarkWatchedAndPlayNext => {}
            command => self.shared.backend().control(command),
        }
    }

    fn prepare_current(&mut self) {
        self.ticket += 1;
        let ticket = self.ticket;
        let Session::Audio {
            queue,
            source,
            start,
            phase,
        } = &mut self.session
        else {
            return;
        };
        *phase = Phase::Preparing { ticket };
        let _ = self.worker.send(Job {
            ticket,
            track: queue.current().track.clone(),
            start: *start,
            source: source.clone(),
        });
        self.shared.publish(Published::Audio {
            view: Box::new(queue.view(AudioPhase::Preparing)),
            load: None,
        });
        self.emit_state();
    }

    fn prepared(&mut self, ticket: u64, result: Result<Box<PreparedAudio>, String>) {
        let Session::Audio {
            queue,
            source,
            start,
            phase,
        } = &mut self.session
        else {
            return;
        };
        if *phase != (Phase::Preparing { ticket }) {
            tracing::debug!(target: "playback", ticket, "dropped an audio preparation a newer selection replaced");
            return;
        }
        let prepared = match result {
            Ok(prepared) => prepared,
            Err(message) => {
                let title = queue.current().track.display.title.clone();
                let failure = PlaybackFailure::new(
                    PlaybackErrorCode::PlaybackFailed,
                    Some(&format!("{title}: {message}")),
                );
                tracing::warn!(target: "playback", detail = failure.detail(), "could not prepare an audio queue entry");
                let _ = self.shell.send(PlaybackEvent::Failed(failure));
                self.stop_audio(StopReason::Error);
                return;
            }
        };
        let load_id = allocate_playback_id();
        let PreparedAudio {
            player_path,
            mut request,
        } = *prepared;
        request.load_id = load_id;
        request.content = PlaybackContent::Audio(queue.current().track.kind);
        request.queue = Some(queue.report());
        let path = self.shared.player_path(player_path);
        let backend = self.shared.backend();
        let mut pending = Some(request);
        let dispatched = source.dispatch_if_current(&mut || {
            if let Some(request) = pending.take() {
                backend.load(path.clone(), FullscreenBehavior::Windowed, request);
            }
        });
        if !dispatched {
            tracing::info!(target: "playback", "dropped an audio entry prepared for an account that is no longer signed in");
            self.stop_audio(StopReason::Stop);
            return;
        }
        *start = AudioStart::Default;
        *phase = Phase::Loading { load_id };
        self.live = Some(load_id);
        self.shared.publish(Published::Audio {
            view: Box::new(queue.view(AudioPhase::Loading)),
            load: Some(load_id),
        });
    }

    fn backend_event(&mut self, event: BackendEvent) {
        match event {
            BackendEvent::StateChanged(snapshot) => {
                let projected = self.shared.project(snapshot);
                self.inhibitor.update(&projected);
                let _ = self.shell.send(PlaybackEvent::StateChanged(projected));
            }
            BackendEvent::Started { playback_id } => {
                if let Session::Audio { queue, phase, .. } = &mut self.session
                    && *phase
                        == (Phase::Loading {
                            load_id: playback_id,
                        })
                {
                    *phase = Phase::Playing {
                        load_id: playback_id,
                    };
                    self.shared.publish(Published::Audio {
                        view: Box::new(queue.view(AudioPhase::Playing)),
                        load: Some(playback_id),
                    });
                }
            }
            BackendEvent::Stopped(snapshot) => self.stopped(snapshot),
            BackendEvent::TrackRequested { next } => self.control(if next {
                PlayerCommand::NextTrack
            } else {
                PlayerCommand::PreviousTrack
            }),
            BackendEvent::Failed { load_id, failure } => {
                let _ = self.shell.send(PlaybackEvent::Failed(failure));
                if self.live == Some(load_id) {
                    self.stopped(PlayerSnapshot {
                        playback_id: Some(load_id),
                        stop_reason: Some(StopReason::Error),
                        ..PlayerSnapshot::default()
                    });
                }
            }
        }
    }

    fn stopped(&mut self, mut snapshot: PlayerSnapshot) {
        let load = snapshot.playback_id;
        if self.live.is_some() && self.live == load {
            self.live = None;
        }
        if let Some(ending) = self.ending.take_if(|ending| Some(ending.load_id) == load) {
            snapshot.now_playing = Some(NowPlaying::Audio(Box::new(ending.view)));
            self.emit_stopped(snapshot);
            return;
        }
        match &mut self.session {
            Session::Audio {
                queue,
                start,
                phase,
                ..
            } if phase.load_id().is_some() && phase.load_id() == load => {
                let finished = queue.view(phase.view());
                snapshot.now_playing = Some(NowPlaying::Audio(Box::new(finished)));
                if snapshot.stop_reason == Some(StopReason::Eof) && queue.advance() {
                    *start = AudioStart::Default;
                    let _ = self.shell.send(PlaybackEvent::ItemFinished(snapshot));
                    self.prepare_current();
                    return;
                }
                self.end_session();
                self.emit_stopped(snapshot);
            }
            Session::Audio { .. } => {
                tracing::debug!(target: "playback", ?load, "ignored the stop of an audio load the queue moved past");
            }
            Session::Video { load_id, .. } => {
                if load == Some(*load_id) {
                    self.session = Session::Idle;
                }
                snapshot.now_playing = Some(NowPlaying::Video);
                self.emit_stopped(snapshot);
            }
            Session::Idle => {
                snapshot.now_playing = Some(NowPlaying::Video);
                self.emit_stopped(snapshot);
            }
        }
    }

    fn stop_and_wait(&mut self, ack: &Sender<()>, timeout: Duration) {
        match &self.session {
            Session::Audio { queue, phase, .. } => {
                let view = queue.view(phase.view());
                self.end_session();
                match self.live {
                    Some(load_id) => {
                        self.ending = Some(Ending { load_id, view });
                    }
                    None => self.emit_stopped(synthetic_stop(view, StopReason::Stop)),
                }
            }
            Session::Video { .. } => self.end_session(),
            Session::Idle => {}
        }
        let _ = self.shared.backend().stop_and_wait(timeout);
        self.inhibitor.clear();
        let _ = ack.send(());
    }

    fn stop_audio(&mut self, reason: StopReason) {
        let Session::Audio { queue, phase, .. } = &self.session else {
            return;
        };
        let view = queue.view(phase.view());
        self.end_session();
        match self.live {
            Some(load_id) => {
                self.ending = Some(Ending { load_id, view });
                self.shared.backend().control(PlayerCommand::Stop);
            }
            None => self.emit_stopped(synthetic_stop(view, reason)),
        }
    }

    fn abandon_audio(&mut self) {
        if matches!(self.session, Session::Audio { .. }) {
            self.end_session();
        }
        self.ending = None;
    }

    fn end_session(&mut self) {
        self.ticket += 1;
        self.session = Session::Idle;
        self.shared.publish(Published::Video);
    }

    fn emit_state(&mut self) {
        let snapshot = self.shared.project(self.shared.backend().snapshot());
        self.inhibitor.update(&snapshot);
        let _ = self.shell.send(PlaybackEvent::StateChanged(snapshot));
    }

    fn emit_stopped(&mut self, snapshot: PlayerSnapshot) {
        self.inhibitor.update(&snapshot);
        let _ = self.shell.send(PlaybackEvent::Stopped(snapshot));
    }
}

impl Drop for Actor {
    fn drop(&mut self) {
        self.inhibitor.clear();
    }
}

fn synthetic_stop(view: AudioNowPlaying, reason: StopReason) -> PlayerSnapshot {
    PlayerSnapshot {
        item_id: Some(view.current.item_id.clone()),
        stop_reason: Some(reason),
        now_playing: Some(NowPlaying::Audio(Box::new(view))),
        ..PlayerSnapshot::default()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex, mpsc};

    use super::*;

    struct WaitingBackend {
        entered: Mutex<mpsc::Sender<()>>,
        release: Mutex<mpsc::Receiver<()>>,
    }

    impl PlayerBackend for WaitingBackend {
        fn warm(&self, _path: String, _fullscreen: FullscreenBehavior) {}

        fn native_window(&self, _timeout: Duration) -> Option<NativeWindowHandle> {
            let _ = self.entered.lock().expect("entered").send(());
            let _ = self.release.lock().expect("release").recv();
            None
        }

        fn load(&self, _path: String, _fullscreen: FullscreenBehavior, _request: PlaybackRequest) {}

        fn control(&self, _command: PlayerCommand) {}

        fn stop_and_wait(&self, _timeout: Duration) -> bool {
            true
        }

        fn set_preferences(&self, _preferences: PlayerPreferences) {}

        fn snapshot(&self) -> PlayerSnapshot {
            PlayerSnapshot {
                active: true,
                ..PlayerSnapshot::default()
            }
        }

        fn shutdown(&self) {}
    }

    #[test]
    fn a_call_that_waits_does_not_block_the_other_player_calls() {
        let (entered_tx, entered) = mpsc::channel();
        let (release, release_rx) = mpsc::channel();
        let (shell, _events) = mpsc::channel();
        let coordinator = Arc::new(PlaybackCoordinator::new(shell, |_| {
            Box::new(WaitingBackend {
                entered: Mutex::new(entered_tx),
                release: Mutex::new(release_rx),
            })
        }));
        let waiting = Arc::clone(&coordinator);
        let window = thread::spawn(move || waiting.native_window(Duration::from_secs(10)));
        entered
            .recv_timeout(Duration::from_secs(5))
            .expect("native_window started");

        let polling = Arc::clone(&coordinator);
        let (snapshot_tx, snapshot) = mpsc::channel();
        thread::spawn(move || {
            let _ = snapshot_tx.send(polling.snapshot());
        });
        let answered = snapshot.recv_timeout(Duration::from_secs(5));

        release.send(()).expect("release native_window");
        window.join().expect("native_window thread");
        assert!(
            answered
                .expect("snapshot answered while native_window waited")
                .active,
            "the snapshot came from the backend"
        );
    }

    struct LoadRecordingBackend {
        loads: Mutex<mpsc::Sender<i64>>,
    }

    impl PlayerBackend for LoadRecordingBackend {
        fn warm(&self, _path: String, _fullscreen: FullscreenBehavior) {}

        fn native_window(&self, _timeout: Duration) -> Option<NativeWindowHandle> {
            None
        }

        fn load(&self, _path: String, _fullscreen: FullscreenBehavior, request: PlaybackRequest) {
            let _ = self.loads.lock().expect("loads").send(request.load_id);
        }

        fn control(&self, _command: PlayerCommand) {}

        fn stop_and_wait(&self, _timeout: Duration) -> bool {
            true
        }

        fn set_preferences(&self, _preferences: PlayerPreferences) {}

        fn snapshot(&self) -> PlayerSnapshot {
            PlayerSnapshot::default()
        }

        fn shutdown(&self) {}
    }

    struct StaleOwner;

    impl PlaybackOwner for StaleOwner {
        fn is_current(&self) -> bool {
            false
        }
    }

    #[test]
    fn queued_video_load_for_a_signed_out_owner_does_not_reach_backend() {
        let (loads_tx, loads_rx) = mpsc::channel();
        let (shell, _events) = mpsc::channel();
        let coordinator = PlaybackCoordinator::new(shell, move |_| {
            Box::new(LoadRecordingBackend {
                loads: Mutex::new(loads_tx),
            })
        });
        coordinator.open(
            "mpv".to_string(),
            FullscreenBehavior::Windowed,
            PlaybackRequest::new("https://example.test/video.mkv"),
            Arc::new(StaleOwner),
        );
        let loaded = loads_rx.recv_timeout(Duration::from_millis(150));
        assert!(
            loaded.is_err(),
            "stale video load reached backend: {loaded:?}"
        );
    }
}
