### Fixed

- Fixed built-in Windows `libmpv` playback failing to start with `libmpv rejected option gpu-api: error setting option` by configuring `gpu-api=d3d11,opengl` and `gpu-context=d3d11,win` instead of listing Vulkan backends (`vulkan`, `winvk`) that are intentionally disabled in the bundled Windows `libmpv-2.dll`.
