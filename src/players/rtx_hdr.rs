#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum RtxAvailability {
    #[default]
    Unsupported,
    Disabled,
    Candidate,
}

pub fn availability() -> RtxAvailability {
    if driver::supports_true_hdr() {
        from_app_toggles(&driver::app_toggles())
    } else {
        RtxAvailability::Unsupported
    }
}

fn from_app_toggles(toggles: &[u32]) -> RtxAvailability {
    if !toggles.is_empty() && toggles.iter().all(|toggle| *toggle == 0) {
        RtxAvailability::Disabled
    } else {
        RtxAvailability::Candidate
    }
}

#[cfg(not(target_os = "windows"))]
mod driver {
    pub(super) const fn supports_true_hdr() -> bool {
        false
    }

    pub(super) const fn app_toggles() -> Vec<u32> {
        Vec::new()
    }
}

#[cfg(target_os = "windows")]
mod driver {
    use std::sync::OnceLock;

    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
    use windows::Win32::Graphics::Direct3D11::{
        D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_SDK_VERSION, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
        D3D11_VIDEO_PROCESSOR_CONTENT_DESC, D3D11_VIDEO_USAGE_PLAYBACK_NORMAL, D3D11CreateDevice,
        ID3D11VideoContext, ID3D11VideoDevice,
    };
    use windows::Win32::Graphics::Dxgi::Common::DXGI_RATIONAL;
    use windows::core::{Error, GUID, HRESULT, Interface, Result};
    use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, KEY_READ};

    use crate::players::mpv::svp::RegistryKey;

    const NVIDIA_TRUE_HDR: GUID = GUID::from_u128(0xfdd62bb4_620b_4fd7_9ab3_1e59d0d544b3);
    const E_POINTER: HRESULT = HRESULT(0x8000_4003_u32 as i32);

    const DISPLAY_ADAPTERS: &str =
        r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    const APP_TOGGLE: &str = "_User_Global_VAL_TrueHDR";

    pub(super) fn supports_true_hdr() -> bool {
        static SUPPORTED: OnceLock<bool> = OnceLock::new();
        *SUPPORTED.get_or_init(|| {
            probe().unwrap_or_else(|error| {
                tracing::debug!(target: "mpv.library", "could not query RTX Video HDR support: {error}");
                false
            })
        })
    }

    pub(super) fn app_toggles() -> Vec<u32> {
        let Some(adapters) = RegistryKey::open(HKEY_LOCAL_MACHINE, DISPLAY_ADAPTERS, KEY_READ)
        else {
            return Vec::new();
        };
        (0..)
            .map_while(|index| adapters.subkey_name(index))
            .filter(|name| name.len() == 4 && name.bytes().all(|byte| byte.is_ascii_digit()))
            .filter_map(|name| {
                adapters
                    .open_subkey(&name, KEY_READ)?
                    .dword_value(APP_TOGGLE)
            })
            .collect()
    }

    fn probe() -> Result<bool> {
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

#[cfg(test)]
mod tests {
    use super::{RtxAvailability, from_app_toggles};

    #[test]
    fn the_nvidia_app_toggle_rules_rtx_out_only_when_every_driver_has_it_off() {
        assert_eq!(from_app_toggles(&[0]), RtxAvailability::Disabled);
        assert_eq!(from_app_toggles(&[0, 0]), RtxAvailability::Disabled);
        assert_eq!(from_app_toggles(&[1]), RtxAvailability::Candidate);
        assert_eq!(from_app_toggles(&[0, 1]), RtxAvailability::Candidate);
    }

    #[test]
    fn a_missing_toggle_leaves_the_answer_to_the_live_check() {
        assert_eq!(from_app_toggles(&[]), RtxAvailability::Candidate);
    }
}
