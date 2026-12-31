use std::io::{self, BufRead, BufReader, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::app::logger;

use super::commands::next_request_id;
use super::controller::IPC_COMMAND_CONNECT_TIMEOUT;

static IPC_COUNTER: AtomicU64 = AtomicU64::new(1);

#[cfg(not(target_os = "windows"))]
pub(crate) fn short_unix_path(
    preferred_dir: &std::path::Path,
    file_name: &str,
) -> std::path::PathBuf {
    let candidate = preferred_dir.join(file_name);
    if candidate.to_string_lossy().len() < 96 {
        return candidate;
    }
    std::path::Path::new("/tmp").join(file_name)
}

#[cfg(not(target_os = "windows"))]
fn build_unix_ipc_path(
    preferred_dir: &std::path::Path,
    pid: u32,
    nanos: u128,
    counter: u64,
) -> String {
    let name = format!("mf-mpv-{pid:x}-{nanos:x}-{counter:x}.sock");
    short_unix_path(preferred_dir, &name)
        .to_string_lossy()
        .into_owned()
}

pub fn make_ipc_path() -> String {
    let counter = IPC_COUNTER.fetch_add(1, Ordering::Relaxed);
    let timestamp = crate::app::clock::since_epoch().as_nanos();

    #[cfg(target_os = "windows")]
    {
        format!(
            r"\\.\pipe\mediaflick-desktop-{}-{timestamp}-{counter}",
            std::process::id()
        )
    }

    #[cfg(not(target_os = "windows"))]
    {
        build_unix_ipc_path(
            &std::env::temp_dir(),
            std::process::id(),
            timestamp,
            counter,
        )
    }
}

#[cfg(not(target_os = "windows"))]
pub fn cleanup_ipc_path(path: &str) {
    let _ = std::fs::remove_file(path);
}

#[cfg(target_os = "windows")]
pub fn cleanup_ipc_path(_path: &str) {}

#[derive(Debug)]
pub(super) struct MpvEvent {
    pub(super) name: String,
    pub(super) reason: Option<String>,
    pub(super) file_error: Option<String>,
    pub(super) property: Option<String>,
    pub(super) data: Option<Value>,
    pub(super) args: Vec<String>,
    pub(super) playlist_entry_id: Option<i64>,
    pub(super) raw: Value,
}

impl MpvEvent {
    pub(super) fn summary(&self) -> String {
        match self.name.as_str() {
            "property-change" => format!(
                "property-change name={} data={}",
                self.property.as_deref().unwrap_or("unknown"),
                self.data
                    .as_ref()
                    .map(logger::redacted_json)
                    .unwrap_or_else(|| "null".to_string())
            ),
            "end-file" => format!(
                "end-file reason={} entry={:?} error={}",
                self.reason.as_deref().unwrap_or("unknown"),
                self.playlist_entry_id,
                self.file_error.as_deref().unwrap_or("none")
            ),
            "start-file" => format!("start-file entry={:?}", self.playlist_entry_id),
            "client-message" => format!("client-message args={:?}", self.args),
            name => name.to_string(),
        }
    }

    pub(super) fn is_position_property_change(&self) -> bool {
        self.name == "property-change"
            && matches!(self.property.as_deref(), Some("time-pos" | "playback-time"))
    }
}

#[cfg(all(unix, not(target_os = "windows")))]
struct StreamCloser(std::os::unix::net::UnixStream);

#[cfg(all(unix, not(target_os = "windows")))]
impl StreamCloser {
    fn close(&self) {
        let _ = self.0.shutdown(std::net::Shutdown::Both);
    }
}

#[cfg(target_os = "windows")]
struct StreamCloser(Arc<std::fs::File>);

#[cfg(target_os = "windows")]
impl StreamCloser {
    fn close(&self) {
        use std::os::windows::io::AsRawHandle;

        // SAFETY: `self.0` holds an `Arc<std::fs::File>`, keeping the handle
        // live for the call; a null OVERLAPPED cancels all pending
        // synchronous I/O on this handle.
        let _ = unsafe {
            windows_sys::Win32::System::IO::CancelIoEx(self.0.as_raw_handle(), std::ptr::null())
        };
    }
}

struct DoneGuard(Sender<()>);

impl Drop for DoneGuard {
    fn drop(&mut self) {
        let _ = self.0.send(());
    }
}

pub(super) struct IpcWorker {
    path: String,
    command_tx: Sender<IpcCommand>,
    reader_thread: thread::JoinHandle<()>,
    writer_thread: thread::JoinHandle<()>,
    writer_alive: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    reader_closer: Option<StreamCloser>,
    writer_closer: Option<StreamCloser>,
    reader_done: Receiver<()>,
    writer_done: Receiver<()>,
}

enum IpcCommand {
    Single {
        command: Value,
        timeout: Duration,
        ack: Sender<Result<Value, IpcCommandFailure>>,
    },
    Batch {
        commands: Vec<Value>,
        timeout: Duration,
        ack: Sender<Result<Vec<Result<Value, IpcCommandFailure>>, IpcCommandFailure>>,
    },
}

#[derive(Debug)]
pub(super) enum IpcCommandFailure {
    Transport(io::Error),
    Rejected(io::Error),
}

impl IpcCommandFailure {
    pub(super) fn is_transport(&self) -> bool {
        matches!(self, Self::Transport(_))
    }

    pub(super) fn with_context(self, context: impl std::fmt::Display) -> Self {
        match self {
            Self::Transport(error) => {
                Self::Transport(io::Error::new(error.kind(), format!("{context}: {error}")))
            }
            Self::Rejected(error) => {
                Self::Rejected(io::Error::new(error.kind(), format!("{context}: {error}")))
            }
        }
    }
}

impl std::fmt::Display for IpcCommandFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Transport(error) => write!(formatter, "IPC transport failure: {error}"),
            Self::Rejected(error) => write!(formatter, "mpv rejected command: {error}"),
        }
    }
}

