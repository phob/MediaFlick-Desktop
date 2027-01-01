const FILTER = "sdr-to-hdr"
const CHOSEN = /changed SDR to HDR conversion mode="(\w+)" image_subtitles=(\w+) rtx=(\w+)/g
const REJECTED = /could not change SDR to HDR conversion.*mode="rtx"/
const FELL_BACK = /RTX Video HDR is inactive, falling back to mpv/
const BRIGHTENING = /RTX Video HDR is brightening the video/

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

async function videoState(ctx) {
  const [source, output, display, filters, expanded, hwdec] = [
    await ctx.mpv("video-params"),
    await ctx.mpv("video-out-params"),
    await ctx.mpv("video-target-params"),
    await ctx.mpv("vf"),
    await ctx.mpv("inverse-tone-mapping"),
    await ctx.mpv("hwdec-current"),
  ]
  return {
    source: source?.gamma,
    output: output?.gamma,
    maxPqY: output?.["max-pq-y"],
    display: display?.gamma,
    expanded,
    hwdec,
    filters: filters.map((filter) => `${filter.label ?? ""}:${filter.name}`),
    converter: filters.find((filter) => filter.label === FILTER)?.name,
  }
}

async function play(ctx, movie) {
  const logStart = ctx.appLog().length
  await ctx.app.route(`/item/${movie.Id}`)
  await ctx.press({ role: "button", name: "Play" })
  await ctx.until(async () => {
    const state = await ctx.player()
    return state?.active && state.itemId === movie.Id && state.positionMs > 1500
  }, "playback running", 60000)
  if ((await ctx.mpv("mute")) !== true) await ctx.key("m", { code: "KeyM", keyCode: 77 })
  return () => ctx.appLog().slice(logStart)
}

async function playSdr(ctx, movie) {
  const log = await play(ctx, movie)
  const changes = () => [...log().matchAll(CHOSEN)].map(([, mode, imageSubtitles, rtx]) => ({ mode, imageSubtitles: imageSubtitles === "true", rtx }))
  await ctx.until(() => changes().length > 0, "a conversion for the SDR movie")
  await ctx.mpvCommand(["set_property", "sid", "no"])
  await ctx.mpvCommand(["seek", 25, "absolute-percent"])
  await ctx.sleep(1000)
  const chosen = changes()
  const rejected = REJECTED.test(log())
  const tried = chosen.some(({ mode }) => mode === "rtx") || rejected
  if (tried && !rejected) await ctx.until(() => FELL_BACK.test(log()) || BRIGHTENING.test(log()) || REJECTED.test(log()), "the RTX Video HDR check to finish", 120000)
  await ctx.sleep(1500)
  const fellBack = log().match(/^.*(?:RTX Video HDR is inactive, falling back to mpv|could not change SDR to HDR conversion.*mode="rtx").*$/m)?.[0] ?? null
  return { ...(await videoState(ctx)), chosen, tried, fellBack }
}

function checkSdr(ctx, state, when) {
  if (state.display !== "pq") throw new Error(`the display is not in HDR mode (mpv targets ${state.display})`)
  ctx.check(!state.chosen.some(({ mode, imageSubtitles }) => mode === "rtx" && imageSubtitles), `${when} RTX Video HDR never runs with image subtitles`)
  ctx.check(state.tried === (state.chosen.at(-1).rtx === "Candidate"), `${when} RTX Video HDR is tried exactly when it may work (${state.chosen.at(-1).rtx})`)
  if (state.tried && !state.fellBack) {
    ctx.check(state.converter === "d3d11vpp" && state.output === "pq" && state.expanded === false, `${when} a brightening RTX Video HDR is kept`)
  } else {
    ctx.check(state.converter === "format" && state.output === "srgb" && state.expanded === true, `${when} mpv expands the SDR movie (${state.source}, RTX tried: ${state.tried})`)
  }
}

async function checkSubtitles(ctx, converter) {
  const image = (await ctx.mpv("track-list")).find((track) => track.type === "sub" && track.codec === "hdmv_pgs_subtitle")
  if (!image) throw new Error("mpv lists no PGS subtitle for this movie")
  const seen = {}
  for (const [name, sid, expected] of [["on", image.id, "format"], ["off", "no", converter]]) {
    const expectedOutput = expected === "format" ? "srgb" : "pq"
    await ctx.mpvCommand(["set_property", "sid", sid])
    await ctx.until(async () => {
      const state = await videoState(ctx)
      return state.converter === expected && state.output === expectedOutput && state.expanded === (expected === "format")
    }, `image subtitles ${name} to switch output to ${expectedOutput}`, 15000)
    seen[name] = await videoState(ctx)
    ctx.check(seen[name].converter === expected && seen[name].output === expectedOutput && seen[name].expanded === (expected === "format"), `with image subtitles ${name} the filters are ${seen[name].filters.join(", ")}`)
  }
  return seen
}

async function stop(ctx) {
  await ctx.mpvCommand(["seek", 0, "absolute"])
  await ctx.sleep(500)
  await ctx.key("q", { code: "KeyQ", keyCode: 81 })
  await ctx.until(async () => !(await ctx.player())?.active, "playback to stop", 30000)
}

export default async function sdrToHdr(ctx) {
  await ctx.signIn({})
  await ctx.until(async () => (await ctx.api("/api/status")).body?.bootstrap?.state === "ready", "the library", 200000)
  const sdr = await pickMovie(ctx, ["SDR"], hasImageSubtitles)
  const hdr = await pickMovie(ctx, ["HDR10"])
  const results = {}

  try {
    results.sdr = await playSdr(ctx, sdr)
    checkSdr(ctx, results.sdr, "at first")
    results.subtitles = await checkSubtitles(ctx, results.sdr.converter)
    await stop(ctx)

    await play(ctx, hdr)
    await ctx.sleep(1500)
    results.hdr = await videoState(ctx)
    ctx.check(results.hdr.source === "pq" && results.hdr.output === "pq" && results.hdr.expanded === false && !results.hdr.converter, "an HDR movie is left as it is")
    await stop(ctx)

    results.sdrAgain = await playSdr(ctx, sdr)
    checkSdr(ctx, results.sdrAgain, "after an HDR movie")
    await stop(ctx)
  } finally {
    ctx.writeEvidence("sdr-to-hdr.json", results)
  }
}
