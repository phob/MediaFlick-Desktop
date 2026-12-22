import { sleep } from "./cdp.mjs"

export const introState = (page) => page.evaluate(`(() => {
  const video = document.getElementById("intro-video")
  return {
    state: document.documentElement.dataset.intro ?? "",
    overlay: getComputedStyle(document.querySelector("[data-intro-overlay]")).display !== "none",
    time: Number(document.querySelector("[data-intro-overlay]")?.dataset.introTime ?? 0),
    videoPaused: video.paused,
    videoTime: video.currentTime,
    headline: getComputedStyle(document.querySelector("h1")).opacity,
    sound: document.querySelector("[data-intro-sound]").textContent.trim(),
    notes: window.__introNotes ?? 0,
  }
})()`)

export async function checkIntro({ page, siteUrl, viewports, problems, fail, navigate, capture, key }) {
  const result = {}
  const forgetIntro = () => page.evaluate(`localStorage.removeItem("mf-intro")`)
  const introUntil = async (done, limit) => {
    const started = Date.now()
    let state = await introState(page)
    while (!done(state) && Date.now() - started < limit) {
      await sleep(100)
      state = await introState(page)
    }
    return { ...state, waitedMs: Date.now() - started }
  }

  for (const [name, metrics] of Object.entries(viewports)) {
    const scope = `intro ${name}`
    problems.length = 0
    await page.send("Emulation.setDeviceMetricsOverride", metrics)
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: metrics.mobile })
    await forgetIntro()
    await navigate(siteUrl)
    const running = await introUntil((state) => state.time > 1, 20000)
    if (running.state !== "playing" || !running.videoPaused || running.videoTime > 0) fail(scope, `the intro does not play over a held hero video on a first visit: ${JSON.stringify(running)}`)
    await capture(`${name}-intro.png`, metrics)
    const ended = await introUntil((state) => !state.overlay, 60000)
    if (ended.state !== "done" || ended.overlay) fail(scope, `the intro never handed over to the page: ${JSON.stringify(ended)}`)
    const landed = await introUntil((state) => state.videoTime > 0 && state.headline === "1", 5000)
    if (landed.videoPaused || landed.videoTime <= 0 || landed.headline !== "1") fail(scope, `the hero did not start after the intro: ${JSON.stringify(landed)}`)
    await navigate(siteUrl)
    const returning = await introState(page)
    if (returning.state || returning.overlay) fail(scope, `the intro plays again on a second visit: ${JSON.stringify(returning)}`)
    result[name] = { running, ended, landed, returning }
    for (const problem of problems) fail(scope, problem)
  }

  problems.length = 0
  await page.send("Emulation.setDeviceMetricsOverride", viewports.desktop)
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: false })
  const press = async (selector) => {
    const at = await page.evaluate(`(() => { const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } })()`)
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 })
  }
  const countNotes = () => page.evaluate(`(() => {
    window.__introNotes = 0
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (...args) { if (this.context.state === "running") window.__introNotes += 1; return start.apply(this, args) }
  })()`)
  const skips = {
    button: () => press("[data-intro-skip]"),
    escape: () => key("Escape", 27),
    wheel: () => page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 400, deltaX: 0, deltaY: 120 }),
  }
  for (const [name, leave] of Object.entries(skips)) {
    await forgetIntro()
    await navigate(siteUrl)
    const before = await introUntil((state) => state.time > 0.2, 20000)
    await leave()
    const after = await introUntil((state) => !state.overlay && state.videoTime > 0, 5000)
    if (before.state !== "playing" || after.overlay || after.state !== "done" || after.videoPaused) fail("intro", `${name} does not skip the intro: ${JSON.stringify({ before, after })}`)
    result[`skip-${name}`] = { before, after }
  }

  await forgetIntro()
  await page.evaluate(`localStorage.removeItem("mf-intro-sound")`)
  await navigate(siteUrl)
  await countNotes()
  const started = await introUntil((state) => state.time > 1.5 && state.notes > 0, 20000)
  if (started.state !== "playing" || !started.notes || started.sound !== "Mute") fail("intro", `a first visit does not start automatically with sound: ${JSON.stringify(started)}`)
  await press("[data-intro-sound]")
  await page.evaluate(`window.__introNotes = 0`)
  const muted = await introUntil((state) => state.sound === "Sound", 5000)
  await sleep(700)
  const quiet = await introState(page)
  if (muted.state !== "playing" || muted.sound !== "Sound" || quiet.notes > 0) fail("intro", `the sound button does not mute while the intro keeps playing: ${JSON.stringify({ muted, quiet })}`)
  await press("[data-intro-sound]")
  const audible = await introUntil((state) => state.notes > 0, 5000)
  if (audible.state !== "playing" || !audible.notes || audible.sound !== "Mute") fail("intro", `the sound button does not turn sound back on while the intro keeps playing: ${JSON.stringify(audible)}`)
  await key("Escape", 27)
  await introUntil((state) => !state.overlay && state.videoTime > 0, 5000)
  await page.evaluate(`scrollTo({ top: 80, behavior: "instant" }); window.__introNotes = 0`)
  await press("[data-intro-replay]")
  const again = await introUntil((state) => state.time > 1.5 && state.notes > 0, 20000)
  const top = await page.evaluate("scrollY")
  if (again.state !== "playing" || !again.notes || again.sound !== "Mute" || !again.videoPaused || again.videoTime > 0 || top) fail("intro", `Replay intro does not start over with sound: ${JSON.stringify({ ...again, top })}`)
  const replayed = await introUntil((state) => !state.overlay && state.videoTime > 0, 60000)
  if (replayed.state !== "done" || replayed.overlay || replayed.videoPaused) fail("intro", `the replayed intro never handed over to the page: ${JSON.stringify(replayed)}`)
  result.sound = { started, muted, quiet, audible, again, replayed }
  for (const problem of problems) fail("intro", problem)
  await forgetIntro()
  return result
}