impl std::error::Error for IpcCommandFailure {}

struct IpcCommandWriter {
    stream: BufReader<IpcConnection>,
    alive: Arc<AtomicBool>,
}

impl Drop for IpcCommandWriter {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::SeqCst);
    }
}

impl IpcWorker {
    fn start(path: &str) -> io::Result<(Self, Receiver<MpvEvent>)> {
        tracing::trace!(target: "mpv.ipc", ipc_path = path, "connecting mpv IPC reader");
        let mut reader = connect_ipc(path)?;
        write_observe_commands(&mut reader)?;
        #[cfg(all(unix, not(target_os = "windows")))]
        let reader_closer = reader.try_clone().ok().map(StreamCloser);
        #[cfg(target_os = "windows")]
        let reader_closer = Some(reader.closer());
        tracing::trace!(target: "mpv.ipc", ipc_path = path, "connecting mpv IPC command writer");
        let command_stream =
            connect_ipc_for_commands_with_timeout(path, IPC_COMMAND_CONNECT_TIMEOUT)?;
        #[cfg(all(unix, not(target_os = "windows")))]
        let writer_closer = command_stream.try_clone().ok().map(StreamCloser);
        #[cfg(target_os = "windows")]
        let writer_closer = Some(command_stream.closer());
        let writer_alive = Arc::new(AtomicBool::new(true));
        let stop = Arc::new(AtomicBool::new(false));
        let writer = IpcCommandWriter {
            stream: BufReader::new(command_stream),
            alive: writer_alive.clone(),
        };
        let (event_tx, event_rx) = mpsc::channel();
        let (command_tx, command_rx) = mpsc::channel();
        let (reader_done_tx, reader_done) = mpsc::channel();
        let (writer_done_tx, writer_done) = mpsc::channel();
        let reader_stop = Arc::clone(&stop);
        let reader_thread = thread::Builder::new()
            .name("mpv-ipc-events".to_string())
            .spawn(move || {
                let _done = DoneGuard(reader_done_tx);
                read_events(&reader, &event_tx, &reader_stop);
            })?;
        let writer_thread = thread::Builder::new()
            .name("mpv-ipc-commands".to_string())
            .spawn(move || {
                let _done = DoneGuard(writer_done_tx);
                writer.write_commands(&command_rx);
            })?;
        Ok((
            Self {
                path: path.to_string(),
                command_tx,
                reader_thread,
                writer_thread,
                writer_alive,
                stop,
                reader_closer,
                writer_closer,
                reader_done,
                writer_done,
            },
            event_rx,
        ))
    }

