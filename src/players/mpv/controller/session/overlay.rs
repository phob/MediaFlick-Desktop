use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, PoisonError};

use crate::playback::NativeOverlayFrame;
use crate::players::mpv::runtime::helper::HelperOverlayError;
use crate::players::mpv::runtime::helper_overlay::HelperOverlayTransport;

use super::super::ControllerMessage;

pub(in crate::players::mpv::controller) struct OverlayJob {
    pub(in crate::players::mpv::controller) frame: NativeOverlayFrame,
    pub(in crate::players::mpv::controller) reply: Sender<Result<NativeOverlayFrame, String>>,
}

#[derive(Clone)]
struct OverlayTarget {
    generation: u64,
    transport: Arc<Mutex<HelperOverlayTransport>>,
    content_size: Arc<AtomicU32>,
}

impl OverlayTarget {
    fn display_size(&self) -> (u16, u16) {
        let packed = self.content_size.load(Ordering::Acquire);
        ((packed >> 16) as u16, (packed & 0xffff) as u16)
    }
}

struct OverlaySlot {
    generation: u64,
    target: Option<OverlayTarget>,
}

pub(in crate::players::mpv::controller) struct OverlayShared {
    slot: Mutex<OverlaySlot>,
    fullscreen_gate_pending: AtomicBool,
}

impl Default for OverlayShared {
    fn default() -> Self {
        Self {
            slot: Mutex::new(OverlaySlot {
                generation: 0,
                target: None,
            }),
            fullscreen_gate_pending: AtomicBool::new(false),
        }
    }
}

impl OverlayShared {
    pub(in crate::players::mpv::controller) fn install(
        &self,
        transport: Arc<Mutex<HelperOverlayTransport>>,
        content_size: Arc<AtomicU32>,
    ) {
        let mut slot = self.slot.lock().unwrap_or_else(PoisonError::into_inner);
        slot.generation = slot.generation.wrapping_add(1);
        let generation = slot.generation;
        slot.target = Some(OverlayTarget {
            generation,
            transport,
            content_size,
        });
    }

    pub(in crate::players::mpv::controller) fn clear(&self) {
        let mut slot = self.slot.lock().unwrap_or_else(PoisonError::into_inner);
        slot.generation = slot.generation.wrapping_add(1);
        slot.target = None;
    }

    pub(in crate::players::mpv::controller) fn current_generation(&self) -> u64 {
        self.slot
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .generation
    }

    pub(in crate::players::mpv::controller) fn set_fullscreen_gate_pending(&self, pending: bool) {
        self.fullscreen_gate_pending
            .store(pending, Ordering::Release);
    }

    fn snapshot(&self) -> Option<OverlayTarget> {
        self.slot
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .target
            .clone()
    }
}

pub(in crate::players::mpv::controller) fn spawn_overlay_worker(
    shared: Arc<OverlayShared>,
    controller_tx: Sender<ControllerMessage>,
    shutdown_requested: Arc<AtomicBool>,
) -> Sender<OverlayJob> {
    let (tx, rx) = mpsc::channel::<OverlayJob>();
    crate::app::threads::spawn_named("mpv-overlay", move || {
        while let Ok(OverlayJob { frame, reply }) = rx.recv() {
            if shutdown_requested.load(Ordering::SeqCst) {
                let _ = reply.send(Ok(frame));
                continue;
            }
            let Some(target) = shared.snapshot() else {
                let _ = controller_tx.send(ControllerMessage::PresentOverlay { frame, reply });
                continue;
            };
            let display = frame
                .display_size
                .filter(|(w, h)| *w > 0 && *h > 0)
                .unwrap_or_else(|| target.display_size());
            let outcome = {
                let mut transport = target
                    .transport
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                transport.present_overlay(frame, display, || true)
            };
            match outcome {
                Ok((returned, exposes_video)) => {
                    if exposes_video && shared.fullscreen_gate_pending.load(Ordering::Acquire) {
                        let _ = controller_tx.send(ControllerMessage::OverlayExposedVideo);
                    }
                    let _ = reply.send(Ok(returned));
                }
                Err(HelperOverlayError::TimedOut(returned)) => {
                    let _ = reply.send(Ok(returned));
                }
                Err(HelperOverlayError::Composition(error)) => {
                    let _ = reply.send(Err(error));
                }
                Err(HelperOverlayError::HelperExited(returned, reason)) => {
                    let _ = controller_tx.send(ControllerMessage::RecoverOverlay {
                        generation: target.generation,
                        frame: returned,
                        reason,
                        reply,
                    });
                }
            }
        }
    });
    tx
}
