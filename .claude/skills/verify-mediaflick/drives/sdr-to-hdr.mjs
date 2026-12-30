const FILTER = "sdr-to-hdr"
const SUBTITLE_FILTER = "sdr-to-hdr-subtitles"
const SWITCH = { role: "switch", name: "SDR to HDR" }

const videoRange = (item) => item.MediaStreams?.find((stream) => stream.Type === "Video")?.VideoRangeType

const hasImageSubtitles = (item) => item.MediaStreams?.some((stream) => stream.Type === "Subtitle" && /pgs/i.test(stream.Codec) && !stream.IsExternal)

async function pickMovie(ctx, ranges, accept = () => true) {
  const { Items } = await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&recursive=true&includeItemTypes=Movie&isPlayed=false&sortBy=SortName&fields=MediaStreams&limit=800`)
  const movie = Items.find((item) => !item.UserData?.PlaybackPositionTicks && item.RunTimeTicks > 60 * 60 * 1e7 && ranges.includes(videoRange(item)) && accept(item))
  if (!movie) throw new Error(`no unplayed ${ranges.join(" or ")} movie without a resume point`)
  ctx.restoreItemAfterRun(movie.Id)
  ctx.step(`movie: ${movie.Name} (${movie.Id}), ${videoRange(movie)}`)
  return movie
}

async function dismissUpdateNotice(ctx) {
  if (await ctx.app.evaluate(`!!document.querySelector(".update-notice")`)) await ctx.press({ role: "button", name: "Dismiss update notification" })
}

async function setSwitch(ctx, on) {
  await dismissUpdateNotice(ctx)
  await ctx.press({ role: "link", name: "Settings" })
  await ctx.until(async () => (await ctx.pathname()) === "/settings/playback", "the Playback shelf")
  await ctx.press({ role: "link", name: "Player & Controls" })
  await ctx.find(SWITCH, { timeout: 30000 })
  ctx.check((await ctx.state(SWITCH)).checked === !on, `SDR to HDR starts ${on ? "off" : "on"}`)
  await ctx.press(SWITCH)
  await ctx.press({ role: "button", name: "Save" })
  await ctx.until(() => (ctx.readConfig("settings.json")?.sdr_to_hdr === true) === on, `settings.json to record SDR to HDR ${on ? "on" : "off"}`)
  await ctx.until(async () => (await ctx.state({ role: "button", name: "Save" })).disabled === true, "the save bar settles")
}

async function videoState(ctx) {
  const [source, output, display, filters] = [await ctx.mpv("video-params"), await ctx.mpv("video-out-params"), await ctx.mpv("video-target-params"), await ctx.mpv("vf")]
  return { source: source?.gamma, output: output?.gamma, display: display?.gamma, filtered: filters.some((filter) => filter.label === FILTER) }
}

async function play(ctx, movie) {
  await ctx.app.route(`/item/${movie.Id}`)
  await ctx.press({ role: "button", name: "Play" })
  await ctx.until(async () => {
    const state = await ctx.player()
    return state?.active && state.itemId === movie.Id && state.positionMs > 1500
  }, "playback running", 60000)
  if ((await ctx.mpv("mute")) !== true) await ctx.key("m", { code: "KeyM", keyCode: 77 })
  await ctx.sleep(1500)
  return videoState(ctx)
}

async function filterOrder(ctx) {
  return (await ctx.mpv("vf")).map((filter) => filter.label).filter((label) => label?.startsWith(FILTER))
}

async function checkSubtitles(ctx) {
  const image = (await ctx.mpv("track-list")).find((track) => track.type === "sub" && track.codec === "hdmv_pgs_subtitle")
  if (!image) throw new Error("mpv lists no PGS subtitle for this movie")
  await ctx.mpvCommand(["set_property", "sid", "no"])
  await ctx.sleep(1500)
  const off = await filterOrder(ctx)
  ctx.check(!off.includes(SUBTITLE_FILTER), `without subtitles only the video is converted (${off})`)
  await ctx.mpvCommand(["set_property", "sid", image.id])
  await ctx.sleep(1500)
  const on = await filterOrder(ctx)
  ctx.check(on.includes(SUBTITLE_FILTER) && on.indexOf(SUBTITLE_FILTER) < on.indexOf(FILTER), `image subtitles are drawn before the conversion (${on})`)
  return { off, on }
}

async function stop(ctx) {
  await ctx.key("q", { code: "KeyQ", keyCode: 81 })
  await ctx.until(async () => !(await ctx.player())?.active, "playback to stop", 30000)
}

export default async function sdrToHdr(ctx) {
  await ctx.signIn({})
  await ctx.until(async () => (await ctx.api("/api/status")).body?.bootstrap?.state === "ready", "the library", 200000)
  const { capabilities } = await ctx.until(async () => {
    const { body } = await ctx.api("/api/settings")
    return body?.capabilities ? body : null
  }, "the settings")
  if (!capabilities.sdrToHdr) throw new Error("this PC has no RTX Video HDR; run on Windows with a supported NVIDIA GPU")
  const sdr = await pickMovie(ctx, ["SDR"], hasImageSubtitles)
  const hdr = await pickMovie(ctx, ["HDR10"])
  const results = {}

  results.off = await play(ctx, sdr)
  if (results.off.display !== "pq") throw new Error(`the display is not in HDR mode (mpv targets ${results.off.display})`)
  ctx.check(!results.off.filtered && results.off.output === results.off.source, `switched off, SDR stays SDR (${results.off.output})`)
  await stop(ctx)

  await setSwitch(ctx, true)
  await ctx.screenshot("01-switch-on")
  results.on = await play(ctx, sdr)
  ctx.check(results.on.filtered && results.on.source !== "pq" && results.on.output === "pq", `switched on, SDR plays as HDR (${results.on.source} -> ${results.on.output})`)
  results.subtitles = await checkSubtitles(ctx)
  await stop(ctx)

  results.hdr = await play(ctx, hdr)
  ctx.check(!results.hdr.filtered && results.hdr.source === "pq" && results.hdr.output === "pq", "an HDR movie plays without the conversion")
  await stop(ctx)

  await setSwitch(ctx, false)
  results.offAgain = await play(ctx, sdr)
  ctx.check(!results.offAgain.filtered && results.offAgain.output === results.offAgain.source, "switched off again, SDR stays SDR")
  await stop(ctx)
  ctx.writeEvidence("sdr-to-hdr.json", results)
}
