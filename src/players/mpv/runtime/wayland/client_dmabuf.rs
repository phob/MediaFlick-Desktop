use std::sync::Arc;

use wayland_client::protocol::wl_buffer;
use wayland_client::{Connection, Dispatch, Proxy, QueueHandle};
use wayland_protocols::wp::linux_dmabuf::zv1::client::{
    zwp_linux_buffer_params_v1, zwp_linux_dmabuf_feedback_v1, zwp_linux_dmabuf_v1,
};
use wayland_server::Resource as _;

use super::client::{AppState, DmaBufParamsTag, DmabufFeedbackTag, FeedbackEvent, HostBufferTag};

impl Dispatch<zwp_linux_dmabuf_v1::ZwpLinuxDmabufV1, ()> for AppState {
    fn event(
        state: &mut Self,
        _: &zwp_linux_dmabuf_v1::ZwpLinuxDmabufV1,
        event: zwp_linux_dmabuf_v1::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            zwp_linux_dmabuf_v1::Event::Format { format } => {
                state.host.dmabuf_formats.push((format, 0));
            }
            zwp_linux_dmabuf_v1::Event::Modifier {
                format,
                modifier_hi,
                modifier_lo,
            } => {
                let modifier = (u64::from(modifier_hi) << 32) | u64::from(modifier_lo);
                state.host.dmabuf_formats.push((format, modifier));
            }
            _ => {}
        }
    }
}

impl Dispatch<zwp_linux_dmabuf_feedback_v1::ZwpLinuxDmabufFeedbackV1, DmabufFeedbackTag>
    for AppState
{
    fn event(
        state: &mut Self,
        _: &zwp_linux_dmabuf_feedback_v1::ZwpLinuxDmabufFeedbackV1,
        event: zwp_linux_dmabuf_feedback_v1::Event,
        _: &DmabufFeedbackTag,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if state.host.dmabuf_feedback_done
            && matches!(
                event,
                zwp_linux_dmabuf_feedback_v1::Event::MainDevice { .. }
                    | zwp_linux_dmabuf_feedback_v1::Event::FormatTable { .. }
            )
        {
            state.host.dmabuf_feedback.clear();
            state.host.dmabuf_feedback_done = false;
        }
        match event {
            zwp_linux_dmabuf_feedback_v1::Event::MainDevice { device } => {
                let rdev = <[u8; 8]>::try_from(device.as_slice())
                    .ok()
                    .map(u64::from_ne_bytes)
                    .or_else(|| {
                        <[u8; 4]>::try_from(device.as_slice())
                            .ok()
                            .map(|bytes| u64::from(u32::from_ne_bytes(bytes)))
                    });
                if let Some(rdev) = rdev {
                    state.host.ui.set_main_device_rdev(rdev);
                }
                state
                    .host
                    .dmabuf_feedback
                    .push(FeedbackEvent::MainDevice(device));
            }
            zwp_linux_dmabuf_feedback_v1::Event::FormatTable { fd, size } => {
                state.host.dmabuf_feedback.push(FeedbackEvent::FormatTable {
                    fd: Arc::new(fd),
                    size,
                });
            }
            zwp_linux_dmabuf_feedback_v1::Event::TrancheTargetDevice { device } => {
                state
                    .host
                    .dmabuf_feedback
                    .push(FeedbackEvent::TrancheTargetDevice(device));
            }
            zwp_linux_dmabuf_feedback_v1::Event::TrancheFlags { flags } => {
                state
                    .host
                    .dmabuf_feedback
                    .push(FeedbackEvent::TrancheFlags(u32::from(flags)));
            }
            zwp_linux_dmabuf_feedback_v1::Event::TrancheFormats { indices } => {
                state
                    .host
                    .dmabuf_feedback
                    .push(FeedbackEvent::TrancheFormats(indices));
            }
            zwp_linux_dmabuf_feedback_v1::Event::TrancheDone => {
                state.host.dmabuf_feedback.push(FeedbackEvent::TrancheDone);
            }
            zwp_linux_dmabuf_feedback_v1::Event::Done => {
                state.host.dmabuf_feedback.push(FeedbackEvent::Done);
                state.host.dmabuf_feedback_done = true;
            }
            _ => {}
        }
    }
}

impl Dispatch<zwp_linux_buffer_params_v1::ZwpLinuxBufferParamsV1, DmaBufParamsTag> for AppState {
    wayland_client::event_created_child!(AppState, zwp_linux_buffer_params_v1::ZwpLinuxBufferParamsV1, [
        zwp_linux_buffer_params_v1::EVT_CREATED_OPCODE => (wl_buffer::WlBuffer, HostBufferTag::Video),
    ]);

    fn event(
        state: &mut Self,
        params: &zwp_linux_buffer_params_v1::ZwpLinuxBufferParamsV1,
        event: zwp_linux_buffer_params_v1::Event,
        tag: &DmaBufParamsTag,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match tag {
            DmaBufParamsTag::VideoImmed => {
                params.destroy();
            }
            DmaBufParamsTag::Ui(req_id) => {
                state
                    .host
                    .handle_ui_dmabuf_params_event(*req_id, params, event);
            }
            DmaBufParamsTag::Video(weak_cparams) => {
                let Ok(cparams) = weak_cparams.upgrade() else {
                    params.destroy();
                    return;
                };
                match event {
                    zwp_linux_buffer_params_v1::Event::Created { buffer } => {
                        if let Some(dh) = state.bridge.dhandle.as_ref()
                            && let Ok(client) = dh.get_client(cparams.id())
                            && let Ok(cbuf) = client.create_resource::<
                                wayland_server::protocol::wl_buffer::WlBuffer,
                                (),
                                AppState,
                            >(dh, 1, ())
                        {
                            let hid = buffer.id();
                            state
                                .bridge
                                .buffer_id_by_client
                                .insert(cbuf.id(), hid.clone());
                            state.bridge.video_buffers.insert(
                                hid,
                                super::bridge::VideoBufferEntry {
                                    host_buffer: buffer,
                                    client_buffer: cbuf.downgrade(),
                                    _fds: Vec::new(),
                                },
                            );
                            cparams.created(&cbuf);
                        } else {
                            buffer.destroy();
                            cparams.failed();
                        }
                        params.destroy();
                    }
                    zwp_linux_buffer_params_v1::Event::Failed => {
                        cparams.failed();
                        params.destroy();
                    }
                    _ => {}
                }
            }
        }
    }
}
