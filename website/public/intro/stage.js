import {
  AdditiveBlending, CanvasTexture, InstancedBufferAttribute, InstancedBufferGeometry, BufferAttribute, BufferGeometry, Color,
  LinearFilter, LinearMipmapLinearFilter, Mesh, NoColorSpace, PerspectiveCamera, PlaneGeometry, Points, Scene, ShaderMaterial,
  Texture, Vector2, Vector3, WebGLRenderer,
} from "./vendor/three.min.js?v=5"
import { BEATS, clamp01, downloadProgress, easeIn, easeInOut, easeOut, lerp, pulse, span } from "./timeline.js?v=5"
import { backdropShader, glowShader, heroShader, streamShader, wallShader, windowShader } from "./shaders.js?v=5"
import { JELLYFIN_SIZE, createTabs, drawJellyfin, drawSearch } from "./windows.js?v=5"

const FOV = 40
const CAMERA_Z = 10
const VIEW_HEIGHT = 2 * CAMERA_Z * Math.tan((FOV * Math.PI) / 360)
const WALL = { radius: 13, center: 5, rows: 5, columns: 38, size: [1.9, 2.85], row: 3.08 }
const MOVE = 0.6
const WINDOW_WIDTH = 8.6

function random(seed) {
  let state = seed
  return () => {
    state = (state * 16807) % 2147483647
    return state / 2147483647
  }
}

async function loadImage(src) {
  const image = new Image()
  image.fetchPriority = "high"
  image.src = src
  await image.decode()
  return image
}

