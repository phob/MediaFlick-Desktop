import { spawnSync } from "node:child_process"
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dirname, "../..")
const catalogPath = path.join(import.meta.dirname, "showcase-catalog.json")
const baseDir = path.join(root, "build", "website-capture", "showcase-media")
const cacheDir = path.join(baseDir, "cache", "commons")
const artworkDir = path.join(baseDir, "artwork")
const libraryDir = path.join(baseDir, "library")
const templatesDir = path.join(baseDir, "templates")
const USER_AGENT = "MediaFlickShowcaseBot/1.0 (https://flick.media)"
const ALLOWED_LICENSES = new Set(["Public domain", "CC0", "CC BY 2.5", "CC BY 3.0", "CC BY 4.0"])

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) {
    throw new Error(`${command} ${args.slice(0, 8).join(" ")} failed:\n${result.stderr}`)
  }
  return result.stdout
}

function escapeXml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

function sanitizeFileName(value) {
  return String(value)
    .replace(/[<>:"/\\|?*]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function cacheKey(title) {
  return title
    .replace(/^File:/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 120)
}

async function fetchJson(url) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } })
    if (response.ok) return response.json()
    if (response.status === 429 || response.status >= 500) {
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)))
      continue
    }
    throw new Error(`HTTP ${response.status} for ${url}`)
  }
  throw new Error(`repeated failures fetching ${url}`)
}

async function downloadFile(url, dest) {
  if (existsSync(dest) && (await stat(dest)).size > 256) return dest
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } })
    if (response.ok) {
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length < 256) throw new Error(`downloaded file too small (${buffer.length} bytes): ${url}`)
      await writeFile(dest, buffer)
      return dest
    }
    if (response.status === 429 || response.status >= 500) {
      const retryAfter = Number(response.headers.get("retry-after") ?? 0)
      await new Promise((resolve) => setTimeout(resolve, Math.max(retryAfter * 1000, 1800 * (attempt + 1))))
      continue
    }
    throw new Error(`HTTP ${response.status} downloading ${url}`)
  }
  throw new Error(`failed to download ${url}`)
}

function collectCommonsTitles(catalog) {
  const titles = new Set()
  for (const movie of catalog.movies) {
    for (const entry of Object.values(movie.artwork)) titles.add(entry.commonsFile)
  }
  for (const show of catalog.series) {
    for (const entry of Object.values(show.artwork)) titles.add(entry.commonsFile)
    for (const thumb of show.episodeThumbs ?? []) titles.add(thumb)
  }
  return [...titles]
}

