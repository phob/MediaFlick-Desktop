import { score } from "./score.js?v=5"

const LOOKAHEAD = 0.12
const VOLUME = 0.72

function saturationCurve() {
  const curve = new Float32Array(256)
  const norm = Math.tanh(1.45)
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1
    curve[i] = Math.tanh(x * 1.45) / norm
  }
  return curve
}

export function createMixer(context) {
  const dry = context.createGain()
  const wet = context.createGain()
  const drive = context.createWaveShaper()
  const delayL = context.createDelay(1)
  const delayR = context.createDelay(1)
  const dampL = context.createBiquadFilter()
  const dampR = context.createBiquadFilter()
  const hp = context.createBiquadFilter()
  const fbL = context.createGain()
  const fbR = context.createGain()
  const panL = context.createStereoPanner()
  const panR = context.createStereoPanner()
  const wetOut = context.createGain()
  const limiter = context.createDynamicsCompressor()
  const volume = context.createGain()

  dry.gain.value = 1.3
  drive.curve = saturationCurve()
  drive.oversample = "2x"

  delayL.delayTime.value = 0.194
  delayR.delayTime.value = 0.291
  hp.type = "highpass"
  hp.frequency.value = 240
  dampL.type = "lowpass"
  dampL.frequency.value = 3200
  dampR.type = "lowpass"
  dampR.frequency.value = 2600
  fbL.gain.value = 0.42
  fbR.gain.value = 0.42
  panL.pan.value = -0.78
  panR.pan.value = 0.78
  wetOut.gain.value = 0.42

  limiter.threshold.value = -12
  limiter.knee.value = 6
  limiter.ratio.value = 8
  limiter.attack.value = 0.003
  limiter.release.value = 0.14
  volume.gain.value = VOLUME

  dry.connect(drive).connect(limiter)
  wet.connect(hp)
  hp.connect(delayL)
  hp.connect(delayR)
  delayL.connect(dampL).connect(panL).connect(wetOut)
  delayR.connect(dampR).connect(panR).connect(wetOut)
  dampL.connect(fbL).connect(delayR)
  dampR.connect(fbR).connect(delayL)
  wetOut.connect(limiter)
  limiter.connect(volume).connect(context.destination)

  const samples = context.createBuffer(1, context.sampleRate * 2, context.sampleRate)
  const data = samples.getChannelData(0)
  let state = 1
  for (let i = 0; i < data.length; i++) {
    state = (state * 16807) % 2147483647
    data[i] = (state / 2147483647) * 2 - 1
  }

  const pulses = new Map()
  const pulseWave = (duty) => {
    if (!pulses.has(duty)) {
      const real = new Float32Array(32)
      for (let n = 1; n < real.length; n++) real[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * duty)
      pulses.set(duty, context.createPeriodicWave(real, new Float32Array(32)))
    }
    return pulses.get(duty)
  }

  function finishChain(node, note, at, end) {
    const { gain, attack = 0.004, hold = 0, pan = 0, filter, send = 0.25 } = note
    const peak = Math.max(0.0002, gain)
    const envelope = context.createGain()
    envelope.gain.setValueAtTime(0.0001, at)
    envelope.gain.exponentialRampToValueAtTime(peak, at + attack)
    envelope.gain.setValueAtTime(peak, at + attack + hold)
    envelope.gain.exponentialRampToValueAtTime(0.0001, end)

    let tail = node
    if (filter) {
      const biquad = context.createBiquadFilter()
      biquad.type = filter.type ?? "lowpass"
      biquad.Q.value = filter.q ?? 0.9
      const from = Math.max(20, Math.min(20000, filter.from))
      const to = Math.max(20, Math.min(20000, filter.to ?? from))
      biquad.frequency.setValueAtTime(from, at)
      biquad.frequency.exponentialRampToValueAtTime(to, at + Math.max(0.01, note.length))
      tail = tail.connect(biquad)
    }

    const place = context.createStereoPanner()
    place.pan.value = Math.max(-1, Math.min(1, pan))
    tail.connect(envelope).connect(place)
    place.connect(dry)
    if (send > 0) {
      const sendGain = context.createGain()
      sendGain.gain.value = send
      place.connect(sendGain).connect(wet)
    }
  }

  let noiseCursor = 0

  function play(note, rawAt) {
    const at = Math.max(context.currentTime, rawAt)
    const end = at + Math.max(note.length, (note.attack ?? 0.004) + (note.hold ?? 0) + 0.02)
    const stopAt = end + 0.05

    if (note.wave === "noise") {
      const source = context.createBufferSource()
      source.buffer = samples
      source.loop = true
      finishChain(source, note, at, end)
      noiseCursor = (noiseCursor + 0.17) % 1.5
      source.start(at, noiseCursor)
      source.stop(stopAt)
      return
    }

    const detunes = note.detune ?? [0]
    const sum = context.createGain()
    sum.gain.value = 1 / Math.sqrt(detunes.length)
    finishChain(sum, note, at, end)

    const pitch = Math.max(20, note.pitch)
    const to = note.to ? Math.max(20, note.to) : null
    const glide = Math.max(0.005, note.glide ?? note.length)

    for (const cents of detunes) {
      const osc = context.createOscillator()
      if (typeof note.wave === "number") osc.setPeriodicWave(pulseWave(note.wave))
      else osc.type = note.wave
      osc.frequency.setValueAtTime(pitch, at)
      if (cents) osc.detune.setValueAtTime(cents, at)
      if (to) osc.frequency.exponentialRampToValueAtTime(to, at + glide)

      if (note.fm) {
        const mod = context.createOscillator()
        const modGain = context.createGain()
        mod.type = note.fm.wave ?? "sine"
        mod.frequency.setValueAtTime(Math.max(20, pitch * note.fm.ratio), at)
        const depth = Math.max(0.01, pitch * note.fm.depth)
        modGain.gain.setValueAtTime(depth, at)
        modGain.gain.exponentialRampToValueAtTime(0.01, at + Math.max(0.01, note.fm.decay ?? note.length))
        mod.connect(modGain).connect(osc.frequency)
        mod.start(at)
        mod.stop(stopAt)
      }

      osc.connect(sum)
      osc.start(at)
      osc.stop(stopAt)
    }
  }

  return { play, volume }
}

export function createSound(onStateChange) {
  let context = null
  let mixer = null
  let next = 0
  let muted = false
  let stopped = false

  const active = () => !muted && !stopped && context?.state === "running"
  const notify = () => onStateChange?.(active())

  const fade = (value, seconds) => {
    const { gain } = mixer.volume
    gain.cancelScheduledValues(context.currentTime)
    gain.setTargetAtTime(value, context.currentTime, seconds / 4)
  }

  return {
    enable() {
      if (!window.AudioContext || stopped) return false
      muted = false
      if (!context) {
        context = new AudioContext()
        mixer = createMixer(context)
        context.addEventListener("statechange", notify)
      }
      fade(VOLUME, 0.08)
      const resumed = context.resume?.()
      if (resumed?.then) resumed.then(notify, notify)
      notify()
      return active()
    },
    mute() {
      muted = true
      if (context) fade(0, 0.06)
      notify()
    },
    advance(time) {
      const audible = active()
      while (next < score.length && score[next].at < time + LOOKAHEAD) {
        const note = score[next++]
        if (audible && note.at >= time - LOOKAHEAD) mixer.play(note, context.currentTime + Math.max(0, note.at - time))
      }
    },
    stop(seconds) {
      stopped = true
      if (!context) return
      fade(0, seconds)
      setTimeout(() => context.close().catch(() => undefined), seconds * 1000 + 200)
    },
  }
}
