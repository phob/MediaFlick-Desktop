import assert from "node:assert/strict"
import test from "node:test"
import {
  IRIS_ENTER_MS,
  IRIS_EXIT_MS,
  finishIrisPhase,
  finishIrisTransition,
  initialIrisPhase,
  initialIrisTransition,
  invertIrisEase,
  irisAnimationDelayMs,
  irisEase,
  irisRemainingMs,
  irisVisualOpenness,
  nextIrisPhase,
  stepIrisTransition,
} from "../src/lib/playback-iris.ts"

const ALL_PHASES = ["idle", "entering", "active", "exiting"]

test("initialIrisPhase starts settled without running an enter animation", () => {
  assert.equal(initialIrisPhase(false), "idle")
  assert.equal(initialIrisPhase(true), "active")
})

test("standard enter and exit lifecycle transitions cleanly", () => {
  let phase = initialIrisPhase(false)
  assert.equal(phase, "idle")

  phase = nextIrisPhase(phase, true, false)
  assert.equal(phase, "entering")

  phase = nextIrisPhase(phase, true, false)
  assert.equal(phase, "entering")

  phase = finishIrisPhase(phase)
  assert.equal(phase, "active")

  phase = nextIrisPhase(phase, true, false)
  assert.equal(phase, "active")

  phase = finishIrisPhase(phase)
  assert.equal(phase, "active")

  phase = nextIrisPhase(phase, false, false)
  assert.equal(phase, "exiting")

  phase = nextIrisPhase(phase, false, false)
  assert.equal(phase, "exiting")

  phase = finishIrisPhase(phase)
  assert.equal(phase, "idle")

  phase = nextIrisPhase(phase, false, false)
  assert.equal(phase, "idle")

  phase = finishIrisPhase(phase)
  assert.equal(phase, "idle")
})

test("rapid play -> stop -> play and stop -> play reversals never wedge", () => {
  let phase = initialIrisPhase(false)
  phase = nextIrisPhase(phase, true, false)
  assert.equal(phase, "entering")

  phase = nextIrisPhase(phase, false, false)
  assert.equal(phase, "exiting")

  phase = nextIrisPhase(phase, true, false)
  assert.equal(phase, "entering")

  phase = finishIrisPhase(phase)
  assert.equal(phase, "active")

  phase = nextIrisPhase(phase, false, false)
  assert.equal(phase, "exiting")

  phase = nextIrisPhase(phase, true, false)
  assert.equal(phase, "entering")

  phase = nextIrisPhase(phase, false, false)
  assert.equal(phase, "exiting")

  phase = finishIrisPhase(phase)
  assert.equal(phase, "idle")
})

test("reducedMotion immediately collapses every phase to its settled target", () => {
  for (const current of ALL_PHASES) {
    assert.equal(nextIrisPhase(current, true, true), "active")
    assert.equal(nextIrisPhase(current, false, true), "idle")
  }
})

test("invariant: repeated nextIrisPhase calls are idempotent for every state tuple", () => {
  for (const current of ALL_PHASES) {
    for (const integrated of [false, true]) {
      for (const reduced of [false, true]) {
        const once = nextIrisPhase(current, integrated, reduced)
        const twice = nextIrisPhase(once, integrated, reduced)
        assert.equal(twice, once)
      }
    }
  }
})

test("invariant: cubic-bezier ease and its inverse are strictly monotonic round-trips", () => {
  let prev = -1
  for (let i = 0; i <= 25; i++) {
    const t = i / 25
    const y = irisEase(t)
    assert.ok(y > prev, `irisEase(${t})=${y} should exceed previous ${prev}`)
    prev = y
    assert.ok(Math.abs(invertIrisEase(y) - t) < 1e-4)
    assert.ok(Math.abs(irisEase(invertIrisEase(t)) - t) < 1e-4)
  }
})

test("fresh enter and exit transitions start with zero delay and full remaining duration", () => {
  const entering = stepIrisTransition(initialIrisTransition(false), true, false, 1000)
  assert.equal(entering.phase, "entering")
  assert.equal(irisAnimationDelayMs(entering), 0)
  assert.equal(irisRemainingMs(entering), IRIS_ENTER_MS)

  const exiting = stepIrisTransition(initialIrisTransition(true), false, false, 2000)
  assert.equal(exiting.phase, "exiting")
  assert.equal(irisAnimationDelayMs(exiting), 0)
  assert.equal(irisRemainingMs(exiting), IRIS_EXIT_MS)
})

test("invariant: reversing mid-transition preserves visual iris openness at any elapsed fraction", () => {
  for (let step = 1; step < 20; step++) {
    const fraction = step / 20
    const enterStart = stepIrisTransition(initialIrisTransition(false), true, false, 1000)
    const enterRevAt = 1000 + fraction * IRIS_ENTER_MS
    const opennessBeforeExit = irisVisualOpenness(enterStart, enterRevAt)
    const reversedToExit = stepIrisTransition(enterStart, false, false, enterRevAt)
    const opennessAfterExit = irisVisualOpenness(reversedToExit, enterRevAt)

    assert.equal(reversedToExit.phase, "exiting")
    assert.ok(irisAnimationDelayMs(reversedToExit) < 0)
    assert.ok(irisRemainingMs(reversedToExit) <= IRIS_EXIT_MS)
    if (fraction <= 0.5) assert.ok(irisRemainingMs(reversedToExit) < IRIS_EXIT_MS)
    assert.ok(
      Math.abs(opennessAfterExit - opennessBeforeExit) < 1e-3,
      `enter->exit at ${fraction}: ${opennessBeforeExit} vs ${opennessAfterExit}`,
    )

    const exitStart = stepIrisTransition(initialIrisTransition(true), false, false, 5000)
    const exitRevAt = 5000 + fraction * IRIS_EXIT_MS
    const opennessBeforeEnter = irisVisualOpenness(exitStart, exitRevAt)
    const reversedToEnter = stepIrisTransition(exitStart, true, false, exitRevAt)
    const opennessAfterEnter = irisVisualOpenness(reversedToEnter, exitRevAt)

    assert.equal(reversedToEnter.phase, "entering")
    assert.ok(irisAnimationDelayMs(reversedToEnter) < 0)
    assert.ok(irisRemainingMs(reversedToEnter) <= IRIS_ENTER_MS)
    if (fraction <= 0.5) assert.ok(irisRemainingMs(reversedToEnter) < IRIS_ENTER_MS)
    assert.ok(
      Math.abs(opennessAfterEnter - opennessBeforeEnter) < 1e-3,
      `exit->enter at ${fraction}: ${opennessBeforeEnter} vs ${opennessAfterEnter}`,
    )
  }
})

test("double reversal preserves continuity across enter -> exit -> enter and resets on settle", () => {
  const enter = stepIrisTransition(initialIrisTransition(false), true, false, 1000)
  const exit = stepIrisTransition(enter, false, false, 1220)
  const reEnter = stepIrisTransition(exit, true, false, 1460)
  assert.ok(Math.abs(irisVisualOpenness(reEnter, 1460) - irisVisualOpenness(exit, 1460)) < 1e-3)
  assert.ok(irisAnimationDelayMs(reEnter) < 0)

  const settled = finishIrisTransition(reEnter)
  assert.equal(settled.phase, "active")
  assert.equal(irisAnimationDelayMs(settled), 0)
  assert.equal(irisRemainingMs(settled), 0)
})