    pub(super) fn is_writer_alive(&self) -> bool {
        self.writer_alive.load(Ordering::SeqCst)
    }

    pub(super) fn send_with_timeout(
        &self,
        command: Value,
        timeout: Duration,
    ) -> Result<Value, IpcCommandFailure> {
        if !self.writer_alive.load(Ordering::SeqCst) {
            return Err(IpcCommandFailure::Transport(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "mpv IPC writer stopped",
            )));
        }
        let (ack, ack_rx) = mpsc::channel();
        self.command_tx
            .send(IpcCommand::Single {
                command,
                timeout,
                ack,
            })
            .map_err(|_| {
                IpcCommandFailure::Transport(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "mpv IPC writer stopped",
                ))
            })?;
        match ack_rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(_) => {
                self.writer_alive.store(false, Ordering::SeqCst);
                Err(IpcCommandFailure::Transport(io::Error::new(
                    io::ErrorKind::TimedOut,
                    format!(
                        "mpv IPC command reply timed out after {}ms",
                        timeout.as_millis()
                    ),
                )))
            }
        }
    }

    pub(super) fn send_batch_with_timeout(
        &self,
        commands: Vec<Value>,
        timeout: Duration,
    ) -> Result<Vec<Result<Value, IpcCommandFailure>>, IpcCommandFailure> {
        if commands.is_empty() {
            return Ok(Vec::new());
        }
        if !self.writer_alive.load(Ordering::SeqCst) {
            return Err(IpcCommandFailure::Transport(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "mpv IPC writer stopped",
            )));
        }
        let (ack, ack_rx) = mpsc::channel();
        self.command_tx
            .send(IpcCommand::Batch {
                commands,
                timeout,
                ack,
            })
            .map_err(|_| {
                IpcCommandFailure::Transport(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "mpv IPC writer stopped",
                ))
            })?;
        match ack_rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(_) => {
                self.writer_alive.store(false, Ordering::SeqCst);
                Err(IpcCommandFailure::Transport(io::Error::new(
                    io::ErrorKind::TimedOut,
                    format!(
                        "mpv IPC command batch timed out after {}ms",
                        timeout.as_millis()
                    ),
                )))
            }
        }
    }

    fn stop_workers(self) {
        let Self {
            path: _,
            command_tx,
            reader_thread,
            writer_thread,
            writer_alive,
            stop,
            reader_closer,
            writer_closer,
            reader_done,
            writer_done,
        } = self;
        stop.store(true, Ordering::SeqCst);
        writer_alive.store(false, Ordering::SeqCst);
        drop(command_tx);
        if let Some(closer) = reader_closer.as_ref() {
            closer.close();
        }
        if let Some(closer) = writer_closer.as_ref() {
            closer.close();
        }
        cancel_and_join(writer_thread, writer_closer.as_ref(), &writer_done);
        cancel_and_join(reader_thread, reader_closer.as_ref(), &reader_done);
    }

    pub(super) fn disconnect(self) {
        tracing::trace!(target: "mpv.ipc", ipc_path = %self.path, "disconnecting mpv IPC worker");
        self.stop_workers();
    }

    pub(super) fn shutdown(self) {
        tracing::trace!(target: "mpv.ipc", ipc_path = %self.path, "joining mpv IPC reader thread");
        self.stop_workers();
    }
}

