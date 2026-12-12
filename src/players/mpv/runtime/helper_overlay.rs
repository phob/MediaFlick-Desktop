use std::ffi::{c_int, c_void};
use std::fs::File;
use std::io::{self, BufReader, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde_json::json;

use crate::playback::{NativeOverlayFrame, OverlayRect};

use super::helper::{HELPER_OVERLAY_TIMEOUT, HelperOverlayError, read_control_json_line};

const PROT_READ: c_int = 1;
const PROT_READ_WRITE: c_int = 3;
const MAP_SHARED: c_int = 1;

unsafe extern "C" {
    fn posix_fallocate(fd: c_int, offset: i64, len: i64) -> c_int;
    fn mmap(
        addr: *mut c_void,
        length: usize,
        prot: c_int,
        flags: c_int,
        fd: c_int,
        offset: i64,
    ) -> *mut c_void;
    fn munmap(addr: *mut c_void, length: usize) -> c_int;
}

pub(crate) struct OverlayMmap {
    ptr: *mut u8,
    len: usize,
    writable: bool,
}

// SAFETY: `OverlayMmap` exclusively owns its mapping and unmaps it on drop;
// concurrent access across processes is serialized by the helper control socket.
unsafe impl Send for OverlayMmap {}

impl OverlayMmap {
    pub(crate) fn map_rw(file: &File, needed: usize) -> io::Result<Self> {
        if needed == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "overlay mapping size cannot be zero",
            ));
        }
        let current = usize::try_from(file.metadata()?.len()).unwrap_or(0);
        let size = current.max(needed);
        if size > current {
            let length = i64::try_from(size).map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidInput, "overlay file size overflow")
            })?;
            loop {
                // SAFETY: `file` is a valid writable file descriptor; pre-allocating prevents SIGBUS on full tmpfs.
                let rc = unsafe { posix_fallocate(file.as_raw_fd(), 0, length) };
                if rc == 0 {
                    break;
                }
                let error = io::Error::from_raw_os_error(rc);
                if error.kind() != io::ErrorKind::Interrupted {
                    return Err(error);
                }
            }
        }
        Self::map(file, size, true)
    }

    pub(crate) fn map_ro(file: &File, needed: usize) -> io::Result<Self> {
        if needed == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "overlay mapping size cannot be zero",
            ));
        }
        let current = usize::try_from(file.metadata()?.len()).unwrap_or(0);
        if current < needed {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "overlay file smaller than frame payload",
            ));
        }
        Self::map(file, current, false)
    }

    fn map(file: &File, size: usize, writable: bool) -> io::Result<Self> {
        let prot = if writable { PROT_READ_WRITE } else { PROT_READ };
        // SAFETY: `file` is open and at least `size` bytes long; mapping is unmapped in `Drop`.
        let raw = unsafe {
            mmap(
                std::ptr::null_mut(),
                size,
                prot,
                MAP_SHARED,
                file.as_raw_fd(),
                0,
            )
        };
        if raw.is_null() || raw == usize::MAX as *mut c_void {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            ptr: raw.cast::<u8>(),
            len: size,
            writable,
        })
    }

    pub(crate) const fn len(&self) -> usize {
        self.len
    }

    pub(crate) fn as_slice(&self, offset: usize, len: usize) -> Option<&[u8]> {
        let end = offset.checked_add(len)?;
        if end > self.len {
            return None;
        }
        // SAFETY: `offset + len <= self.len`, and the mapping stays valid until `Drop`.
        Some(unsafe { std::slice::from_raw_parts(self.ptr.add(offset), len) })
    }

    pub(crate) fn as_mut_slice(&mut self, offset: usize, len: usize) -> Option<&mut [u8]> {
        if !self.writable {
            return None;
        }
        let end = offset.checked_add(len)?;
        if end > self.len {
            return None;
        }
        // SAFETY: `self` holds exclusive mutable access to a writable mapping of `self.len` bytes.
        Some(unsafe { std::slice::from_raw_parts_mut(self.ptr.add(offset), len) })
    }
}

