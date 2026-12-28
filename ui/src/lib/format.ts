import { ticksToMs, type MediaStream } from "./api"
import { DEFAULT_LOCALE } from "./i18n/locales.ts"
import { defaultTranslator, type Translator } from "./i18n/translate.ts"

export function formatRuntime(ticks: number | null | undefined, i18n: Translator = defaultTranslator) {
  const minutes = Math.round(ticksToMs(ticks) / 60_000)
  if (!minutes) return null
  const hours = Math.floor(minutes / 60)
  return hours
    ? i18n.t("format.runtimeHoursMinutes", { hours, minutes: minutes % 60 })
    : i18n.t("format.runtimeMinutes", { minutes })
}

export function formatRemaining(
  positionTicks: number,
  runtimeTicks: number | null,
  i18n: Translator = defaultTranslator,
) {
  if (!runtimeTicks || positionTicks <= 0) return null
  const minutes = Math.round(ticksToMs(runtimeTicks - positionTicks) / 60_000)
  if (minutes <= 0) return null
  const hours = Math.floor(minutes / 60)
  return hours
    ? i18n.t("format.remainingHoursMinutes", { hours, minutes: minutes % 60 })
    : i18n.t("format.remainingMinutes", { minutes })
}

export function formatCommunityRating(communityRating: number | null | undefined) {
  if (communityRating == null || communityRating <= 0) return null
  return communityRating.toFixed(1)
}

export function formatDate(value: string | null | undefined, locale: string = DEFAULT_LOCALE) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" })
}

export function formatShortDate(date: Date, locale: string = DEFAULT_LOCALE) {
  return date.toLocaleDateString(locale, { month: "short", day: "numeric" })
}

export function formatClockTime(date: Date, locale: string = DEFAULT_LOCALE) {
  return date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
}

export function formatYearOnly(value: string | null | undefined) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : String(date.getFullYear())
}

export function formatFileSize(bytes: number | null | undefined, i18n: Translator = defaultTranslator) {
  if (!bytes || bytes <= 0) return null
  const gib = bytes / 1024 ** 3
  if (gib >= 1) return i18n.t("format.fileSizeGib", { value: gib.toFixed(gib >= 10 ? 1 : 2) })
  return i18n.t("format.fileSizeMib", { value: Math.round(bytes / 1024 ** 2) })
}

export function formatBitrate(bitsPerSecond: number | null | undefined, i18n: Translator = defaultTranslator) {
  if (!bitsPerSecond || bitsPerSecond <= 0) return null
  const mbps = bitsPerSecond / 1_000_000
  return i18n.t("format.bitrateMbps", { value: mbps >= 10 ? Math.round(mbps) : mbps.toFixed(1) })
}

export function formatResolution(stream: Pick<MediaStream, "width" | "height">) {
  const { width, height } = stream
  if (!width && !height) return null
  if (width) {
    if (width >= 3400) return "4K"
    if (width >= 2400) return "1440p"
    if (width >= 1800) return "1080p"
    if (width >= 1200) return "720p"
    if (width >= 900) return "576p"
    if (width >= 600) return "480p"
  }
  return height ? `${height}p` : null
}

function formatChannels(channels: number | null | undefined, i18n: Translator = defaultTranslator) {
  switch (channels) {
    case null:
    case undefined:
    case 0:
      return null
    case 1:
      return i18n.t("format.channelsMono")
    case 2:
      return i18n.t("format.channelsStereo")
    case 6:
      return "5.1"
    case 8:
      return "7.1"
    default:
      return `${channels}.0`
  }
}

const languageNamesCache = new Map<string, Intl.DisplayNames | null>()

function languageDisplayNames(locale: string): Intl.DisplayNames | null {
  if (languageNamesCache.has(locale)) return languageNamesCache.get(locale) ?? null
  let names: Intl.DisplayNames | null = null
  try {
    names = new Intl.DisplayNames(locale, { type: "language" })
  } catch {
    names = null
  }
  languageNamesCache.set(locale, names)
  return names
}

export function formatLanguage(code: string | null | undefined, locale: string = DEFAULT_LOCALE) {
  if (!code) return null
  const trimmed = code.trim()
  if (!trimmed || trimmed.toLowerCase() === "und") return null
  try {
    const resolved = languageDisplayNames(locale)?.of(trimmed)
    if (resolved && resolved.toLowerCase() !== trimmed.toLowerCase()) return resolved
  } catch {
  }
  return trimmed.toUpperCase()
}