fn cancel_and_join(
    thread: thread::JoinHandle<()>,
    closer: Option<&StreamCloser>,
    done: &Receiver<()>,
) {
    if let Some(closer) = closer {
        cancel_until_done(thread, done, || closer.close());
    } else {
        let _ = thread.join();
    }
}

fn cancel_until_done(
    thread: thread::JoinHandle<()>,
    done: &Receiver<()>,
    mut cancel: impl FnMut(),
) {
    cancel();
    while matches!(
        done.recv_timeout(Duration::from_millis(10)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ) {
        cancel();
    }
    let _ = thread.join();
}

impl IpcCommandWriter {
    fn write_commands(mut self, rx: &Receiver<IpcCommand>) {
        while let Ok(message) = rx.recv() {
            if !self.alive.load(Ordering::SeqCst) {
                break;
            }
            match message {
                IpcCommand::Single {
                    command,
                    timeout,
                    ack,
                } => {
                    tracing::trace!(
                        target: "mpv.ipc",
                        command = %logger::mpv_command_summary(&command),
                        "writing mpv IPC command"
                    );
                    let asynchronous = command
                        .get("async")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let result = if asynchronous {
                        write_command(self.stream.get_mut(), &command)
                            .map(|()| Value::Null)
                            .map_err(IpcCommandFailure::Transport)
                    } else {
                        self.write_command_and_wait_for_reply(&command, timeout)
                    };
                    let transport_failed = matches!(result, Err(IpcCommandFailure::Transport(_)));
                    let _ = ack.send(result);
                    if transport_failed {
                        break;
                    }
                }
                IpcCommand::Batch {
                    commands,
                    timeout,
                    ack,
                } => {
                    let result = self.write_batch_and_wait_for_replies(&commands, timeout);
                    let transport_failed = matches!(result, Err(IpcCommandFailure::Transport(_)));
                    let _ = ack.send(result);
                    if transport_failed {
                        break;
                    }
                }
            }
        }
        tracing::trace!(target: "mpv.ipc", "mpv IPC writer stopped");
    }

    fn write_batch_and_wait_for_replies(
        &mut self,
        commands: &[Value],
        timeout: Duration,
    ) -> Result<Vec<Result<Value, IpcCommandFailure>>, IpcCommandFailure> {
        let mut expected = std::collections::HashMap::with_capacity(commands.len());
        let mut buffer = Vec::with_capacity(commands.len() * 96);
        for (index, command) in commands.iter().enumerate() {
            let Some(request_id) = command.get("request_id").and_then(Value::as_i64) else {
                return Err(IpcCommandFailure::Rejected(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "mpv batch command missing request_id",
                )));
            };
            if expected.insert(request_id, index).is_some() {
                return Err(IpcCommandFailure::Rejected(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "mpv batch command duplicate request_id",
                )));
            }
            serde_json::to_writer(&mut buffer, command).map_err(|error| {
                IpcCommandFailure::Rejected(io::Error::new(io::ErrorKind::InvalidInput, error))
            })?;
            buffer.push(b'\n');
        }
        let deadline = Instant::now() + timeout;
        set_ipc_command_read_timeout(self.stream.get_mut(), timeout)
            .map_err(IpcCommandFailure::Transport)?;
        self.stream
            .get_mut()
            .write_all(&buffer)
            .and_then(|()| self.stream.get_mut().flush())
            .map_err(IpcCommandFailure::Transport)?;

        let mut results: Vec<Option<Result<Value, IpcCommandFailure>>> =
            (0..commands.len()).map(|_| None).collect();
        let mut remaining = expected.len();
        let mut line = String::new();
        while remaining > 0 {
            if !self.alive.load(Ordering::SeqCst) {
                return Err(IpcCommandFailure::Transport(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "mpv IPC writer stopped",
                )));
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(IpcCommandFailure::Transport(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "mpv IPC command batch timed out",
                )));
            }
            set_ipc_command_read_timeout(self.stream.get_mut(), left)
                .map_err(IpcCommandFailure::Transport)?;
            line.clear();
            match self.stream.read_line(&mut line) {
                Ok(0) => {
                    return Err(IpcCommandFailure::Transport(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "mpv IPC command connection closed before batch replies",
                    )));
                }
                Ok(_) => {}
                Err(error) => return Err(IpcCommandFailure::Transport(error)),
            }
            let Ok(reply) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if reply.get("event").is_some() {
                continue;
            }
            let reply_id = reply
                .get("request_id")
                .and_then(Value::as_i64)
                .unwrap_or_default();
            log_command_reply(&reply);
            if let Some(index) = expected.remove(&reply_id) {
                results[index] = Some(
                    command_reply_result(&reply, reply_id).map_err(IpcCommandFailure::Rejected),
                );
                remaining -= 1;
            }
        }
        Ok(results
            .into_iter()
            .map(|slot| {
                slot.unwrap_or_else(|| {
                    Err(IpcCommandFailure::Rejected(io::Error::other(
                        "missing mpv batch reply",
                    )))
                })
            })
            .collect())
    }

    fn write_command_and_wait_for_reply(
        &mut self,
        command: &Value,
        timeout: Duration,
    ) -> Result<Value, IpcCommandFailure> {
        let request_id = command
            .get("request_id")
            .and_then(Value::as_i64)
            .unwrap_or_default();
        set_ipc_command_read_timeout(self.stream.get_mut(), timeout)
            .map_err(IpcCommandFailure::Transport)?;
        write_command(self.stream.get_mut(), command).map_err(IpcCommandFailure::Transport)?;

        let mut line = String::new();
        loop {
            if !self.alive.load(Ordering::SeqCst) {
                return Err(IpcCommandFailure::Transport(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "mpv IPC writer stopped",
                )));
            }
            line.clear();
            match self.stream.read_line(&mut line) {
                Ok(0) => {
                    return Err(IpcCommandFailure::Transport(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "mpv IPC command connection closed before its reply",
                    )));
                }
                Ok(_) => {}
                Err(error) => return Err(IpcCommandFailure::Transport(error)),
            }

            let Ok(reply) = serde_json::from_str::<Value>(&line) else {
                tracing::trace!(
                    target: "mpv.ipc",
                    line = %logger::redact_text(&line),
                    "ignored malformed mpv IPC command reply"
                );
                continue;
            };
            if reply.get("event").is_some() {
                tracing::trace!(
                    target: "mpv.ipc",
                    event = %logger::redacted_json(&reply),
                    "ignored duplicate event on mpv command connection"
                );
                continue;
            }
            let reply_id = reply
                .get("request_id")
                .and_then(Value::as_i64)
                .unwrap_or_default();
            if reply_id != request_id {
                log_command_reply(&reply);
                tracing::trace!(
                    target: "mpv.ipc",
                    request_id,
                    reply_id,
                    "ignored unrelated mpv IPC command reply"
                );
                continue;
            }

            log_command_reply(&reply);
            return command_reply_result(&reply, request_id).map_err(IpcCommandFailure::Rejected);
        }
    }
}

