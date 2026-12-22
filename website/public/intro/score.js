import { BEATS, downloadProgress, lerp, span } from "./timeline.js?v=5"

const NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const STEP = (BEATS.request - BEATS.burst) / 32
const BAR = STEP * 16
const PULSE = 0.34

export const score = []
const add = (at, note) => score.push({ at, ...note })

function hertz(name) {
  const [, letter, accidental, octave] = /^([A-G])([#b]?)(\d)$/.exec(name)
  const shift = accidental === "#" ? 1 : accidental === "b" ? -1 : 0
  return 440 * 2 ** ((NAMES[letter] + shift - 9) / 12 + Number(octave) - 4)
}

const tone = (at, name, length, gain, wave = "sawtooth", more = {}) => add(at, { wave, pitch: hertz(name), length, gain, ...more })
const sweep = (at, pitch, to, length, gain, wave = "sine", more = {}) => add(at, { wave, pitch, to, length, gain, ...more })
const noise = (at, length, gain, from, to = from, more = {}) => add(at, { wave: "noise", length, gain, filter: { type: "bandpass", from, to, q: 1.1 }, ...more })

function glassTap(at, name, pan = 0) {
  noise(at, 0.018, 0.22, 4800, 2600, { pan, send: 0.12 })
  tone(at, name, 0.055, 0.08, "sine", { pan, send: 0.32, fm: { ratio: 3, depth: 1.6, decay: 0.03 } })
}

function cyberClick(at) {
  noise(at, 0.022, 0.28, 5200, 1800, { send: 0.14 })
  sweep(at, 1400, 320, 0.04, 0.15, "triangle", { send: 0.22 })
  tone(at, "D6", 0.07, 0.06, "sine", { send: 0.35, fm: { ratio: 2.5, depth: 2.2, decay: 0.035 } })
}

function holoSwipe(at, bright = false) {
  noise(at, 0.36, 0.16, bright ? 600 : 320, bright ? 4600 : 2100, { attack: 0.1, send: 0.45 })
  sweep(at, bright ? 160 : 95, bright ? 620 : 260, 0.28, 0.13, "triangle", { attack: 0.05, send: 0.35 })
}

function cyberKick(at, gain = 0.66) {
  sweep(at, 145, 36, 0.24, gain, "sine", { glide: 0.075, send: 0.02 })
  noise(at, 0.016, gain * 0.22, 3400, 1400, { send: 0.02 })
}

function gatedSnare(at, gain = 0.34) {
  sweep(at, 220, 115, 0.11, gain * 0.68, "triangle", { send: 0.12 })
  noise(at, 0.24, gain, 2400, 1100, { hold: 0.055, send: 0.52 })
}

function hihat(at, open = false, pan = 0) {
  noise(at, open ? 0.12 : 0.032, open ? 0.11 : 0.075, 9200, 6800, { pan, send: open ? 0.28 : 0.08 })
}

function braam(at, name, length, gain = 0.24) {
  tone(at, name, length, gain, "sawtooth", {
    detune: [-18, -6, 6, 18],
    attack: 0.035,
    hold: length * 0.32,
    send: 0.45,
    filter: { type: "lowpass", from: 1100, to: 180, q: 2.4 },
  })
  tone(at, name, length * 0.9, gain * 0.65, "sine", { attack: 0.02, send: 0.05 })
}

function darkNoirPulse() {
  const roots = ["D1", "D1", "D1", "D1", "Bb1", "Bb1", "G1", "A1"]
  const pads = ["D3 A3", "D3 F3", "Bb2 F3", "A2 E3"]
  for (let i = 0; 0.7 + i * PULSE < BEATS.recap - 0.1; i++) {
    const at = 0.7 + i * PULSE
    const root = roots[Math.floor(i / 4) % roots.length]
    const accent = i % 4 === 0
    tone(at, root, PULSE * 0.85, accent ? 0.2 : 0.12, "sawtooth", {
      detune: [-8, 8],
      send: 0.08,
      filter: { type: "lowpass", from: accent ? 440 : 250, to: 95, q: 2.8 },
    })
    if (i % 2 === 1) hihat(at, false, i % 4 === 1 ? -0.35 : 0.35)
    if (i % 8 === 0) {
      for (const [voice, note] of pads[(i >> 3) % pads.length].split(" ").entries()) {
        tone(at, note, PULSE * 8.2, 0.045, "sawtooth", {
          detune: [-12, 12],
          attack: 0.45,
          hold: PULSE * 3.5,
          pan: voice === 0 ? -0.55 : 0.55,
          send: 0.55,
          filter: { type: "lowpass", from: 520, to: 900, q: 1.4 },
        })
      }
    }
  }
}

function before() {
  braam(0.04, "D2", 0.9, 0.22)
  noise(0.04, 0.6, 0.11, 2200, 480, { attack: 0.08, send: 0.45 })
  tone(0.12, "A5", 0.55, 0.06, "sine", { send: 0.6, fm: { ratio: 2, depth: 1.8, decay: 0.22 } })
  darkNoirPulse()

  cyberClick(BEATS.searchOpen)
  holoSwipe(BEATS.searchOpen + 0.04)

  const keys = ["D5", "F5", "A5", "G5", "A5", "C6"]
  for (let i = 0; i < 6; i++) {
    const at = lerp(BEATS.typeStart, BEATS.typeEnd, (i + 0.5) / 6)
    glassTap(at, keys[i], (i - 2.5) * 0.14)
  }

  for (const [offset, note] of [[0, "Eb2"], [0.16, "A1"]]) {
    tone(BEATS.noResults + 0.08 + offset, note, 0.28, 0.22, "sawtooth", {
      detune: [-22, 22],
      hold: 0.08,
      send: 0.28,
      fm: { ratio: 1.414, depth: 2.1, decay: 0.18 },
      filter: { type: "lowpass", from: 1300, to: 190, q: 3.2 },
    })
  }

  holoSwipe(BEATS.seerr)
  cyberClick(BEATS.seerrRequest)
  for (const [index, note] of ["A5", "D6"].entries()) {
    tone(BEATS.seerrRequest + 0.05 + index * 0.085, note, 0.22, 0.11, "sine", {
      pan: index ? 0.3 : -0.3,
      send: 0.55,
      fm: { ratio: 2, depth: 2.4, decay: 0.1 },
    })
  }

  holoSwipe(BEATS.radarr)
  for (let i = 0; i < 16; i++) {
    const p = i / 16
    const at = lerp(BEATS.radarrStart, BEATS.radarrEnd, p)
    sweep(at, 320 + p * 740, 380 + p * 820, 0.065, 0.075, "triangle", {
      pan: (i % 2 ? 1 : -1) * 0.45,
      send: 0.4,
      fm: { ratio: 3, depth: 1.4, decay: 0.04 },
    })
    noise(at, 0.025, 0.08, 1800 + p * 3200, 1200 + p * 2200, { send: 0.2 })
  }
  for (const [index, note] of ["D5", "A5"].entries()) {
    tone(BEATS.radarrEnd + index * 0.075, note, 0.3, 0.11, "sine", {
      send: 0.55,
      fm: { ratio: 2, depth: 1.8, decay: 0.14 },
    })
  }

  holoSwipe(BEATS.again)
  cyberClick(BEATS.searchAgain)
  for (const [index, note] of ["D5", "F5", "A5", "D6"].entries()) {
    tone(BEATS.found + index * 0.06, note, 0.26, 0.09, "sine", {
      pan: (index - 1.5) * 0.25,
      send: 0.52,
      fm: { ratio: 2, depth: 1.5, decay: 0.12 },
    })
  }

  for (const [index, note] of ["F2", "E2", "D2"].entries()) {
    const at = BEATS.recap + 0.16 + index * 0.2
    cyberKick(at, 0.45)
    braam(at, note, 0.55, 0.2)
  }

  sweep(BEATS.suckStart - 0.55, 65, 1760, 0.98, 0.22, "sawtooth", {
    detune: [-20, 20],
    attack: 0.82,
    send: 0.55,
    filter: { type: "bandpass", from: 260, to: 6800, q: 2.8 },
  })
  noise(BEATS.suckStart - 0.55, 0.98, 0.38, 320, 9200, { attack: 0.85, send: 0.45 })
}

const PROGRESSION = [
  { bass: "D2", pad: ["D3", "A3", "D4", "F4"], arp: ["D4", "F4", "A4", "D5", "F5", "A4"] },
  { bass: "Bb1", pad: ["Bb2", "F3", "Bb3", "D4"], arp: ["Bb3", "D4", "F4", "Bb4", "D5", "F4"] },
  { bass: "C2", pad: ["C3", "G3", "C4", "E4"], arp: ["C4", "E4", "G4", "C5", "E5", "G4"] },
  { bass: "G1", pad: ["G2", "D3", "A3", "B3"], arp: ["G4", "A4", "B4", "D5", "E5", "G5"] },
]

const LEAD = [
  [0, "A5", 3], [3, "F5", 3], [6, "A5", 2], [8, "D6", 6],
  [16, "C6", 3], [19, "Bb5", 3], [22, "F5", 2], [24, "A5", 6],
  [50, "A5", 2], [52, "B5", 2], [54, "D6", 2], [56, "E6", 5], [61, "D6", 3],
]

function cyberpunkDrive() {
  for (const [bar, chord] of PROGRESSION.entries()) {
    const start = BEATS.burst + bar * BAR
    const tension = bar === 2

    for (const [voice, note] of chord.pad.entries()) {
      tone(start, note, BAR * 1.06, tension ? 0.045 : 0.06, "sawtooth", {
        detune: [-14, 14],
        attack: 0.08,
        hold: BAR * 0.55,
        pan: (voice - 1.5) * 0.42,
        send: 0.55,
        filter: { type: "lowpass", from: tension ? 850 : 1200, to: tension ? 2600 : 2100, q: 1.2 },
      })
    }

    for (let step = 0; step < 16; step++) {
      const at = start + step * STEP
      const octaveUp = step % 4 === 2
      const bassHz = hertz(chord.bass) * (octaveUp ? 2 : 1)
      add(at, {
        wave: "sawtooth",
        pitch: bassHz,
        detune: [-10, 10],
        length: STEP * 1.45,
        gain: tension ? 0.16 : 0.24,
        send: 0.05,
        filter: { type: "lowpass", from: octaveUp ? 1900 : 1400, to: 170, q: 3.4 },
      })

      const arpNote = chord.arp[step % chord.arp.length]
      tone(at, arpNote, STEP * 1.2, tension ? 0.065 : 0.095, "triangle", {
        pan: (step % 4 - 1.5) * 0.42,
        send: 0.5,
        fm: { ratio: 2, depth: 1.6, decay: 0.08 },
      })

      if (step % 4 === 0) cyberKick(at, tension ? 0.42 : 0.66)
      if (step % 8 === 4 && !tension) gatedSnare(at, 0.34)
      if (step % 2 === 1) hihat(at, step % 8 === 7 && !tension, step % 4 === 1 ? -0.3 : 0.3)
    }
  }

  for (const [step, name, length] of LEAD) {
    tone(BEATS.burst + step * STEP, name, length * STEP * 1.15, 0.11, "sawtooth", {
      detune: [-10, 10],
      attack: 0.015,
      hold: length * STEP * 0.5,
      send: 0.58,
      filter: { type: "lowpass", from: 4200, to: 1600, q: 1.6 },
    })
  }
}

function after() {
  cyberpunkDrive()

  sweep(BEATS.burst, 130, 32, 1.15, 0.62, "sine", { glide: 0.55, send: 0.04 })
  braam(BEATS.burst, "D2", 1.25, 0.26)
  noise(BEATS.burst, 1.3, 0.36, 6400, 420, { send: 0.55 })
  for (const [index, note] of ["D5", "F5", "A5", "D6", "F6", "A6"].entries()) {
    tone(BEATS.burst + 0.04 + index * 0.04, note, 0.32, 0.075, "sine", {
      pan: (index - 2.5) * 0.3,
      send: 0.65,
      fm: { ratio: 3, depth: 2.2, decay: 0.14 },
    })
  }

  holoSwipe(BEATS.browseStart, true)
  sweep(BEATS.liftStart, 180, 960, 0.72, 0.14, "triangle", { attack: 0.28, send: 0.55, fm: { ratio: 2, depth: 1.4, decay: 0.4 } })

  cyberKick(BEATS.request, 0.55)
  cyberClick(BEATS.request)
  for (const [index, note] of ["D6", "A6"].entries()) {
    tone(BEATS.request + 0.02 + index * 0.065, note, 0.45, 0.13, "sine", {
      pan: index ? 0.35 : -0.35,
      send: 0.68,
      fm: { ratio: 2, depth: 3.1, decay: 0.18 },
    })
  }

  const ladder = ["D4", "E4", "F4", "A4", "C5", "D5", "E5", "F5", "A5", "C6", "D6", "F6"]
  for (let at = BEATS.downloadStart; at < BEATS.downloadEnd; at += STEP * 0.75) {
    const p = downloadProgress(at)
    const note = ladder[Math.min(ladder.length - 1, Math.floor(p * ladder.length))]
    tone(at, note, 0.11, 0.095, "sine", {
      pan: (p - 0.5) * 1.4,
      send: 0.55,
      fm: { ratio: 2.5, depth: 2.4, decay: 0.06 },
    })
  }
  sweep(BEATS.downloadStart, 220, 1760, BEATS.downloadEnd - BEATS.downloadStart, 0.11, "sawtooth", {
    detune: [-14, 14],
    attack: 0.4,
    send: 0.5,
    filter: { type: "bandpass", from: 400, to: 5800, q: 2.6 },
  })

  for (const [index, note] of ["D5", "F#5", "A5", "D6"].entries()) {
    tone(BEATS.downloadEnd + index * 0.055, note, 0.55, 0.13, "sine", {
      pan: (index - 1.5) * 0.35,
      send: 0.68,
      fm: { ratio: 2, depth: 2.6, decay: 0.22 },
    })
  }

  cyberKick(BEATS.play, 0.7)
  sweep(BEATS.play, 120, 34, 0.95, 0.58, "sine", { glide: 0.5, send: 0.04 })
  noise(BEATS.play, 0.9, 0.32, 520, 5200, { attack: 0.25, send: 0.55 })

  const home = BEATS.burst + 4 * BAR
  cyberKick(home, 0.72)
  noise(home, 1.35, 0.22, 7200, 900, { send: 0.55 })
  braam(home, "D2", 2.7, 0.24)
  for (const [voice, note] of ["D4", "A4", "E5", "F#5"].entries()) {
    tone(home, note, 2.9, 0.07, "sawtooth", {
      detune: [-14, 14],
      attack: 0.03,
      hold: 0.9,
      pan: (voice - 1.5) * 0.45,
      send: 0.65,
      filter: { type: "lowpass", from: 3200, to: 540, q: 1.2 },
    })
  }
  tone(home + 0.04, "D6", 1.2, 0.095, "sine", { send: 0.7, fm: { ratio: 2, depth: 1.8, decay: 0.45 } })

  noise(BEATS.landStart, 0.85, 0.13, 3800, 380, { attack: 0.22, send: 0.5 })
  for (const [index, note] of ["A5", "D6", "E6", "F#6"].entries()) {
    tone(BEATS.landEnd - 0.26 + index * 0.055, note, 0.65, 0.08, "sine", {
      pan: (index - 1.5) * 0.32,
      send: 0.7,
      fm: { ratio: 2, depth: 1.6, decay: 0.25 },
    })
  }
}

before()
after()
score.sort((a, b) => a.at - b.at)