const KNOWN_CODECS = new Map<string, string>([
  ["h264", "H.264"],
  ["hevc", "HEVC"],
  ["h265", "HEVC"],
  ["av1", "AV1"],
  ["vp9", "VP9"],
  ["mpeg2video", "MPEG-2"],
  ["vc1", "VC-1"],
  ["eac3", "E-AC-3"],
  ["ac3", "AC-3"],
  ["truehd", "TrueHD"],
  ["dts", "DTS"],
  ["dtshd", "DTS-HD"],
  ["dts_hd_ma", "DTS-HD MA"],
  ["dts_hd_hra", "DTS-HD HRA"],
  ["aac", "AAC"],
  ["opus", "Opus"],
  ["flac", "FLAC"],
  ["alac", "ALAC"],
  ["pcm_s16le", "PCM"],
  ["pcm_s24le", "PCM"],
  ["mp3", "MP3"],
  ["subrip", "SRT"],
  ["ass", "ASS"],
  ["ssa", "SSA"],
  ["pgssub", "PGS"],
  ["dvdsub", "VobSub"],
])

export function formatCodec(codec: string | null | undefined) {
  if (!codec) return null
  const lower = codec.toLowerCase()
  return KNOWN_CODECS.get(lower) ?? codec.toUpperCase()
}

function formatAudioCodec(stream: Pick<MediaStream, "codec" | "profile">) {
  const codec = stream.codec?.trim()
  const profile = stream.profile?.trim() ?? ""
  if (codec?.toLowerCase() === "dts" && /dts[- ]?hd/i.test(profile)) {
    if (/\bma\b|master audio/i.test(profile)) return "DTS-HD MA"
    if (/\bhra\b|high resolution/i.test(profile)) return "DTS-HD HRA"
    return "DTS-HD"
  }
  return formatCodec(codec)
}

const knownVideoRanges = new Map<string, { label: string; description?: string }>([
  ["hdr", { label: "HDR" }],
  ["hdr10", { label: "HDR10" }],
  ["hdr10plus", { label: "HDR10+" }],
  ["hlg", { label: "HLG" }],
  ["dovi", { label: "DV", description: "Dolby Vision" }],
  ["dovihdr10", { label: "DV/HDR10", description: "Dolby Vision / HDR10" }],
  ["doviwithhdr10", { label: "DV&HDR10", description: "Dolby Vision / HDR10" }],
  ["doviwithhdr10plus", { label: "DV&HDR10+", description: "Dolby Vision / HDR10+" }],
  ["doviwithhlg", { label: "DV&HLG", description: "Dolby Vision / HLG" }],
  ["doviwithsdr", { label: "DV", description: "Dolby Vision" }],
  ["doviwithel", { label: "DV", description: "Dolby Vision" }],
  ["doviinvalid", { label: "DV", description: "Dolby Vision" }],
])

function videoRangeLabels(stream: Pick<MediaStream, "videoRange" | "videoRangeType">) {
  const specific = stream.videoRangeType?.trim()
  const general = stream.videoRange?.trim()
  const value = specific && specific.toUpperCase() !== "SDR" ? specific : general
  if (!value || value.toUpperCase() === "SDR" || value.toUpperCase() === "UNKNOWN") return null
  const known = knownVideoRanges.get(value.toLowerCase())
  return known ?? { label: value }
}

export function formatVideoRange(stream: Pick<MediaStream, "videoRange" | "videoRangeType">) {
  return videoRangeLabels(stream)?.label ?? null
}

function describeVideoRange(stream: Pick<MediaStream, "videoRange" | "videoRangeType">) {
  const labels = videoRangeLabels(stream)
  return labels?.description ?? labels?.label ?? null
}

const KNOWN_SPATIAL_FORMATS = new Map<string, string>([
  ["dolbyatmos", "Atmos"],
  ["dtsx", "DTS:X"],
])

function formatAudioSpatialFormat(
  stream: Pick<MediaStream, "audioSpatialFormat" | "profile" | "title" | "displayTitle" | "codec">,
) {
  const explicit = stream.audioSpatialFormat?.trim() ?? ""
  const evidence = [explicit, stream.profile, stream.title, stream.displayTitle, stream.codec]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
  const compact = evidence.replace(/[^a-z0-9+]+/g, "")

  if (compact.includes("atmos")) return "Atmos"
  if (compact.includes("dtsx")) return "DTS:X"
  if (!explicit || /^(none|unknown)$/i.test(explicit)) return null

  return KNOWN_SPATIAL_FORMATS.get(explicit.toLowerCase().replace(/[^a-z0-9]+/g, "")) ?? explicit
}

export interface CardMediaSummary {
  video: string[]
  audio: string[]
  description: string
}

function uniqueLabels(parts: Array<string | null>) {
  const present = parts.filter((part): part is string => Boolean(part))
  return present.filter(
    (part, index) =>
      present.findIndex((candidate) => candidate.toLowerCase() === part.toLowerCase()) === index,
  )
}

function streamKind(stream: MediaStream, kind: "video" | "audio") {
  return stream.type?.toLowerCase() === kind
}

function videoQuality(stream: MediaStream) {
  return (stream.width ?? 0) * 10_000 + (stream.height ?? 0) * 10 + (formatVideoRange(stream) ? 1 : 0)
}

