use std::sync::OnceLock;

static SUPPORTED: OnceLock<bool> = OnceLock::new();

pub fn supported() -> bool {
    *SUPPORTED.get_or_init(probe)
}

pub fn cached_support() -> bool {
    SUPPORTED.get().copied().unwrap_or(false)
}

#[cfg(not(target_os = "windows"))]
const fn probe() -> bool {
    false
}

#[cfg(target_os = "windows")]
fn probe() -> bool {
    match windows_probe::supports_true_hdr() {
        Ok(supported) => supported,
        Err(error) => {
            tracing::debug!(target: "mpv.library", "could not query RTX Video HDR support: {error}");
            false
        }
    }
}

#[cfg(target_os = "windows")]
mod windows_probe {
    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
    use windows::Win32::Graphics::Direct3D11::{
        D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_SDK_VERSION, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
        D3D11_VIDEO_PROCESSOR_CONTENT_DESC, D3D11_VIDEO_USAGE_PLAYBACK_NORMAL, D3D11CreateDevice,
        ID3D11VideoContext, ID3D11VideoDevice,
    };
    use windows::Win32::Graphics::Dxgi::Common::DXGI_RATIONAL;
    use windows::core::{Error, GUID, HRESULT, Interface, Result};

    const NVIDIA_TRUE_HDR: GUID = GUID::from_u128(0xfdd62bb4_620b_4fd7_9ab3_1e59d0d544b3);
    const E_POINTER: HRESULT = HRESULT(0x8000_4003_u32 as i32);

    pub(super) fn supports_true_hdr() -> Result<bool> {
        let mut device = None;
        let mut context = None;
        // SAFETY: no adapter, software module or feature list is passed, and the
        // out-parameters are live locals.
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
        }
        let device: ID3D11VideoDevice = device.ok_or_else(|| Error::from(E_POINTER))?.cast()?;
        let context: ID3D11VideoContext = context.ok_or_else(|| Error::from(E_POINTER))?.cast()?;
        let rate = DXGI_RATIONAL {
            Numerator: 24,
            Denominator: 1,
        };
        let content = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
            InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            InputFrameRate: rate,
            InputWidth: 1920,
            InputHeight: 1080,
            OutputFrameRate: rate,
            OutputWidth: 1920,
            OutputHeight: 1080,
            Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
        };
        // SAFETY: `content` is a live, fully initialized local.
        let processors = unsafe { device.CreateVideoProcessorEnumerator(&content)? };
        // SAFETY: COM call on owned interfaces; index 0 always exists.
        let processor = unsafe { device.CreateVideoProcessor(&processors, 0)? };
        let mut supported = 0_u32;
        // SAFETY: `supported` is a live local of the advertised size, and the
        // processor belongs to the device behind `context`.
        let status = unsafe {
            context.VideoProcessorGetStreamExtension(
                &processor,
                0,
                &NVIDIA_TRUE_HDR,
                size_of::<u32>() as u32,
                (&raw mut supported).cast(),
            )
        };
        Ok(status >= 0 && supported != 0)
    }
}
