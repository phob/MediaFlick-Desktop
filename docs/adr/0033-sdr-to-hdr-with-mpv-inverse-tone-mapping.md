# 0033. The built-in player expands SDR video to HDR with mpv's inverse tone mapping

Status: Accepted (2026-12-30). Requested by the operator.

## Context

On a display in HDR mode, SDR video stays at SDR white and looks dull next to
HDR titles. The operator's external mpv expands it with NVIDIA RTX Video HDR
(`d3d11vpp=nvidia-true-hdr`), and the built-in player should look the same.

## Decision

- While the display is in HDR mode (`video-target-params/gamma` is `pq` or
  `hlg`) and the video is not HDR (`video-params/gamma`), the controller turns on
  mpv's `inverse-tone-mapping`. There is no setting: on an SDR display nothing
  changes.
- It is off for HDR video, where it would also brighten scenes darker than the
  display allows.
- With it goes the filter `format=gamma=srgb`, which only labels the video. mpv
  expands image subtitles (PGS, VobSub) together with the video while both have
  the same transfer function. It reads sRGB video as gamma 2.2
  (`treat-srgb-as-power22=auto`) and the subtitles as sRGB, so they stay at SDR
  white: 80 instead of about 430 nits on the test display.
- `tone-mapping` stays untouched, so the player's HDR tone mapping menu keeps
  working. Of its curves, only the automatic one expands.

## Rejected alternatives

- RTX Video HDR: it reports HDR output but at times brightens nothing, in external
  mpv too. That coincided with an open browser. It also needs a recent NVIDIA card and Windows,
  and expands image subtitles unless they are drawn into the video first.
- The `bt.2446a` curve: brighter midtones than RTX Video HDR, and it would
  overwrite the choice in the tone mapping menu.

## Consequences

- The label also makes the picture gamma 2.2 instead of 2.4, slightly lighter in
  the shadows. With it the brightness distribution comes close to RTX Video HDR
  on the same frames.
- An mpv or libplacebo update can change how overlays are mapped. Measure image
  subtitles on the screen after one; mpv's properties do not show it.
- Measured on Windows only. Linux uses the same path where mpv reports an HDR
  display.