fn command_reply_result(reply: &Value, request_id: i64) -> io::Result<Value> {
    match reply.get("error").and_then(Value::as_str) {
        Some("success") => Ok(reply.get("data").cloned().unwrap_or(Value::Null)),
        Some(error) => Err(io::Error::other(format!(
            "mpv rejected request {request_id}: {error}"
        ))),
        None => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("mpv reply for request {request_id} did not contain an error status"),
        )),
    }
}

pub(super) const OBSERVED_PROPERTIES: &[&str] = &[
    "pause",
    "time-pos",
    "duration",
    "volume",
    "mute",
    "track-list",
    "sub-visibility",
    "eof-reached",
    "seeking",
    "playback-abort",
    "chapter-list",
    "paused-for-cache",
    "demuxer-cache-time",
    "hwdec-current",
    "hwdec-interop",
    "current-vo",
    "current-gpu-context",
    "video-out-params",
    "video-params/gamma",
    "video-target-params/gamma",
    "audio-out-params",
];

fn write_observe_commands<W: Write>(stream: &mut W) -> io::Result<()> {
    let mut buffer = Vec::with_capacity(OBSERVED_PROPERTIES.len() * 80);
    for property in OBSERVED_PROPERTIES {
        let command = json!({
            "command": ["observe_property", next_request_id(), property],
            "request_id": next_request_id(),
        });
        tracing::debug!(target: "mpv.ipc", property, "registering mpv property observer");
        tracing::trace!(
            target: "mpv.ipc",
            command = %logger::redacted_json(&command),
            "sending mpv observe_property command"
        );
        serde_json::to_writer(&mut buffer, &command)?;
        buffer.push(b'\n');
    }
    stream.write_all(&buffer)?;
    stream.flush()
}

