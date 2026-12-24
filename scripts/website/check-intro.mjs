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

const forgetIntro = (page) => page.evaluate(`localStorage.removeItem("mf-intro")`)

async function introUntil(page, done, limit) {
  const started = Date.now()
  let state = await introState(page)
  while (!done(state) && Date.now() - started < limit) {
    await sleep(100)
    state = await introState(page)
  }
  return { ...state, waitedMs: Date.now() - started }
}

async function press(page, selector) {
  const at = await page.evaluate(`(() => { const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } })()`)
  for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 })
}

export async function checkFirstVisit({ page, siteUrl, problems, fail, emulate, navigate, capture }, name, metrics) {
  const scope = `intro ${name}`
  await emulate(metrics)
  await navigate(siteUrl)
  const running = await introUntil(page, (state) => state.time > 1, 20000)
  if (running.state !== "playing" || !running.videoPaused || running.videoTime > 0) fail(scope, `the intro does not play over a held hero video on a first visit: ${JSON.stringify(running)}`)
  await capture(`${name}-intro.png`, metrics)
  const ended = await introUntil(page, (state) => !state.overlay, 60000)
  if (ended.state !== "done" || ended.overlay) fail(scope, `the intro never handed over to the page: ${JSON.stringify(ended)}`)
  const landed = await introUntil(page, (state) => state.videoTime > 0 && state.headline === "1", 5000)
  if (landed.videoPaused || landed.videoTime <= 0 || landed.headline !== "1") fail(scope, `the hero did not start after the intro: ${JSON.stringify(landed)}`)
  await navigate(siteUrl)
  const returning = await introState(page)
  if (returning.state || returning.overlay) fail(scope, `the intro plays again on a second visit: ${JSON.stringify(returning)}`)
  for (const problem of problems) fail(scope, problem)
  return { running, ended, landed, returning }
}

export async function checkSkip({ page, siteUrl, problems, fail, emulate, navigate, key }, metrics) {
  const result = {}
  await emulate(metrics)
  const skips = {
    button: () => press(page, "[data-intro-skip]"),
    escape: () => key("Escape", 27),
    wheel: () => page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 400, deltaX: 0, deltaY: 120 }),
  }
  for (const [name, leave] of Object.entries(skips)) {
    await navigate(siteUrl)
    const before = await introUntil(page, (state) => state.time > 0.2, 20000)
    await leave()
    const after = await introUntil(page, (state) => !state.overlay && state.videoTime > 0, 5000)
    if (before.state !== "playing" || after.overlay || after.state !== "done" || after.videoPaused) fail("intro skip", `${name} does not skip the intro: ${JSON.stringify({ before, after })}`)
    result[name] = { before, after }
    await forgetIntro(page)
  }
  for (const problem of problems) fail("intro skip", problem)
  return result
}

export async function checkSound({ page, siteUrl, problems, fail, emulate, navigate, key }, metrics) {
  await emulate(metrics)
  const countNotes = () => page.evaluate(`(() => {
    window.__introNotes = 0
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (...args) { if (this.context.state === "running") window.__introNotes += 1; return start.apply(this, args) }
  })()`)
  await navigate(siteUrl)
  await countNotes()
  const started = await introUntil(page, (state) => state.time > 1.5 && state.notes > 0, 20000)
  if (started.state !== "playing" || !started.notes || started.sound !== "Mute") fail("intro sound", `a first visit does not start automatically with sound: ${JSON.stringify(started)}`)
  await press(page, "[data-intro-sound]")
  await page.evaluate(`window.__introNotes = 0`)
  const muted = await introUntil(page, (state) => state.sound === "Sound", 5000)
  await sleep(700)
  const quiet = await introState(page)
  if (muted.state !== "playing" || muted.sound !== "Sound" || quiet.notes > 0) fail("intro sound", `the sound button does not mute while the intro keeps playing: ${JSON.stringify({ muted, quiet })}`)
  await press(page, "[data-intro-sound]")
  const audible = await introUntil(page, (state) => state.notes > 0, 5000)
  if (audible.state !== "playing" || !audible.notes || audible.sound !== "Mute") fail("intro sound", `the sound button does not turn sound back on while the intro keeps playing: ${JSON.stringify(audible)}`)
  await key("Escape", 27)
  await introUntil(page, (state) => !state.overlay && state.videoTime > 0, 5000)
  await page.evaluate(`scrollTo({ top: 80, behavior: "instant" }); window.__introNotes = 0`)
  await press(page, "[data-intro-replay]")
  const again = await introUntil(page, (state) => state.time > 1.5 && state.notes > 0, 20000)
  const top = await page.evaluate("scrollY")
  if (again.state !== "playing" || !again.notes || again.sound !== "Mute" || !again.videoPaused || again.videoTime > 0 || top) fail("intro sound", `Replay intro does not start over with sound: ${JSON.stringify({ ...again, top })}`)
  const replayed = await introUntil(page, (state) => !state.overlay && state.videoTime > 0, 60000)
  if (replayed.state !== "done" || replayed.overlay || replayed.videoPaused) fail("intro sound", `the replayed intro never handed over to the page: ${JSON.stringify(replayed)}`)
  for (const problem of problems) fail("intro sound", problem)
  return { started, muted, quiet, audible, again, replayed }
}