impl Drop for OverlayMmap {
    fn drop(&mut self) {
        // SAFETY: `self.ptr` was returned by `mmap` with length `self.len`.
        let _ = unsafe { munmap(self.ptr.cast::<c_void>(), self.len) };
    }
}

enum DrainError {
    StillPending,
    Io(io::Error),
}

pub(crate) struct HelperOverlayTransport {
    stream: UnixStream,
    reader: BufReader<UnixStream>,
    overlay_file: File,
    mapping: Option<OverlayMmap>,
    mapped_dims: Option<(u16, u16)>,
    next_overlay_seq: u64,
    in_flight_seq: Option<u64>,
    pending_reply: String,
    ui_exposes_video: Arc<AtomicBool>,
}

impl HelperOverlayTransport {
    pub(crate) fn new(
        stream: UnixStream,
        overlay_file: File,
        ui_exposes_video: Arc<AtomicBool>,
    ) -> io::Result<Self> {
        let reader = BufReader::new(stream.try_clone()?);
        Ok(Self {
            stream,
            reader,
            overlay_file,
            mapping: None,
            mapped_dims: None,
            next_overlay_seq: 1,
            in_flight_seq: None,
            pending_reply: String::new(),
            ui_exposes_video,
        })
    }

    fn read_reply_value(
        &mut self,
        timeout: Option<Duration>,
    ) -> io::Result<Option<serde_json::Value>> {
        self.reader.get_ref().set_read_timeout(timeout)?;
        let Some(raw) = read_control_json_line(&mut self.reader, &mut self.pending_reply)? else {
            return Ok(None);
        };
        let value = serde_json::from_str::<serde_json::Value>(raw.trim())
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        Ok(Some(value))
    }

    fn drain_pending_overlay(&mut self) -> Result<(), DrainError> {
        let Some(expected) = self.in_flight_seq else {
            return Ok(());
        };
        loop {
            match self.read_reply_value(Some(Duration::from_millis(5))) {
                Ok(Some(val)) => {
                    let seq = val.get("seq").and_then(serde_json::Value::as_u64);
                    if seq.is_some_and(|seen| seen >= expected) || seq.is_none() {
                        self.in_flight_seq = None;
                        return Ok(());
                    }
                }
                Ok(None) => return Err(DrainError::StillPending),
                Err(error) => return Err(DrainError::Io(error)),
            }
        }
    }

    fn write_frame_to_mmap(&mut self, frame: &NativeOverlayFrame) -> io::Result<()> {
        let needed = frame.pixels.len();
        if self
            .mapping
            .as_ref()
            .is_none_or(|mapping| mapping.len() < needed)
        {
            self.mapping = Some(OverlayMmap::map_rw(&self.overlay_file, needed)?);
            self.mapped_dims = None;
        }
        let Some(dst) = self
            .mapping
            .as_mut()
            .and_then(|mapping| mapping.as_mut_slice(0, needed))
        else {
            return Err(io::Error::other("overlay mapping unavailable"));
        };
        if self.mapped_dims == Some((frame.width, frame.height)) && !frame.dirty.is_empty() {
            copy_dirty_rects(dst, &frame.pixels, frame.width, frame.height, &frame.dirty);
        } else {
            dst.copy_from_slice(&frame.pixels);
            self.mapped_dims = Some((frame.width, frame.height));
        }
        Ok(())
    }