fn write_command<W: Write>(stream: &mut W, command: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *stream, command)?;
    stream.write_all(b"\n")?;
    stream.flush()
}

fn connect_ipc_for_commands_with_timeout(
    path: &str,
    timeout: Duration,
) -> io::Result<IpcConnection> {
    let deadline = Instant::now() + timeout;
    let mut last_error = None;
    let mut backoff = Duration::from_millis(1);
    while Instant::now() < deadline {
        match connect_ipc_for_commands(path) {
            Ok(stream) => return Ok(stream),
            Err(error) => {
                tracing::trace!(
                    target: "mpv.ipc",
                    ipc_path = path,
                    "mpv IPC command writer not ready yet: {error}"
                );
                last_error = Some(error);
            }
        }
        if !crate::players::mpv::sleep_backoff_until(
            deadline,
            &mut backoff,
            Duration::from_millis(25),
        ) {
            break;
        }
    }
    Err(last_error.unwrap_or_else(|| {
        io::Error::new(
            io::ErrorKind::TimedOut,
            "mpv IPC command writer did not become ready",
        )
    }))
}

fn log_command_reply(value: &Value) {
    match value.get("error").and_then(Value::as_str) {
        Some("success") | None => tracing::trace!(
            target: "mpv.ipc",
            value = %logger::redacted_json(value),
            "received mpv IPC command reply"
        ),
        Some(error) => tracing::warn!(
            target: "mpv.ipc",
            request_id = value.get("request_id").and_then(|id| id.as_i64()),
            error,
            "mpv rejected command"
        ),
    }
}

fn read_events(stream: &IpcConnection, tx: &Sender<MpvEvent>, stop: &AtomicBool) {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    while !stop.load(Ordering::SeqCst) {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(mut value) = serde_json::from_str::<Value>(&line) else {
                    tracing::trace!(
                        target: "mpv.ipc",
                        line = %logger::redact_text(&line),
                        "ignored malformed mpv IPC line"
                    );
                    continue;
                };
                let Some(name) = value
                    .get("event")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                else {
                    log_command_reply(&value);
                    continue;
                };
                let capture_raw = tracing::enabled!(target: "mpv.ipc", tracing::Level::TRACE);
                let reason = value
                    .get("reason")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let file_error = value
                    .get("file_error")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let property = value
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let args = value
                    .get("args")
                    .and_then(Value::as_array)
                    .map(|args| {
                        args.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let playlist_entry_id = value.get("playlist_entry_id").and_then(Value::as_i64);
                let (data, raw) = if capture_raw {
                    (value.get("data").cloned(), value)
                } else {
                    (value.get_mut("data").map(Value::take), Value::Null)
                };
                let event = MpvEvent {
                    name,
                    reason,
                    file_error,
                    property,
                    data,
                    args,
                    playlist_entry_id,
                    raw,
                };
                if tx.send(event).is_err() {
                    tracing::trace!(target: "mpv.ipc", "mpv event receiver dropped");
                    break;
                }
            }
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                ) =>
            {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                tracing::trace!(target: "mpv.ipc", "mpv IPC read timed out while waiting for events");
                continue;
            }
            Err(error) => {
                tracing::trace!(target: "mpv.ipc", "mpv IPC read failed: {error}");
                break;
            }
        }
    }
    tracing::trace!(target: "mpv.ipc", "mpv IPC reader stopped");
}

