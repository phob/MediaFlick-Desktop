# 0033. The built-in player expands SDR video with RTX Video HDR, or with mpv when that does nothing

Status: Accepted (2026-12-31). Requested by the operator.

## Context

On a display in HDR mode, SDR video stays at SDR white and looks dull next to
HDR titles. The operator prefers NVIDIA RTX Video HDR, but only one program can
use it at a time: while a browser plays video, mpv's filter still reports HDR
output and brightens nothing. It also needs Windows and a recent NVIDIA card.

## Decision

- While the display is in HDR mode (`video-target-params/gamma` is `pq` or
  `hlg`) and the video is not HDR (`video-params/gamma`), the controller expands
  the video. There is no setting: HDR video and SDR displays are left alone.
- RTX Video HDR (`d3d11vpp=nvidia-true-hdr`) comes first when the driver offers
  it and the NVIDIA App has not switched it off. The switch is
  `_User_Global_VAL_TrueHDR` under the display adapter class key in the registry.
  It is read again for every decision, because it can change while the app runs.
  When the value is missing, the live check below decides.
- The live check reads `video-out-params/max-pq-y`, the peak mpv measures in each
  frame. An inactive RTX Video HDR maps SDR white to 80 nits, a PQ value of 0.486,
  so nothing gets brighter than that. An active one exceeds it in highlights.
  - Above 0.505 (97 nits), RTX Video HDR works.
  - From 0.420 (41 nits) to 0.505, it looks inactive. Four such samples in a row
    at the start (400 ms apart), or three later (2 s apart), switch to mpv.
  - Below 0.420 the scene is too dark to tell and changes nothing.
  - Four samples without PQ output switch to mpv too: the filter passed the video
    through.
  - Samples count only while the video moves. When SVP starts, the picture stands
    still for a second or so and the output is still SDR.
- After a switch to mpv, RTX Video HDR stays off until the next file, so the
  picture does not alternate between the two.
- mpv's own way is `inverse-tone-mapping` with the filter `format=gamma=srgb`,
  which only labels the video. mpv expands image subtitles (PGS, VobSub) together
  with the video while both have the same transfer function. It reads sRGB video
  as gamma 2.2 (`treat-srgb-as-power22=auto`) and the subtitles as sRGB, so they
  stay at SDR white.
- With RTX Video HDR, a selected image subtitle is drawn into the video before the
  conversion. Without SVP the frame has to be copied from the graphics card for
  that (`format=p010`). With SVP it already is in memory.
- `tone-mapping` stays untouched, so the player's HDR tone mapping menu keeps
  working. Of its curves, only the automatic one expands.

## Rejected alternatives

- Only mpv, or only RTX Video HDR: the operator wants RTX Video HDR when it works,
  and it often does not.
- `image-subs-hdr-peak` instead of drawing the subtitles first, which would keep
  frames on the graphics card. White PGS subtitles on RTX Video HDR output reach
  798 nits from 1000 up, and 10000 nits with `sdr` and every number tried from 100
  to 800 (mpv 0.42).
- The `bt.2446a` curve for mpv: brighter midtones than RTX Video HDR, and it would
  overwrite the choice in the tone mapping menu.

## Consequences

- When RTX Video HDR is inactive, the first seconds of a file show SDR brightness
  before mpv takes over. In a dark opening that lasts until the first brighter
  scene.
- A long scene whose highlights stay between 41 and 97 nits looks like an inactive
  RTX Video HDR and switches to mpv for the rest of the file.
- With mpv, the label also makes the picture gamma 2.2 instead of 2.4, slightly
  lighter in the shadows.
- A driver, mpv or libplacebo update can change the brightness of an inactive RTX
  Video HDR or how overlays are mapped. Measure both on the output after one; mpv's
  properties do not show the subtitles.
- Measured on Windows only. Linux always uses mpv, where mpv reports an HDR display.