function bestVideo(streams: MediaStream[]) {
  return streams.reduce<MediaStream | null>((best, stream) => {
    if (!streamKind(stream, "video")) return best
    return !best || videoQuality(stream) > videoQuality(best) ? stream : best
  }, null)
}

const AUDIO_CODEC_RANK = new Map<string, number>([
  ["truehd", 700],
  ["dts-hd ma", 675],
  ["dts-hd hra", 665],
  ["dts-hd", 650],
  ["flac", 600],
  ["dts", 500],
  ["e-ac-3", 450],
  ["ac-3", 400],
  ["opus", 350],
  ["aac", 300],
  ["mp3", 200],
])

function audioQuality(stream: MediaStream) {
  const codec = formatAudioCodec(stream)?.toLowerCase() ?? ""
  return (
    (formatAudioSpatialFormat(stream) ? 10_000 : 0) +
    (AUDIO_CODEC_RANK.get(codec) ?? 0) +
    (stream.channels ?? 0) * 10 +
    (stream.isDefault ? 1 : 0)
  )
}

function bestAudio(streams: MediaStream[]) {
  return streams.reduce<MediaStream | null>((best, stream) => {
    if (!streamKind(stream, "audio")) return best
    return !best || audioQuality(stream) > audioQuality(best) ? stream : best
  }, null)
}

const cardMediaSummaryCache = new WeakMap<MediaStream[], WeakMap<Translator, CardMediaSummary | null>>()

export function summarizeCardMedia(
  streams: MediaStream[] | null | undefined,
  i18n: Translator = defaultTranslator,
): CardMediaSummary | null {
  if (!streams?.length) return null
  let byTranslator = cardMediaSummaryCache.get(streams)
  if (byTranslator?.has(i18n)) return byTranslator.get(i18n) ?? null
  const video = bestVideo(streams)
  const audio = bestAudio(streams)

  const resolution = video ? formatResolution(video) : null
  const range = video ? formatVideoRange(video) : null
  const videoCodec = video ? formatCodec(video.codec) : null
  const spatial = audio ? formatAudioSpatialFormat(audio) : null
  const audioCodec = audio ? formatAudioCodec(audio) : null
  const channels = audio ? formatChannels(audio.channels, i18n) : null

  const visibleVideo = uniqueLabels([resolution, range ?? videoCodec])
  const visibleAudio = uniqueLabels([audioCodec, spatial ?? channels])
  const fullVideo = uniqueLabels([
    resolution,
    video ? describeVideoRange(video) : null,
    videoCodec,
    video?.bitDepth ? i18n.t("format.bitDepth", { bits: video.bitDepth }) : null,
  ])
  const fullAudio = uniqueLabels([audioCodec, spatial, channels])
  const description = [
    fullVideo.length ? i18n.t("format.videoSummary", { details: fullVideo.join(", ") }) : null,
    fullAudio.length ? i18n.t("format.audioSummary", { details: fullAudio.join(", ") }) : null,
  ]
    .filter(Boolean)
    .join("; ")

  const result = visibleVideo.length || visibleAudio.length
    ? { video: visibleVideo, audio: visibleAudio, description }
    : null
  if (!byTranslator) {
    byTranslator = new WeakMap()
    cardMediaSummaryCache.set(streams, byTranslator)
  }
  byTranslator.set(i18n, result)
  return result
}

export function describeStream(
  stream: MediaStream,
  kind: "video" | "audio" | "subtitle",
  i18n: Translator = defaultTranslator,
) {
  const suppliedName = stream.title?.trim() || stream.displayTitle?.trim() || null
  const parts = [
    kind === "video" ? formatResolution(stream) : formatLanguage(stream.language, i18n.locale),
    suppliedName,
    kind === "audio" ? formatAudioCodec(stream) : formatCodec(stream.codec),
    kind === "video" ? formatVideoRange(stream) : null,
    kind === "video" && stream.bitDepth ? i18n.t("format.bitDepth", { bits: stream.bitDepth }) : null,
    kind === "audio" ? formatAudioSpatialFormat(stream) : null,
    kind === "audio" ? formatChannels(stream.channels, i18n) : null,
    kind === "subtitle" && stream.isForced ? i18n.t("format.streamForced") : null,
    kind === "subtitle" && stream.isHearingImpaired ? i18n.t("format.streamSdh") : null,
    kind === "subtitle" && stream.isExternal ? i18n.t("format.streamExternal") : null,
  ].filter((part): part is string => Boolean(part))
  const unique = parts.filter(
    (part, index) => parts.findIndex((candidate) => candidate.toLowerCase() === part.toLowerCase()) === index,
  )
  return unique.length ? unique.join(" · ") : i18n.t("format.streamUnknown")
}

export function describeTrackChoice(
  stream: MediaStream,
  kind: "audio" | "subtitle",
  i18n: Translator = defaultTranslator,
) {
  const label = describeStream(stream, kind, i18n)
  return stream.isDefault ? i18n.t("format.streamDefault", { label }) : label
}