pub(super) fn start_ipc_worker(
    path: &str,
    timeout: Duration,
    shutdown_requested: &AtomicBool,
    mut runtime_is_alive: impl FnMut() -> io::Result<bool>,
) -> io::Result<(IpcWorker, Receiver<MpvEvent>)> {
    let deadline = Instant::now() + timeout;
    let mut last_error = None;
    let mut backoff = Duration::from_millis(1);
    tracing::debug!(
        target: "mpv.ipc",
        ipc_path = path,
        timeout_ms = timeout.as_millis(),
        "waiting for mpv IPC"
    );
    while Instant::now() < deadline {
        if shutdown_requested.load(Ordering::SeqCst) {
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "mpv IPC wait cancelled by shutdown",
            ));
        }
        match IpcWorker::start(path) {
            Ok(worker) => return Ok(worker),
            Err(error) => {
                tracing::trace!(target: "mpv.ipc", ipc_path = path, "mpv IPC not ready yet: {error}");
                last_error = Some(error);
            }
        }
        if !runtime_is_alive()? {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "mpv stopped before IPC became ready",
            ));
        }
        if !crate::players::mpv::sleep_backoff_until(
            deadline,
            &mut backoff,
            Duration::from_millis(25),
        ) {
            break;
        }
    }
    let reason = last_error
        .map(|error| error.to_string())
        .unwrap_or_else(|| "no IPC connection attempt was made".to_string());
    Err(io::Error::new(
        io::ErrorKind::TimedOut,
        format!(
            "mpv IPC did not become ready within {}ms: {reason}",
            timeout.as_millis()
        ),
    ))
}

#[cfg(target_os = "windows")]
struct IpcConnection(Arc<std::fs::File>);

#[cfg(target_os = "windows")]
impl IpcConnection {
    fn new(file: std::fs::File) -> Self {
        Self(Arc::new(file))
    }

    fn closer(&self) -> StreamCloser {
        StreamCloser(Arc::clone(&self.0))
    }
}

#[cfg(target_os = "windows")]
impl io::Read for IpcConnection {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        io::Read::read(&mut &*self.0, buf)
    }
}

#[cfg(target_os = "windows")]
impl io::Read for &IpcConnection {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        io::Read::read(&mut &*self.0, buf)
    }
}

#[cfg(target_os = "windows")]
impl io::Write for IpcConnection {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        io::Write::write(&mut &*self.0, buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        io::Write::flush(&mut &*self.0)
    }
}

#[cfg(target_os = "windows")]
fn connect_ipc(path: &str) -> io::Result<IpcConnection> {
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map(IpcConnection::new)
}

#[cfg(target_os = "windows")]
fn connect_ipc_for_commands(path: &str) -> io::Result<IpcConnection> {
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map(IpcConnection::new)
}

#[cfg(target_os = "windows")]
fn set_ipc_command_read_timeout(_stream: &IpcConnection, _timeout: Duration) -> io::Result<()> {
    Ok(())
}

#[cfg(all(unix, not(target_os = "windows")))]
type IpcConnection = std::os::unix::net::UnixStream;

#[cfg(all(unix, not(target_os = "windows")))]
fn connect_ipc(path: &str) -> io::Result<IpcConnection> {
    let stream = std::os::unix::net::UnixStream::connect(path)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    Ok(stream)
}

#[cfg(all(unix, not(target_os = "windows")))]
fn connect_ipc_for_commands(path: &str) -> io::Result<IpcConnection> {
    let stream = std::os::unix::net::UnixStream::connect(path)?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    Ok(stream)
}

#[cfg(all(unix, not(target_os = "windows")))]
fn set_ipc_command_read_timeout(stream: &IpcConnection, timeout: Duration) -> io::Result<()> {
    stream.set_read_timeout(Some(timeout))
}

#[cfg(test)]
pub(super) mod test_server;

#[cfg(test)]
mod tests;
