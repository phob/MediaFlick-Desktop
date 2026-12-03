import { mkdir, readFile, writeFile, stat, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import { spawnSync } from "node:child_process"
import path from "node:path"

const root = path.resolve(import.meta.dirname, "../..")
const rawDir = path.join(root, "build", "website-capture", "raw")
const workDir = path.join(root, "build", "website-capture", "work")
const outDir = path.join(root, "website", "public", "media")

const STILLS = [
  "signin", "home-full", "living-library", "movies", "movie-detail", "series-detail",
  "search", "appearance", "timeline", "calendar", "discover", "requests", "collections", "rated-detail",
]
const STILL_WIDTHS = [1600, 960]
const CROPS = {
  "living-library-mobile": ["living-library", 280, 60, 1006, 619],
  "appearance-mobile": ["appearance", 365, 218, 935, 502],
  "timeline-mobile": ["timeline", 300, 0, 1000, 480],
  "collections-mobile": ["collections", 90, 30, 980, 530],
  "rated-detail-mobile": ["rated-detail", 90, 40, 1030, 420],
  "requests-mobile": ["requests", 90, 30, 1180, 610],
  "living-arriving": ["living-library", 352, 344, 375, 52],
  "living-upgrade": ["living-library", 727, 344, 307, 52],
  "living-queue": ["living-library", 4, 860, 246, 40],
  "living-ghost": ["living-library", 258, 616, 316, 251],
}
const VIDEO_WIDTH = 1280
const INTRO_MP4_CAP = 5.5 * 1024 * 1024
const INTRO_WEBM_CAP = 4.5 * 1024 * 1024
const only = new Set(process.argv.slice(2))
const want = (name) => only.size === 0 || only.has(name)

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 6).join(" ")} … failed:\n${result.stderr}`)
  return result.stdout
}
const ffmpeg = (args) => run("ffmpeg", ["-loglevel", "error", "-y", ...args])

function dimensions(file) {
  const [width, height] = run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file]).trim().split(",").map(Number)
  return { width, height }
}

function duration(file) {
  return Number(run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).trim())
}

const outputs = []
async function note(file, kind) {
  const info = { file: path.relative(root, file).replaceAll("\\", "/"), kind, bytes: (await stat(file)).size, ...dimensions(file) }
  if (kind === "video") info.seconds = Math.round(duration(file) * 100) / 100
  outputs.push(info)
  return info
}

async function frameList(dir, frames, name) {
  const lines = ["ffconcat version 1.0"]
  frames.forEach((frame, index) => {
    lines.push(`file '${path.join(dir, frame.file).replaceAll("\\", "/")}'`, `duration ${frame.duration.toFixed(4)}`)
    if (index === frames.length - 1) lines.push(`file '${path.join(dir, frame.file).replaceAll("\\", "/")}'`)
  })
  const list = path.join(workDir, `${name}.ffconcat`)
  await writeFile(list, `${lines.join("\n")}\n`)
  return list
}

async function screencastList(name) {
  const dir = path.join(rawDir, name)
  const { stopped, from, frames: all } = JSON.parse(await readFile(path.join(dir, "frames.json"), "utf8"))
  const start = typeof from === "number" ? from : -Infinity
  const frames = all.filter((frame, index) => (all[index + 1]?.time ?? stopped) > start)
  const timed = frames.map((frame, index) => ({
    file: frame.file,
    duration: Math.max(1 / 60, (frames[index + 1]?.time ?? stopped) - Math.max(frame.time, start)),
  }))
  return frameList(dir, timed, name)
}

function encodeLoop(input, filter, name, width, { crf = 22, vp9Crf = 34, posterQuality = 82 } = {}) {
  const mp4 = path.join(outDir, `${name}.mp4`)
  const webm = path.join(outDir, `${name}.webm`)
  const poster = path.join(outDir, `${name}-poster.webp`)
  const scale = `${filter ? `${filter},` : ""}scale=${width}:-2:flags=lanczos:in_range=full:out_color_matrix=bt709:out_range=tv,fps=30,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv`
  ffmpeg([
    ...input, "-vf", scale, "-an",
    "-c:v", "libx264", "-preset", "slow", "-crf", String(crf),
    "-profile:v", "main", "-level:v", "4.1",
    "-pix_fmt", "yuv420p", "-color_range", "tv",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0",
    "-movflags", "+faststart", mp4,
  ])
  ffmpeg([
    "-i", mp4, "-an",
    "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", String(vp9Crf),
    "-pix_fmt", "yuv420p", "-color_range", "tv",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-g", "30", "-keyint_min", "30",
    "-row-mt", "1", "-deadline", "good", "-cpu-used", "2", webm,
  ])
  ffmpeg(["-i", mp4, "-frames:v", "1", "-c:v", "libwebp", "-quality", String(posterQuality), poster])
  return { mp4, webm, poster }
}

await rm(workDir, { recursive: true, force: true })
await mkdir(workDir, { recursive: true })
await mkdir(outDir, { recursive: true })

const encodedStills = new Set()
for (const name of STILLS) {
  if (!want(name)) continue
  const source = path.join(rawDir, `${name}.png`)
  if (!existsSync(source)) {
    if (existsSync(path.join(outDir, `${name}.webp`))) continue
    throw new Error(`missing still ${name}.png; run capture.mjs first`)
  }
  encodedStills.add(name)
  for (const width of STILL_WIDTHS) {
    const file = path.join(outDir, width === STILL_WIDTHS[0] ? `${name}.webp` : `${name}-${width}.webp`)
    ffmpeg(["-i", source, "-vf", `scale=${width}:-2:flags=lanczos`, "-c:v", "libwebp", "-quality", "82", "-compression_level", "6", file])
    await note(file, "still")
  }
}

let introChapters = null
if (want("intro") && existsSync(path.join(rawDir, "intro", "frames.json"))) {
  const list = await screencastList("intro")
  const presets = [
    { width: 1600, crf: 22, vp9Crf: 34 },
    { width: 1600, crf: 24, vp9Crf: 36 },
    { width: 1440, crf: 24, vp9Crf: 36 },
    { width: 1440, crf: 26, vp9Crf: 38 },
  ]
  let files = null
  for (const preset of presets) {
    files = encodeLoop(["-f", "concat", "-safe", "0", "-i", list], "", "intro", preset.width, preset)
    const mp4Bytes = (await stat(files.mp4)).size
    const webmBytes = (await stat(files.webm)).size
    if (mp4Bytes <= INTRO_MP4_CAP && webmBytes <= INTRO_WEBM_CAP) break
  }
  for (const [kind, file] of Object.entries(files)) await note(file, kind === "poster" ? "still" : "video")
  const chaptersPath = path.join(rawDir, "intro", "chapters.json")
  if (existsSync(chaptersPath)) {
    const parsed = JSON.parse(await readFile(chaptersPath, "utf8"))
    const actualDuration = Math.round(duration(files.mp4) * 100) / 100
    introChapters = parsed.map((chapter, index) => ({
      ...chapter,
      end: index === parsed.length - 1 ? actualDuration : chapter.end,
    }))
    console.log("intro chapters:")
    for (const chapter of introChapters) {
      console.log(`  ${chapter.num} ${chapter.label} (${chapter.id}): ${chapter.start.toFixed(2)}s - ${chapter.end.toFixed(2)}s`)
    }
  }
}

for (const name of ["home-hover", "search"]) {
  if (!want(name)) continue
  if (!existsSync(path.join(rawDir, name, "frames.json"))) {
    if (existsSync(path.join(outDir, `${name}.mp4`))) continue
    throw new Error(`missing screencast ${name}/frames.json; run capture.mjs first`)
  }
  const list = await screencastList(name)
  const files = encodeLoop(["-f", "concat", "-safe", "0", "-i", list], "", name, VIDEO_WIDTH, { crf: 22, vp9Crf: 34 })
  for (const [kind, file] of Object.entries(files)) await note(file, kind === "poster" ? "still" : "video")
}

const crops = { ...CROPS }
const spotsFile = path.join(rawDir, "living-spots.json")
const hasLivingSpots = existsSync(spotsFile)
if (hasLivingSpots) {
  const spots = JSON.parse(await readFile(spotsFile, "utf8"))
  for (const key of ["arriving", "upgrade", "ghost", "queue"]) {
    const box = spots[key]?.px
    if (box && box.w > 0 && box.h > 0) {
      crops[`living-${key}`] = ["living-library", box.x, box.y, box.w, box.h]
    }
  }
}

for (const [name, [source, x, y, width, height]] of Object.entries(crops)) {
  if (!want(name) && !want(source)) continue
  const file = path.join(outDir, `${name}.webp`)
  const shouldCut = encodedStills.has(source) || (name.startsWith("living-") && hasLivingSpots) || !existsSync(file)
  if (!shouldCut) continue
  ffmpeg(["-i", path.join(outDir, `${source}.webp`), "-vf", `crop=${width}:${height}:${x}:${y}`, "-c:v", "libwebp", "-quality", "90", "-compression_level", "6", file])
  await note(file, "still")
}

const report = path.join(root, "build", "website-capture", "encode-report.json")
await writeFile(report, JSON.stringify({ encodedAt: new Date().toISOString(), introChapters, outputs }, null, 2))
const total = outputs.reduce((sum, output) => sum + output.bytes, 0)
console.log(`${outputs.length} files, ${(total / 1024 / 1024).toFixed(1)} MiB → ${path.relative(root, outDir)}`)
console.log(`report: ${path.relative(root, report)}`)