async function resolveCommonsMetadata(titles) {
  const metaMap = new Map()
  for (let index = 0; index < titles.length; index += 20) {
    const batch = titles.slice(index, index + 20)
    const params = new URLSearchParams({
      action: "query",
      titles: batch.join("|"),
      prop: "imageinfo",
      iiprop: "url|size|mime|extmetadata",
      format: "json",
    })
    const data = await fetchJson(`https://commons.wikimedia.org/w/api.php?${params}`)
    const normalized = new Map()
    for (const entry of data.query?.normalized ?? []) normalized.set(entry.to, entry.from)
    for (const page of Object.values(data.query?.pages ?? {})) {
      if (page.missing !== undefined) throw new Error(`missing Wikimedia Commons file: ${page.title}`)
      const info = page.imageinfo?.[0]
      if (!info?.url) throw new Error(`no imageinfo URL for ${page.title}`)
      const ext = info.extmetadata ?? {}
      const licenseShort = ext.LicenseShortName?.value ?? ""
      if (!ALLOWED_LICENSES.has(licenseShort)) {
        throw new Error(`disallowed Commons license "${licenseShort}" on ${page.title}`)
      }
      const stripHtml = (value) => String(value ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
      const record = {
        title: page.title,
        url: info.url,
        descriptionUrl: info.descriptionurl,
        width: info.width,
        height: info.height,
        mime: info.mime,
        licenseShort,
        licenseUrl: ext.LicenseUrl?.value ?? "",
        artist: stripHtml(ext.Artist?.value),
        dateOriginal: stripHtml(ext.DateTimeOriginal?.value),
        usageTerms: stripHtml(ext.UsageTerms?.value),
      }
      metaMap.set(page.title, record)
      const original = normalized.get(page.title)
      if (original) metaMap.set(original, record)
    }
  }
  return metaMap
}

function imageDimensions(file) {
  const output = run("ffprobe", [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height", "-of", "csv=p=0", file,
  ]).trim()
  const [width, height] = output.split(",").map(Number)
  return { width, height }
}

function formatPoster(src, dest) {
  const { width, height } = imageDimensions(src)
  const ratio = width / Math.max(1, height)
  const filter = ratio <= 1.05
    ? "scale=1000:1500:force_original_aspect_ratio=increase:flags=lanczos,crop=1000:1500"
    : "split[bg][fg];[bg]scale=1000:1500:force_original_aspect_ratio=increase:flags=lanczos,crop=1000:1500,gblur=sigma=28,eq=brightness=-0.22:saturation=0.85[b];[fg]scale=960:-2:flags=lanczos[f];[b][f]overlay=(W-w)/2:(H-h)/2"
  run("ffmpeg", ["-loglevel", "error", "-y", "-i", src, "-vf", filter, "-frames:v", "1", "-q:v", "2", dest])
}

function formatBackdrop(src, dest, targetW = 1920, targetH = 1080) {
  const { width, height } = imageDimensions(src)
  const ratio = width / Math.max(1, height)
  const filter = ratio >= 1.15
    ? `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase:flags=lanczos,crop=${targetW}:${targetH}`
    : `split[bg][fg];[bg]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase:flags=lanczos,crop=${targetW}:${targetH},gblur=sigma=32,eq=brightness=-0.25:saturation=0.8[b];[fg]scale=-2:${Math.round(targetH * 0.94)}:flags=lanczos[f];[b][f]overlay=(W-w)/2:(H-h)/2`
  run("ffmpeg", ["-loglevel", "error", "-y", "-i", src, "-vf", filter, "-frames:v", "1", "-q:v", "2", dest])
}

function formatClearlogo(src, dest) {
  run("ffmpeg", [
    "-loglevel", "error", "-y", "-i", src,
    "-vf", "scale='min(800,iw)':-2:flags=lanczos,format=rgba",
    "-frames:v", "1", dest,
  ])
}

function buildStreamTemplates() {
  const spec4k = path.join(templatesDir, "sample-4k-hdr-51-20m.mkv")
  const spec1080 = path.join(templatesDir, "sample-1080p-aac-20m.mkv")
  if (!existsSync(spec4k)) {
    run("ffmpeg", [
      "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "color=c=#08100d:s=3840x2160:r=0.5:d=1200",
      "-f", "lavfi", "-i", "anullsrc=channel_layout=5.1:sample_rate=48000",
      "-t", "1200",
      "-c:v", "libx265", "-preset", "ultrafast", "-crf", "44", "-pix_fmt", "yuv420p10le",
      "-x265-params", "log-level=error:hdr-opt=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc",
      "-c:a", "eac3", "-b:a", "192k", "-ac", "6",
      "-metadata:s:a:0", "language=eng",
      spec4k,
    ])
  }
  if (!existsSync(spec1080)) {
    run("ffmpeg", [
      "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "color=c=#0b0f0d:s=1920x1080:r=0.5:d=1200",
      "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
      "-t", "1200",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "42", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "64k", "-ac", "2",
      "-metadata:s:a:0", "language=eng",
      spec1080,
    ])
  }
  return { "4k": spec4k, "1080p": spec1080 }
}

function movieNfo(movie) {
  const genres = (movie.genres ?? []).map((genre) => `  <genre>${escapeXml(genre)}</genre>`).join("\n")
  const studios = (movie.studios ?? []).map((studio) => `  <studio>${escapeXml(studio)}</studio>`).join("\n")
  const directors = (movie.directors ?? []).map((director) => `  <director>${escapeXml(director)}</director>`).join("\n")
  const actors = (movie.cast ?? []).map((person) => [
    "  <actor>",
    `    <name>${escapeXml(person.name)}</name>`,
    `    <role>${escapeXml(person.role)}</role>`,
    "    <type>Actor</type>",
    "  </actor>",
  ].join("\n")).join("\n")
  return [
    '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
    "<movie>",
    `  <title>${escapeXml(movie.title)}</title>`,
    `  <originaltitle>${escapeXml(movie.title)}</originaltitle>`,
    `  <year>${movie.year}</year>`,
    `  <premiered>${movie.year}-01-01</premiered>`,
    `  <runtime>${movie.runtimeMinutes}</runtime>`,
    `  <tagline>${escapeXml(movie.tagline ?? "")}</tagline>`,
    `  <plot>${escapeXml(movie.overview)}</plot>`,
    `  <dateadded>${escapeXml(movie.dateAdded)}</dateadded>`,
    `  <tmdbid>${movie.tmdbId}</tmdbid>`,
    `  <uniqueid type="tmdb" default="true">${movie.tmdbId}</uniqueid>`,
    `  <uniqueid type="imdb">${escapeXml(movie.imdbId)}</uniqueid>`,
    genres,
    studios,
    directors,
    actors,
    "  <lockdata>true</lockdata>",
    "</movie>",
    "",
  ].filter(Boolean).join("\n")
}

function showNfo(show) {
  const genres = (show.genres ?? []).map((genre) => `  <genre>${escapeXml(genre)}</genre>`).join("\n")
  const studios = (show.studios ?? []).map((studio) => `  <studio>${escapeXml(studio)}</studio>`).join("\n")
  const actors = (show.cast ?? []).map((person) => [
    "  <actor>",
    `    <name>${escapeXml(person.name)}</name>`,
    `    <role>${escapeXml(person.role)}</role>`,
    "    <type>Actor</type>",
    "  </actor>",
  ].join("\n")).join("\n")
  return [
    '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
    "<tvshow>",
    `  <title>${escapeXml(show.title)}</title>`,
    `  <year>${show.year}</year>`,
    `  <premiered>${show.year}-01-01</premiered>`,
    `  <plot>${escapeXml(show.overview)}</plot>`,
    `  <dateadded>${escapeXml(show.dateAdded)}</dateadded>`,
    `  <tvdbid>${show.tvdbId}</tvdbid>`,
    `  <tmdbid>${show.tmdbId}</tmdbid>`,
    `  <uniqueid type="tvdb" default="true">${show.tvdbId}</uniqueid>`,
    `  <uniqueid type="tmdb">${show.tmdbId}</uniqueid>`,
    `  <uniqueid type="imdb">${escapeXml(show.imdbId)}</uniqueid>`,
    genres,
    studios,
    actors,
    "  <lockdata>true</lockdata>",
    "</tvshow>",
    "",
  ].filter(Boolean).join("\n")
}

function episodeNfo(show, episode) {
  return [
    '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
    "<episodedetails>",
    `  <title>${escapeXml(episode.title)}</title>`,
    `  <season>${episode.season}</season>`,
    `  <episode>${episode.episode}</episode>`,
    `  <runtime>${episode.runtimeMinutes}</runtime>`,
    `  <aired>${show.year}-01-${String(Math.min(28, episode.episode)).padStart(2, "0")}</aired>`,
    `  <plot>${escapeXml(episode.overview)}</plot>`,
    "  <lockdata>true</lockdata>",
    "</episodedetails>",
    "",
  ].join("\n")
}

async function main() {
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"))
  await mkdir(cacheDir, { recursive: true })
  await mkdir(artworkDir, { recursive: true })
  await mkdir(templatesDir, { recursive: true })
  await mkdir(path.join(libraryDir, "Movies"), { recursive: true })
  await mkdir(path.join(libraryDir, "Shows"), { recursive: true })

  const commonsTitles = collectCommonsTitles(catalog)
  console.log(`Verifying ${commonsTitles.length} Wikimedia Commons files...`)
  const metadata = await resolveCommonsMetadata(commonsTitles)
  const localRaw = new Map()
  for (const title of commonsTitles) {
    const info = metadata.get(title)
    if (!info) throw new Error(`metadata missing for ${title}`)
    const dest = path.join(cacheDir, cacheKey(info.title))
    await downloadFile(info.url, dest)
    localRaw.set(title, { file: dest, info })
  }
  console.log(`Downloaded/verified ${localRaw.size} licensed/PD artwork source files.`)

  const templates = buildStreamTemplates()
  const rightsAudit = []

  for (const movie of catalog.movies) {
    const posterSrc = localRaw.get(movie.artwork.poster.commonsFile)
    const backdropSrc = localRaw.get(movie.artwork.backdrop.commonsFile)
    const artPoster = path.join(artworkDir, `sc-${movie.slug}-poster.jpg`)
    const artBackdrop = path.join(artworkDir, `sc-${movie.slug}-backdrop.jpg`)
    formatPoster(posterSrc.file, artPoster)
    formatBackdrop(backdropSrc.file, artBackdrop)

    const assetsAudit = [
      { role: "poster", ...movie.artwork.poster, verifiedCommons: posterSrc.info },
      { role: "backdrop", ...movie.artwork.backdrop, verifiedCommons: backdropSrc.info },
    ]
    if (movie.artwork.clearlogo) {
      const logoSrc = localRaw.get(movie.artwork.clearlogo.commonsFile)
      assetsAudit.push({ role: "clearlogo", ...movie.artwork.clearlogo, verifiedCommons: logoSrc.info })
    }
    rightsAudit.push({
      kind: "movie",
      slug: movie.slug,
      title: movie.title,
      year: movie.year,
      inLibrary: Boolean(movie.inLibrary),
      mediaEdition: "synthesized local placeholder MKV in gitignored build/ (never published)",
      soundtrack: "synthesized silence (never published)",
      artworkAssets: assetsAudit,
    })

    if (!movie.inLibrary) continue
    const folderName = `${sanitizeFileName(movie.title)} (${movie.year})`
    const folder = path.join(libraryDir, "Movies", folderName)
    await mkdir(folder, { recursive: true })
    await copyFile(artPoster, path.join(folder, "poster.jpg"))
    await copyFile(artBackdrop, path.join(folder, "fanart.jpg"))
    await copyFile(artBackdrop, path.join(folder, "backdrop.jpg"))
    if (movie.artwork.clearlogo) {
      const logoSrc = localRaw.get(movie.artwork.clearlogo.commonsFile)
      formatClearlogo(logoSrc.file, path.join(folder, "clearlogo.png"))
    }
    await writeFile(path.join(folder, "movie.nfo"), movieNfo(movie))
    const videoDest = path.join(folder, `${folderName}.mkv`)
    await copyFile(templates[movie.streamSpec ?? "1080p"], videoDest)
  }

  for (const show of catalog.series) {
    const posterSrc = localRaw.get(show.artwork.poster.commonsFile)
    const backdropSrc = localRaw.get(show.artwork.backdrop.commonsFile)
    const artPoster = path.join(artworkDir, `sc-${show.slug}-poster.jpg`)
    const artBackdrop = path.join(artworkDir, `sc-${show.slug}-backdrop.jpg`)
    formatPoster(posterSrc.file, artPoster)
    formatBackdrop(backdropSrc.file, artBackdrop)

    const assetsAudit = [
      { role: "poster", ...show.artwork.poster, verifiedCommons: posterSrc.info },
      { role: "backdrop", ...show.artwork.backdrop, verifiedCommons: backdropSrc.info },
    ]
    if (show.artwork.season1Poster) {
      const s1Src = localRaw.get(show.artwork.season1Poster.commonsFile)
      assetsAudit.push({ role: "season1Poster", ...show.artwork.season1Poster, verifiedCommons: s1Src.info })
    }
    const inLibrary = show.inLibrary !== false
    rightsAudit.push({
      kind: "series",
      slug: show.slug,
      title: show.title,
      year: show.year,
      inLibrary,
      mediaEdition: "synthesized local placeholder MKV episodes in gitignored build/ (never published)",
      soundtrack: "synthesized silence (never published)",
      artworkAssets: assetsAudit,
    })

    const folderName = `${sanitizeFileName(show.title)} (${show.year})`
    const showDir = path.join(libraryDir, "Shows", folderName)
    if (!inLibrary) continue
    const seasonDir = path.join(showDir, "Season 01")
    await mkdir(seasonDir, { recursive: true })
    await copyFile(artPoster, path.join(showDir, "poster.jpg"))
    await copyFile(artBackdrop, path.join(showDir, "fanart.jpg"))
    await copyFile(artBackdrop, path.join(showDir, "backdrop.jpg"))
    if (show.artwork.season1Poster) {
      const s1Src = localRaw.get(show.artwork.season1Poster.commonsFile)
      formatPoster(s1Src.file, path.join(showDir, "season01-poster.jpg"))
    } else {
      await copyFile(artPoster, path.join(showDir, "season01-poster.jpg"))
    }
    await writeFile(path.join(showDir, "tvshow.nfo"), showNfo(show))

    const thumbPool = show.episodeThumbs ?? [show.artwork.backdrop.commonsFile]
    for (const ep of show.episodes) {
      if (!ep.onDisk) continue
      const code = `S${String(ep.season).padStart(2, "0")}E${String(ep.episode).padStart(2, "0")}`
      const stem = `${sanitizeFileName(show.title)} - ${code} - ${sanitizeFileName(ep.title)}`
      const videoDest = path.join(seasonDir, `${stem}.mkv`)
      await copyFile(templates["1080p"], videoDest)
      await writeFile(path.join(seasonDir, `${stem}.nfo`), episodeNfo(show, ep))
      const thumbTitle = thumbPool[(ep.episode - 1) % thumbPool.length]
      const thumbSrc = localRaw.get(thumbTitle)
      formatBackdrop(thumbSrc.file, path.join(seasonDir, `${stem}-thumb.jpg`), 1280, 720)
    }
  }

  const manifestFile = path.join(baseDir, "rights-manifest.json")
  await writeFile(manifestFile, JSON.stringify({
    generatedAt: new Date().toISOString(),
    fixtureDisclaimer: catalog.fixtureDisclaimer,
    rightsSummary: catalog.rightsSummary,
    items: rightsAudit,
  }, null, 2))
  console.log(`Showcase media ready at ${path.relative(root, baseDir)} (${rightsAudit.length} items verified).`)
}

await main()