    fn await_overlay_reply(
        &mut self,
        seq: u64,
        frame: NativeOverlayFrame,
        exposes_video: bool,
        is_alive: &mut impl FnMut() -> bool,
    ) -> Result<(NativeOverlayFrame, bool), HelperOverlayError> {
        let deadline = Instant::now() + HELPER_OVERLAY_TIMEOUT;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(HelperOverlayError::TimedOut(frame));
            }
            match self.read_reply_value(Some(remaining)) {
                Ok(None) => return Err(HelperOverlayError::TimedOut(frame)),
                Ok(Some(val)) => {
                    let reply_seq = val.get("seq").and_then(serde_json::Value::as_u64);
                    if reply_seq.is_some_and(|seen| seen < seq) {
                        continue;
                    }
                    self.in_flight_seq = None;
                    if val.get("ok").and_then(serde_json::Value::as_bool) == Some(true) {
                        self.ui_exposes_video
                            .store(exposes_video, Ordering::Release);
                        return Ok((frame, exposes_video));
                    }
                    let message = val
                        .get("error")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("native UI composition failed")
                        .to_string();
                    return Err(HelperOverlayError::Composition(message));
                }
                Err(error) => {
                    return Err(classify_io_error(frame, &error, is_alive));
                }
            }
        }
    }

    pub(crate) fn present_overlay(
        &mut self,
        frame: NativeOverlayFrame,
        display: (u16, u16),
        mut is_alive: impl FnMut() -> bool,
    ) -> Result<(NativeOverlayFrame, bool), HelperOverlayError> {
        frame.validate().map_err(HelperOverlayError::Composition)?;
        if display.0 == 0 || display.1 == 0 {
            return Err(HelperOverlayError::Composition(
                "native overlay display dimensions are empty".to_string(),
            ));
        }
        match self.drain_pending_overlay() {
            Ok(()) => {}
            Err(DrainError::StillPending) => {
                self.mapped_dims = None;
                if !is_alive() {
                    return Err(HelperOverlayError::HelperExited(
                        frame,
                        "previous overlay reply still pending".to_string(),
                    ));
                }
                return Err(HelperOverlayError::TimedOut(frame));
            }
            Err(DrainError::Io(error)) => {
                self.mapped_dims = None;
                return Err(classify_io_error(frame, &error, &mut is_alive));
            }
        }
        if let Err(error) = self.write_frame_to_mmap(&frame) {
            self.mapped_dims = None;
            return Err(HelperOverlayError::HelperExited(frame, error.to_string()));
        }

        let exposes_video = frame.exposes_video();
        let seq = self.next_overlay_seq;
        self.next_overlay_seq = self.next_overlay_seq.wrapping_add(1).max(1);
        let cmd = json!({
            "cmd": "overlay",
            "seq": seq,
            "w": frame.width,
            "h": frame.height,
            "dw": display.0,
            "dh": display.1,
            "len": frame.pixels.len(),
        });
        let mut payload = serde_json::to_vec(&cmd)
            .map_err(|error| HelperOverlayError::Composition(error.to_string()))?;
        payload.push(b'\n');
        if let Err(error) = self
            .stream
            .write_all(&payload)
            .and_then(|()| self.stream.flush())
        {
            return Err(classify_io_error(frame, &error, &mut is_alive));
        }
        self.in_flight_seq = Some(seq);
        self.await_overlay_reply(seq, frame, exposes_video, &mut is_alive)
    }
}

fn copy_dirty_rects(dst: &mut [u8], src: &[u8], width: u16, height: u16, dirty: &[OverlayRect]) {
    let stride = usize::from(width) * 4;
    for rect in dirty {
        let x0 = usize::from(rect.x.min(width));
        let y0 = usize::from(rect.y.min(height));
        let x1 = usize::from(rect.x.saturating_add(rect.width).min(width));
        let y1 = usize::from(rect.y.saturating_add(rect.height).min(height));
        if x1 <= x0 || y1 <= y0 {
            continue;
        }
        let row_bytes = (x1 - x0) * 4;
        for y in y0..y1 {
            let start = y * stride + x0 * 4;
            let end = start + row_bytes;
            dst[start..end].copy_from_slice(&src[start..end]);
        }
    }
}

fn classify_io_error(
    frame: NativeOverlayFrame,
    error: &io::Error,
    is_alive: &mut impl FnMut() -> bool,
) -> HelperOverlayError {
    if !is_alive() {
        return HelperOverlayError::HelperExited(frame, error.to_string());
    }
    if matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
    ) {
        return HelperOverlayError::TimedOut(frame);
    }
    HelperOverlayError::HelperExited(frame, error.to_string())
}
