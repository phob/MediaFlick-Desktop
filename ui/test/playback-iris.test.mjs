import assert from "node:assert/strict"
import test from "node:test"
import {
  IRIS_ENTER_MS,
  IRIS_EXIT_MS,
  IRIS_FALLBACK_BUFFER_MS,
  finishIrisPhase,
  initialIrisPhase,
  nextIrisPhase,
} from "../src/lib/playback-iris.ts"

const ALL_PHASES = ["idle", "entering", "active", "exiting"]

test("timing constants match the radial iris specification", () => {
  assert.equal(IRIS_ENTER_MS, 920)
  assert.equal(IRIS_EXIT_MS, 840)
  assert.equal(IRIS_FALLBACK_BUFFER_MS, 140)
})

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