function toTexture(source, mipmaps = true) {
  const texture = source instanceof HTMLCanvasElement ? new CanvasTexture(source) : new Texture(source)
  texture.colorSpace = NoColorSpace
  texture.generateMipmaps = mipmaps
  texture.minFilter = mipmaps ? LinearMipmapLinearFilter : LinearFilter
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

function material(shader, uniforms, options = {}) {
  return new ShaderMaterial({ ...shader, uniforms, transparent: true, depthTest: false, depthWrite: false, ...options })
}

function wallGeometry() {
  const next = random(20261221)
  const plane = new PlaneGeometry(1, 1)
  const geometry = new InstancedBufferGeometry()
  geometry.index = plane.index
  geometry.setAttribute("position", plane.attributes.position)
  geometry.setAttribute("uv", plane.attributes.uv)
  const slots = []
  const cells = []
  const seeds = []
  for (let row = 0; row < WALL.rows; row++) {
    for (let column = 0; column < WALL.columns; column++) {
      const y = row - (WALL.rows - 1) / 2
      if (y === 0 && column === 0) continue
      const cell = (column * 9 + row * 13) % 28
      slots.push((column / WALL.columns) * Math.PI * 2, y)
      cells.push(cell % 7, 3 - Math.floor(cell / 7))
      seeds.push(next(), next(), next())
    }
  }
  geometry.setAttribute("aSlot", new InstancedBufferAttribute(new Float32Array(slots), 2))
  geometry.setAttribute("aCell", new InstancedBufferAttribute(new Float32Array(cells), 2))
  geometry.setAttribute("aSeed", new InstancedBufferAttribute(new Float32Array(seeds), 3))
  geometry.instanceCount = slots.length / 2
  return geometry
}

function streamGeometry() {
  const next = random(777)
  const starts = []
  const flows = []
  for (let path = 0; path < 120; path++) {
    const angle = next() * Math.PI * 2
    const distance = 5.5 + next() * 4.5
    const start = [Math.cos(angle) * distance, Math.sin(angle) * distance * 0.75, -5 + next() * 5]
    const speed = 0.55 + next() * 0.6
    const offset = next()
    const turn = next() * 2 - 1
    for (let step = 0; step < 40; step++) {
      starts.push(...start)
      flows.push(speed, offset, step / 40, turn)
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(starts), 3))
  geometry.setAttribute("aStart", new BufferAttribute(new Float32Array(starts), 3))
  geometry.setAttribute("aFlow", new BufferAttribute(new Float32Array(flows), 4))
  return geometry
}

export async function createStage(canvas, target) {
  const media = (name) => loadImage(`/intro/media/${name}.webp?v=1`)
  const [home, search, posters, poster, still, app] = await Promise.all([
    media("jellyfin-home"), media("jellyfin-search"), media("posters"), media("charge-poster"), media("charge-still"),
    loadImage("/media/intro-poster.webp?v=9"),
    document.fonts.load('500 22px "Inter Variable"'),
  ])

  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" })
  renderer.setClearColor(0x000000, 0)
    const scene = new Scene()
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 60)
  const accent = new Color().setStyle(getComputedStyle(document.documentElement).getPropertyValue("--primary").trim() || "#2bff88", NoColorSpace)
  const shared = { uAccent: { value: accent }, uTime: { value: 0 } }
  let layers = 0
  const add = (geometry, mat, Kind = Mesh) => {
    const object = new Kind(geometry, mat)
    object.renderOrder = layers++
    object.frustumCulled = false
    scene.add(object)
    return object
  }

  const backdrop = add(new PlaneGeometry(2, 2), material(backdropShader, {
    ...shared, uAlpha: { value: 1 }, uAfter: { value: 0 }, uFlash: { value: 0 }, uAspect: { value: 1 },
  }))

  const wall = add(wallGeometry(), material(wallShader, {
    ...shared, uAtlas: { value: toTexture(posters) }, uGrid: { value: new Vector2(7, 4) }, uSize: { value: new Vector2(...WALL.size) },
    uScroll: { value: 0 }, uBurst: { value: 0 }, uWave: { value: 0 }, uWaveAmp: { value: 0 }, uSpread: { value: 0 },
    uRadius: { value: WALL.radius }, uCenter: { value: WALL.center }, uRow: { value: WALL.row }, uDim: { value: 1 }, uOpacity: { value: 1 },
  }, { depthTest: true, depthWrite: true }))

  const stream = add(streamGeometry(), material(streamShader, {
    ...shared, uPower: { value: 0 }, uPixels: { value: 1 }, uTarget: { value: new Vector2(3, 4.5) },
  }, { blending: AdditiveBlending }), Points)

  const glow = add(new PlaneGeometry(1, 1), material(glowShader, {
    ...shared, uInner: { value: new Vector2(1, 1) }, uOuter: { value: new Vector2(1, 1) }, uPower: { value: 0 },
  }, { blending: AdditiveBlending }))

  const hero = add(new PlaneGeometry(1, 1), material(heroShader, {
    ...shared, uPoster: { value: toTexture(poster) }, uStill: { value: toTexture(still) }, uHome: { value: toTexture(app, false) },
    uSize: { value: new Vector2(1, 1) }, uTexel: { value: new Vector2(1.5 / 720, 1.5 / 1080) }, uGhost: { value: 0 }, uFill: { value: 0 },
    uToStill: { value: 0 }, uToHome: { value: 0 }, uFocus: { value: 0 }, uCorner: { value: 0 }, uCornerBottom: { value: 0 },
    uZoom: { value: 1 }, uOpacity: { value: 1 }, uGlint: { value: 0 },
  }))

  const windowMaterial = (map, next, size) => material(windowShader, {
    ...shared, uMap: { value: map }, uNext: { value: next }, uBlend: { value: 0 }, uOpacity: { value: 1 }, uDim: { value: 1 },
    uGray: { value: 0.45 }, uSuck: { value: 0 }, uSize: { value: new Vector2(...size) },
  })
  const windowSize = [WINDOW_WIDTH, (WINDOW_WIDTH * JELLYFIN_SIZE[1]) / JELLYFIN_SIZE[0]]
  const typedCanvas = document.createElement("canvas")
  typedCanvas.width = JELLYFIN_SIZE[0]
  typedCanvas.height = JELLYFIN_SIZE[1]
  drawSearch(typedCanvas, search, poster, 0, "none")
  const typedTexture = toTexture(typedCanvas)
  const jellyfin = add(new PlaneGeometry(...windowSize, 40, 24), windowMaterial(toTexture(drawJellyfin(home)), typedTexture, windowSize))
  const compact = innerWidth / innerHeight < 0.9
  const tabs = createTabs(poster, compact).map((tab) => {
    tab.update(0)
    const size = compact ? [4, 4 / tab.aspect] : [6.6, 6.6 / tab.aspect]
    const texture = toTexture(tab.canvas)
    return { ...tab, size, texture, mesh: add(new PlaneGeometry(...size, 32, 20), windowMaterial(texture, texture, size)) }
  })
  const windows = [jellyfin, ...tabs.map((tab) => tab.mesh)]

  const probe = new Vector3()
  let width = 1
  let height = 1
  let portrait = false
  let typedState = ""
  let scale = Math.min(devicePixelRatio || 1, 2)

  function resize() {
    width = innerWidth
    height = innerHeight
    portrait = width / height < 0.9
    renderer.setPixelRatio(scale)
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    stream.material.uniforms.uPixels.value = (height * scale) / (2 * Math.tan((FOV * Math.PI) / 360))
    backdrop.material.uniforms.uAspect.value = width / height
  }

  const toWorld = (rect) => {
    const unit = VIEW_HEIGHT / height
    return {
      w: rect.width * unit,
      h: rect.height * unit,
      x: (rect.left + rect.width / 2 - width / 2) * unit,
      y: (height / 2 - rect.top - rect.height / 2) * unit,
    }
  }

  const posterBox = () => {
    const viewWidth = VIEW_HEIGHT * camera.aspect
    const h = Math.min(VIEW_HEIGHT * (portrait ? 0.5 : 0.64), viewWidth * 0.66 * 1.5)
    return { w: h / 1.5, h, x: 0, y: VIEW_HEIGHT * (portrait ? -0.02 : 0.045) }
  }

  function poseAt(t, keys) {
    let pose = keys[0][1]
    for (const [at, next] of keys.slice(1)) {
      const p = easeInOut(span(t, at, at + MOVE))
      if (p > 0) pose = pose.map((value, index) => lerp(value, next[index], p))
    }
    return pose
  }

  function applyPose(mesh, [x, y, z, turn, tilt, size, dim, opacity]) {
    mesh.position.set(x, y, z)
    mesh.rotation.set(0, turn, tilt)
    mesh.scale.setScalar(size)
    mesh.material.uniforms.uDim.value = dim
    mesh.material.uniforms.uOpacity.value = opacity
    mesh.visible = opacity > 0
  }

  function renderBefore(t) {
    const viewWidth = VIEW_HEIGHT * camera.aspect
    const typed = Math.round(span(t, BEATS.typeStart, BEATS.typeEnd) * 6) / 6
    const result = t >= BEATS.found ? "found" : t >= BEATS.noResults && t < BEATS.again ? "empty" : "none"
    const state = `${typed}:${result}`
    if (state !== typedState) {
      typedState = state
      drawSearch(typedCanvas, search, poster, typed, result)
      typedTexture.needsUpdate = true
    }
    const states = [
      t >= BEATS.seerrRequest,
      Math.round(easeInOut(span(t, BEATS.radarrStart, BEATS.radarrEnd)) * 100) / 100,
    ]
    for (const [index, tab] of tabs.entries()) if (tab.update(states[index])) tab.texture.needsUpdate = true

    const enter = easeOut(span(t, 0, 0.7))
    const suck = easeIn(span(t, BEATS.suckStart, BEATS.burst))
    const fit = Math.min(1, (viewWidth * 0.94) / windowSize[0])
    const main = Math.max(fit, portrait ? 0.54 : 0)
    const focus = [0, portrait ? -0.35 : 0.42, 0, 0, 0, 0, 1, 1]
    const place = (base, size) => base.map((value, index) => (index === 5 ? size : value))
    const spread = portrait ? 0.8 : Math.min(2.5, viewWidth * 0.24)
    const behind = (side, size) => [side * spread * 0.85, portrait ? 0.9 : 0.7, -2.6, -side * 0.22, side * 0.03, size, 0.3, 1]
    const column = Math.min(4.2, viewWidth * 0.31)
    const recap = portrait
      ? [[0, 0.75, viewWidth * 0.86, 2.1], [-viewWidth * 0.22, -1.45, viewWidth * 0.42, 2.1], [viewWidth * 0.22, -1.45, viewWidth * 0.42, 2.1]]
      : [-1, 0, 1].map((side) => [side * column, 0.4, column * 0.94, 3])
    const recapPose = (index, [width, height]) => {
      const [x, y, w, h] = recap[index]
      return [x, y, 0, portrait ? 0 : -(index - 1) * 0.12, 0, Math.min(w / width, h / height), 1, 1]
    }
    const shake = pulse(t, BEATS.noResults, 0.25) * Math.sin(t * 90) * 0.04
    applyPose(jellyfin, poseAt(t, [
      [0, [0, 0.1, -1.6, 0.2, 0, main, 1, 0]],
      [BEATS.seerr, behind(-1, main)],
      [BEATS.again, portrait ? [1.6, -0.35, 0, 0, 0, 0.76, 1, 1] : place(focus, fit)],
      [BEATS.recap, recapPose(0, windowSize)],
    ]))
    if (t < BEATS.seerr) {
      jellyfin.position.set(shake, lerp(0.1, focus[1], enter), lerp(-1.6, 0, enter))
      jellyfin.rotation.set(0, lerp(0.2, 0, enter), 0)
      jellyfin.visible = true
      jellyfin.material.uniforms.uOpacity.value = enter
    }
    jellyfin.renderOrder = t >= BEATS.again ? 20 : 10
    jellyfin.material.uniforms.uBlend.value = span(t, BEATS.searchOpen, BEATS.searchOpen + 0.12)

    const starts = [BEATS.seerr, BEATS.radarr]
    for (const [index, tab] of tabs.entries()) {
      const size = Math.min((viewWidth * 0.9) / tab.size[0], (VIEW_HEIGHT * (portrait ? 0.62 : 0.71)) / tab.size[1])
      const side = index % 2 === 0 ? 1 : -1
      applyPose(tab.mesh, poseAt(t, [
        [0, [0, -VIEW_HEIGHT, 1.5, 0, -0.12, size, 1, 0]],
        [starts[index], place(focus, size)],
        [starts[index + 1] ?? BEATS.again, behind(side, size)],
        [BEATS.recap, recapPose(index + 1, tab.size)],
      ]))
      tab.mesh.renderOrder = 11 + index
      if (t > starts[index]) tab.mesh.material.uniforms.uOpacity.value = Math.max(tab.mesh.material.uniforms.uOpacity.value, span(t, starts[index], starts[index] + 0.12))
    }
    for (const item of windows) item.material.uniforms.uSuck.value = suck

    const zoom = easeInOut(span(t, BEATS.searchOpen - 0.05, BEATS.searchOpen + 0.75)) * (1 - easeInOut(span(t, BEATS.seerr - 0.3, BEATS.seerr + 0.4)))
    camera.position.set(lerp(0, portrait ? -0.48 : -0.75, zoom), lerp(0, portrait ? 0.35 : 1.35, zoom), lerp(CAMERA_Z, portrait ? 6.4 : 6, zoom))
    camera.rotation.set(0, 0, suck * 0.35)
  }

  function renderWall(t) {
    const u = wall.material.uniforms
    const arrive = span(t, BEATS.burst, BEATS.burst + 1.5)
    const scroll = 1 - easeOut(span(t, BEATS.burst, BEATS.browseEnd))
    const land = easeInOut(span(t, BEATS.play, BEATS.expandEnd))
    const lift = easeInOut(span(t, BEATS.liftStart, BEATS.liftEnd))
    const loading = span(t, BEATS.request, BEATS.downloadStart) * (1 - span(t, BEATS.downloadEnd, BEATS.downloadEnd + 0.35))
    u.uBurst.value = arrive
    u.uScroll.value = scroll * 3.4
    const title = 1 - easeInOut(span(t, BEATS.wordmarkOut - 0.35, BEATS.wordmarkOut + 0.25))
    u.uDim.value = lerp(1, 0.5, title) * lerp(1, 0.36, lift) * lerp(1, 0.5, loading) * (1 - land)
    u.uSpread.value = lift + title * 0.8 + pulse(t, BEATS.request, 0.8) * 0.5
    const wave = span(t, BEATS.request, BEATS.request + 1.1)
    const ready = span(t, BEATS.downloadEnd, BEATS.downloadEnd + 1.1)
    u.uWave.value = ready > 0 ? ready * 17 : wave * 17
    u.uWaveAmp.value = ready > 0 ? (1 - ready) * 0.9 : wave > 0 ? 1 - wave * 0.7 : 0
    if (wave >= 1 && ready === 0) u.uWaveAmp.value = 0
    return { scroll, lift }
  }

  function renderHero(t, scroll, lift) {
    const u = hero.material.uniforms
    const arrive = easeOut(span(t, BEATS.burst + 0.35, BEATS.burst + 1.3))
    const theta = scroll * 3.4
    const wrapped = ((theta + Math.PI) % (Math.PI * 2)) - Math.PI
    const box = posterBox()
    const expand = easeInOut(span(t, BEATS.play, BEATS.expandEnd))
    const land = easeInOut(span(t, BEATS.landStart, BEATS.landEnd))
    const click = pulse(t, BEATS.request, 0.3) * 0.045 + pulse(t, BEATS.play - 0.05, 0.22) * 0.03
    const pop = pulse(t, BEATS.downloadEnd, 0.45) * 0.05
    const full = { w: VIEW_HEIGHT * camera.aspect, h: VIEW_HEIGHT, x: 0, y: 0 }
    const rect = land > 0 ? toWorld(target.getBoundingClientRect()) : full
    let w = lerp(WALL.size[0], box.w, lift)
    let h = lerp(WALL.size[1], box.h, lift)
    let x = lerp(WALL.radius * Math.sin(wrapped), box.x, lift)
    let y = lerp(0, box.y, lift)
    w = lerp(lerp(w, full.w, expand), rect.w, land)
    h = lerp(lerp(h, full.h, expand), rect.h, land)
    x = lerp(x, rect.x, land)
    y = lerp(lerp(y, full.y, expand), rect.y, land)
    hero.visible = t > BEATS.burst + 0.35 && Math.abs(wrapped) < 1.9
    hero.position.set(x, y, lerp(WALL.center - WALL.radius * Math.cos(wrapped), 0, lift))
    hero.rotation.set(0, -wrapped * (1 - lift) + Math.sin(lift * Math.PI) * 0.7, 0)
    hero.scale.set(w * (1 + pop - click), h * (1 + pop - click), 1)
    const unit = VIEW_HEIGHT / height
    u.uSize.value.set(w, h)
    u.uCorner.value = lerp(lerp(0.07, 0, expand), 11 * unit, land)
    u.uCornerBottom.value = lerp(0.07, 0, expand)
    u.uOpacity.value = arrive
    u.uGhost.value = easeOut(span(t, BEATS.request, BEATS.request + 0.3)) * (1 - span(t, BEATS.downloadEnd, BEATS.downloadEnd + 0.2))
    u.uFill.value = downloadProgress(t)
    u.uGlint.value = span(t, BEATS.liftEnd - 0.15, BEATS.liftEnd + 0.45) % 1 || span(t, BEATS.downloadEnd, BEATS.downloadEnd + 0.6) % 1
    u.uFocus.value = expand
    u.uToStill.value = span(expand, 0.45, 0.95)
    u.uZoom.value = lerp(1, 1.07, expand * span(t, BEATS.play, BEATS.landStart + 0.5))
    u.uToHome.value = easeInOut(span(t, BEATS.landStart + 0.1, BEATS.landEnd - 0.3))

    const margin = 3.2
    glow.position.set(hero.position.x, hero.position.y, hero.position.z)
    glow.scale.set(w + margin, h + margin, 1)
    glow.material.uniforms.uInner.value.set(w, h)
    glow.material.uniforms.uOuter.value.set(w + margin, h + margin)
    glow.material.uniforms.uPower.value = lift * (0.34 + 0.5 * pulse(t, BEATS.request, 0.6) + 0.7 * pulse(t, BEATS.downloadEnd, 0.7)
      + 0.22 * u.uGhost.value) * (1 - expand)
    stream.material.uniforms.uPower.value = span(t, BEATS.downloadStart - 0.1, BEATS.downloadStart + 0.25) * (1 - span(t, BEATS.downloadEnd - 0.1, BEATS.downloadEnd + 0.1))
    stream.material.uniforms.uTarget.value.set(box.w * 0.92, lerp(box.h, -box.h, downloadProgress(t)) - box.y * 2)
  }

  function renderAfter(t) {
    const { scroll, lift } = renderWall(t)
    renderHero(t, scroll, lift)
    const dive = easeInOut(span(t, BEATS.browseStart - 0.5, BEATS.browseStart + 0.8)) * (1 - lift)
    const arrive = easeOut(span(t, BEATS.burst, BEATS.burst + 1))
    camera.position.set(dive * 0.9, dive * 0.55 * Math.sin((t - BEATS.browseStart) * 1.1), lerp(lerp(6.5, CAMERA_Z, arrive), 1.6, dive))
    camera.rotation.set(0, dive * 0.34, -dive * 0.055 + (1 - arrive) * 0.35)
  }

  function render(t) {
    const before = t < BEATS.burst
    shared.uTime.value = t
    for (const item of windows) item.visible = before
    wall.visible = !before && t < BEATS.expandEnd
    hero.visible = !before
    glow.visible = !before && t < BEATS.expandEnd
    stream.visible = t > BEATS.downloadStart - 0.1 && t < BEATS.downloadEnd + 0.1
    const u = backdrop.material.uniforms
    u.uAfter.value = easeOut(span(t, BEATS.burst - 0.05, BEATS.burst + 0.5))
    u.uFlash.value = before ? 0.75 * easeIn(span(t, BEATS.suckStart + 0.1, BEATS.burst)) : 1 - easeOut(span(t, BEATS.burst, BEATS.burst + 0.75))
    u.uAlpha.value = 1 - easeInOut(span(t, BEATS.landStart, BEATS.landEnd - 0.25))
    if (before) renderBefore(t)
    else renderAfter(t)
    renderer.render(scene, camera)
  }

  function project() {
    const box = posterBox()
    const unit = height / VIEW_HEIGHT
    return { x: width / 2 + box.x * unit, y: height / 2 - box.y * unit, w: box.w * unit, h: box.h * unit, portrait }
  }

  function windowPoint(index, u, v) {
    const size = index === 0 ? windowSize : tabs[index - 1].size
    camera.updateMatrixWorld()
    windows[index].updateMatrixWorld()
    probe.set((u - 0.5) * size[0], (v - 0.5) * size[1], 0).applyMatrix4(windows[index].matrixWorld).project(camera)
    return { x: Math.min(width - 20, (probe.x * 0.5 + 0.5) * width), y: (0.5 - probe.y * 0.5) * height }
  }

  const targets = () => ({
    search: windowPoint(0, 0.917, 0.895),
    field: windowPoint(0, 0.32, 0.83),
    found: windowPoint(0, 0.17, 0.42),
    seerr: windowPoint(1, ...tabs[0].target),
    radarr: windowPoint(2, ...tabs[1].target),
  })

  function lowerResolution() {
    if (scale <= 0.75) return false
    scale = Math.max(0.75, scale * 0.7)
    resize()
    return true
  }

  function dispose() {
    scene.traverse((object) => {
      object.geometry?.dispose()
      for (const uniform of Object.values(object.material?.uniforms ?? {})) if (uniform.value?.isTexture) uniform.value.dispose()
      object.material?.dispose()
    })
    renderer.dispose()
    renderer.forceContextLoss()
  }

  resize()
  render(BEATS.burst + 1)
  render(0)
  return { render, resize, project, targets, lowerResolution, dispose }
}
