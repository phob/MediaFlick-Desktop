const FILTER = "sdr-to-hdr"

const videoRange = (item) => item.MediaStreams?.find((stream) => stream.Type === "Video")?.VideoRangeType

async function pickMovie(ctx, ranges) {
  const { Items } = await ctx.jellyfin(`/Items?userId=${ctx.account.userId}&recursive=true&includeItemTypes=Movie&isPlayed=false&sortBy=SortName&fields=MediaStreams&limit=800`)
  const movie = Items.find((item) => !item.UserData?.PlaybackPositionTicks && item.RunTimeTicks > 60 * 60 * 1e7 && ranges.includes(videoRange(item)))
  if (!movie) throw new Error(`no unplayed ${ranges.join(" or ")} movie without a resume point`)
  ctx.restoreItemAfterRun(movie.Id)
  ctx.step(`movie: ${movie.Name} (${movie.Id}), ${videoRange(movie)}`)
  return movie
}

async function videoState(ctx) {
  const [source, display, filters, expanded] = [await ctx.mpv("video-params"), await ctx.mpv("video-target-params"), await ctx.mpv("vf"), await ctx.mpv("inverse-tone-mapping")]
  return { source: source?.gamma, display: display?.gamma, expanded, separateSubtitles: filters.some((filter) => filter.label === FILTER) }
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

async function stop(ctx) {
  await ctx.key("q", { code: "KeyQ", keyCode: 81 })
  await ctx.until(async () => !(await ctx.player())?.active, "playback to stop", 30000)
}

export default async function sdrToHdr(ctx) {
  await ctx.signIn({})
  await ctx.until(async () => (await ctx.api("/api/status")).body?.bootstrap?.state === "ready", "the library", 200000)
  const sdr = await pickMovie(ctx, ["SDR"])
  const hdr = await pickMovie(ctx, ["HDR10"])
  const results = {}

  results.sdr = await play(ctx, sdr)
  if (results.sdr.display !== "pq") throw new Error(`the display is not in HDR mode (mpv targets ${results.sdr.display})`)
  ctx.check(results.sdr.source !== "pq" && results.sdr.expanded === true, `an SDR movie is expanded to HDR (${results.sdr.source})`)
  ctx.check(results.sdr.separateSubtitles, "its image subtitles are kept out of the expansion")
  await stop(ctx)

  results.hdr = await play(ctx, hdr)
  ctx.check(results.hdr.source === "pq" && results.hdr.expanded === false && !results.hdr.separateSubtitles, "an HDR movie is left as it is")
  await stop(ctx)

  results.sdrAgain = await play(ctx, sdr)
  ctx.check(results.sdrAgain.expanded === true && results.sdrAgain.separateSubtitles, "an SDR movie after an HDR one is expanded again")
  await stop(ctx)
  ctx.writeEvidence("sdr-to-hdr.json", results)
}
