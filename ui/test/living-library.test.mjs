import assert from "node:assert/strict"
import test from "node:test"
import {
  arrivalAnnouncements,
  arrivalPath,
  arrivalSummary,
  arrivalTitle,
  chunked,
  detectCompletedArrivals,
  evaluateBingeGuard,
  formatEta,
  livingPollInterval,
  mergeEpisodesWithLiving,
  mergeSeasonsWithLiving,
} from "../src/lib/living-library.ts"

const summary = (fields) => ({
  id: fields.id,
  kind: fields.kind ?? "Episode",
  name: fields.name ?? fields.id,
  year: null,
  runtimeTicks: null,
  communityRating: null,
  officialRating: null,
  seriesId: "series",
  seriesName: "Series",
  indexNumber: fields.indexNumber ?? null,
  parentIndexNumber: fields.parentIndexNumber ?? null,
  primaryImageTag: null,
  thumbImageTag: null,
  logoImageTag: null,
  backdropImageTag: null,
  childCount: null,
  premiereDate: null,
  seasonId: fields.seasonId ?? null,
  played: fields.played ?? false,
  playCount: 0,
  positionTicks: 0,
  favorite: false,
  unplayedCount: null,
  primaryAspect: null,
})

const season = (number, id = `season-${number}`) => summary({ id, kind: "Season", indexNumber: number })
const episode = (seasonNumber, number, played = false) =>
  summary({ id: `e${seasonNumber}-${number}`, indexNumber: number, parentIndexNumber: seasonNumber, played })
const doubleEpisode = (seasonNumber, first, last) => ({ ...episode(seasonNumber, first), indexNumberEnd: last })

const arrival = (fields = {}) => ({
  id: fields.id ?? "sonarr:ep:1:s1:e1",
  kind: fields.kind ?? "episode",
  title: fields.title ?? "Title",
  seriesTitle: fields.seriesTitle ?? null,
  seasonNumber: fields.seasonNumber ?? null,
  episodeNumber: fields.episodeNumber ?? null,
  tmdbId: fields.tmdbId ?? null,
  tvdbId: fields.tvdbId ?? null,
  status: fields.status ?? "downloading",
  progress: fields.progress ?? 0.5,
  etaSeconds: fields.etaSeconds ?? null,
  quality: null,
  statusHint: fields.statusHint ?? null,
  posterPath: null,
  libraryItemId: fields.libraryItemId ?? null,
  seriesLibraryItemId: fields.seriesLibraryItemId ?? null,
})

const livingEpisode = (seasonNumber, number, state, extra = {}) => ({
  seasonNumber,
  episodeNumber: number,
  title: `Episode ${number}`,
  overview: null,
  airDate: null,
  airDateUtc: extra.airDateUtc ?? null,
  monitored: state !== "unmonitored",
  hasFile: state === "available",
  state,
  arrival: extra.arrival ?? null,
})

const livingSeason = (number, episodes) => ({
  seasonNumber: number,
  monitored: true,
  episodeCount: episodes.length,
  availableCount: episodes.filter((entry) => entry.state === "available").length,
  downloadingCount: episodes.filter((entry) => ["downloading", "importing", "stalled", "queued"].includes(entry.state)).length,
  missingCount: episodes.filter((entry) => entry.state === "missing").length,
  upcomingCount: episodes.filter((entry) => entry.state === "upcoming").length,
  nextAirDateUtc: null,
  episodes,
})

const seerrSeason = (number, status) => ({
  seasonNumber: number,
  name: `Season ${number}`,
  episodeCount: 8,
  airDate: null,
  status,
  status4k: "unknown",
})

const series = (seasons) => ({
  tracked: true,
  tmdbId: 1,
  tvdbId: 1,
  seriesStatus: "continuing",
  nextAiringUtc: null,
  seasons,
  refreshedAt: null,
})

test("owned and ghost seasons interleave in number order with specials last", () => {
  const entries = mergeSeasonsWithLiving(
    [season(0, "specials"), season(1), season(3)],
    [livingSeason(1, [livingEpisode(1, 1, "available")]), livingSeason(2, [livingEpisode(2, 1, "downloading")])],
    [seerrSeason(1, "available"), seerrSeason(2, "processing"), seerrSeason(3, "available"), seerrSeason(4, "unknown")],
  )

  assert.deepEqual(entries.map((entry) => [entry.kind, entry.seasonNumber]), [
    ["owned", 1],
    ["ghost", 2],
    ["owned", 3],
    ["ghost", 4],
    ["owned", 0],
  ])
  assert.equal(entries[0].living?.seasonNumber, 1)
  assert.equal(entries[1].living?.downloadingCount, 1)
  assert.equal(entries[3].seerr?.status, "unknown")
  assert.equal(entries[3].living, null)
  assert.equal(new Set(entries.map((entry) => entry.key)).size, entries.length)
})

test("without living or Seerr data the rail is exactly the owned seasons", () => {
  const owned = [season(1), season(2)]
  assert.deepEqual(
    mergeSeasonsWithLiving(owned, null, undefined).map((entry) => entry.kind === "owned" && entry.season.id),
    ["season-1", "season-2"],
  )
})

test("ghost episodes fill gaps in episode order and never duplicate owned episodes", () => {
  const upgrade = arrival({ seasonNumber: 1, episodeNumber: 2, status: "downloading" })
  const entries = mergeEpisodesWithLiving(
    [episode(1, 2), episode(1, 1), summary({ id: "extra", parentIndexNumber: 1 })],
    livingSeason(1, [
      livingEpisode(1, 1, "available"),
      livingEpisode(1, 2, "available", { arrival: upgrade }),
      livingEpisode(1, 3, "downloading", { arrival: arrival({ episodeNumber: 3 }) }),
      livingEpisode(1, 4, "missing"),
      livingEpisode(1, 5, "upcoming", { airDateUtc: "2026-12-01T02:00:00Z" }),
    ]),
  )

  assert.deepEqual(entries.map((entry) => entry.kind === "owned" ? entry.episode.id : `ghost ${entry.episode.episodeNumber}`), [
    "e1-1",
    "e1-2",
    "ghost 3",
    "ghost 4",
    "ghost 5",
    "extra",
  ])
  assert.equal(entries[0].upgrade, null)
  assert.equal(entries[1].upgrade, upgrade)
  assert.equal(new Set(entries.map((entry) => entry.key)).size, entries.length)
})

test("a ghost season shows only Sonarr's episodes", () => {
  const entries = mergeEpisodesWithLiving([], livingSeason(2, [livingEpisode(2, 2, "missing"), livingEpisode(2, 1, "upcoming")]))
  assert.deepEqual(entries.map((entry) => entry.kind === "ghost" && entry.episode.episodeNumber), [1, 2])
  assert.deepEqual(mergeEpisodesWithLiving([episode(1, 1)], null).map((entry) => entry.kind), ["owned"])
})

test("binge guard warns when two or fewer episodes remain before a downloading episode", () => {
  const alert = evaluateBingeGuard({
    seasonNumber: 1,
    episodes: [episode(1, 1, true), episode(1, 2), episode(1, 3)],
    nextUp: episode(1, 2),
    ownedSeasonNumbers: [1],
    living: series([livingSeason(1, [livingEpisode(1, 4, "downloading", { arrival: arrival({ progress: 0.4, etaSeconds: 300 }) })])]),
    seerrSeasons: null,
  })
  assert.deepEqual(alert, { kind: "downloading-next", remaining: 2, seasonNumber: 1, episodeNumber: 4, progress: 0.4, etaSeconds: 300 })
})

test("binge guard stays quiet with more than two episodes left or no gap", () => {
  const living = series([livingSeason(1, [livingEpisode(1, 5, "missing")])])
  assert.equal(evaluateBingeGuard({
    seasonNumber: 1,
    episodes: [episode(1, 1), episode(1, 2), episode(1, 3), episode(1, 4)],
    nextUp: episode(1, 1),
    ownedSeasonNumbers: [1],
    living,
    seerrSeasons: null,
  }), null)
  assert.equal(evaluateBingeGuard({
    seasonNumber: 1,
    episodes: [episode(1, 1, true), episode(1, 2)],
    nextUp: episode(1, 2),
    ownedSeasonNumbers: [1, 2],
    living: series([]),
    seerrSeasons: [seerrSeason(2, "available")],
  }), null)
  assert.equal(evaluateBingeGuard({
    seasonNumber: 1,
    episodes: [episode(1, 1, true), episode(1, 2)],
    nextUp: episode(1, 2),
    ownedSeasonNumbers: [1],
    living: null,
    seerrSeasons: null,
  }), null)
})

test("binge guard looks at the season the viewer is in", () => {
  assert.equal(evaluateBingeGuard({
    seasonNumber: 2,
    episodes: [episode(2, 1)],
    nextUp: episode(1, 8),
    ownedSeasonNumbers: [1, 2],
    living: series([livingSeason(2, [livingEpisode(2, 2, "missing")])]),
    seerrSeasons: null,
  }), null)
})

test("binge guard offers the next season's request when Seerr has not requested it", () => {
  const alert = evaluateBingeGuard({
    seasonNumber: 1,
    episodes: [episode(1, 1, true), episode(1, 2, true)],
    nextUp: null,
    ownedSeasonNumbers: [1],
    living: series([livingSeason(1, [livingEpisode(1, 1, "available"), livingEpisode(1, 2, "available")])]),
    seerrSeasons: [seerrSeason(1, "available"), seerrSeason(2, "unknown")],
  })
  assert.deepEqual(alert, { kind: "request-next-season", remaining: 0, seasonNumber: 2 })
})

test("binge guard reports upcoming and missing next episodes", () => {
  const base = {
    seasonNumber: 1,
    episodes: [episode(1, 1, true), episode(1, 2)],
    nextUp: episode(1, 2),
    ownedSeasonNumbers: [1],
    seerrSeasons: null,
  }
  assert.deepEqual(
    evaluateBingeGuard({ ...base, living: series([livingSeason(1, [livingEpisode(1, 3, "upcoming", { airDateUtc: "2026-12-01T02:00:00Z" })])]) }),
    { kind: "upcoming-next", remaining: 1, seasonNumber: 1, episodeNumber: 3, airDateUtc: "2026-12-01T02:00:00Z" },
  )
  assert.deepEqual(
    evaluateBingeGuard({ ...base, living: series([livingSeason(1, []), livingSeason(2, [livingEpisode(2, 1, "missing")])]) }),
    { kind: "missing-next", remaining: 1, seasonNumber: 2, episodeNumber: 1 },
  )
})

test("an arrival that resolves to a library item completes once", () => {
  const first = detectCompletedArrivals(new Map(), [arrival({ id: "a" })], new Map(), 0)
  assert.deepEqual(first.completed, [])
  const second = detectCompletedArrivals(first.watching, [arrival({ id: "a", libraryItemId: "item-a" })], new Map(), 1_000)
  assert.deepEqual(second.completed.map((entry) => [entry.arrival.id, entry.libraryItemId]), [["a", "item-a"]])
  const third = detectCompletedArrivals(second.watching, [arrival({ id: "a", libraryItemId: "item-a" })], new Map(), 2_000)
  assert.deepEqual(third.completed, [])
})

test("arrivals already in the library on first sight never complete", () => {
  const upgrade = arrival({ id: "upgrade", kind: "movie", libraryItemId: "owned" })
  const first = detectCompletedArrivals(new Map(), [upgrade], new Map(), 0)
  const second = detectCompletedArrivals(first.watching, [upgrade], new Map(), 1_000)
  assert.deepEqual([...first.completed, ...second.completed], [])
})

test("an arrival that leaves the queue completes when its landed id resolves", () => {
  const first = detectCompletedArrivals(new Map(), [arrival({ id: "gone" })], new Map(), 0)
  const waiting = detectCompletedArrivals(first.watching, [], new Map(), 1_000)
  assert.deepEqual(waiting.completed, [])
  assert.deepEqual([...waiting.watching.keys()], ["gone"])
  const landed = detectCompletedArrivals(
    waiting.watching,
    [],
    new Map([["gone", { id: "gone", libraryItemId: "item-gone", seriesLibraryItemId: "series-gone" }]]),
    2_000,
  )
  assert.deepEqual(landed.completed.map((entry) => [entry.libraryItemId, entry.seriesLibraryItemId]), [["item-gone", "series-gone"]])
  assert.equal(landed.watching.size, 0)
})

test("an arrival that never lands stops being watched after half an hour", () => {
  const first = detectCompletedArrivals(new Map(), [arrival({ id: "lost" })], new Map(), 0)
  assert.equal(detectCompletedArrivals(first.watching, [], new Map(), 29 * 60_000).watching.size, 1)
  assert.equal(detectCompletedArrivals(first.watching, [], new Map(), 31 * 60_000).watching.size, 0)
})

test("ETAs read in the largest useful units", () => {
  assert.equal(formatEta(null), null)
  assert.equal(formatEta(-5), null)
  assert.equal(formatEta(42), "<1m")
  assert.equal(formatEta(185), "3m")
  assert.equal(formatEta(3_600), "1h")
  assert.equal(formatEta(3_720), "1h 2m")
  assert.equal(formatEta(93_784), "1d 2h")
})

test("arrival summaries name the state, percentage and time left", () => {
  assert.equal(arrivalSummary(arrival({ status: "downloading", progress: 0.743, etaSeconds: 185 })), "Downloading 74% · 3m left")
  assert.equal(arrivalSummary(arrival({ status: "downloading", progress: 0.1 })), "Downloading 10%")
  assert.equal(arrivalSummary(arrival({ status: "importing", progress: 1 })), "Importing…")
  assert.equal(arrivalSummary(arrival({ status: "stalled", statusHint: "Download stalled" })), "Download stalled")
  assert.equal(arrivalSummary(arrival({ status: "queued" })), "Queued")
  assert.equal(arrivalSummary(arrival({ status: "warning", statusHint: "Import needs review" })), "Import needs review")
})

test("arrivals poll quickly only while something is moving", () => {
  assert.equal(livingPollInterval([arrival({ status: "downloading" })]), 12_000)
  assert.equal(livingPollInterval([arrival({ status: "importing" })]), 12_000)
  assert.equal(livingPollInterval([arrival({ status: "warning" })]), 45_000)
  assert.equal(livingPollInterval([]), 45_000)
})

test("a double episode file owns every number in its range", () => {
  const entries = mergeEpisodesWithLiving(
    [doubleEpisode(1, 1, 2), episode(1, 3)],
    livingSeason(1, [livingEpisode(1, 1, "available"), livingEpisode(1, 2, "available"), livingEpisode(1, 3, "available"), livingEpisode(1, 4, "missing")]),
  )
  assert.deepEqual(entries.map((entry) => entry.kind === "owned" ? entry.episode.id : `ghost ${entry.episode.episodeNumber}`), ["e1-1", "e1-3", "ghost 4"])
})

test("an upgrade of either half of a double episode marks the owned file", () => {
  const upgrade = arrival({ seasonNumber: 1, episodeNumber: 2, status: "downloading" })
  const entries = mergeEpisodesWithLiving(
    [doubleEpisode(1, 1, 2)],
    livingSeason(1, [livingEpisode(1, 1, "available"), livingEpisode(1, 2, "available", { arrival: upgrade })]),
  )
  assert.equal(entries.length, 1)
  assert.equal(entries[0].upgrade, upgrade)
})

test("a stalled download does not keep the fast poll", () => {
  assert.equal(livingPollInterval([arrival({ status: "stalled" })]), 45_000)
  assert.equal(livingPollInterval([arrival({ status: "queued" })]), 12_000)
})

test("landed ids are checked in batches of at most one hundred", () => {
  const ids = Array.from({ length: 250 }, (_, index) => `radarr:movie:${index + 1}`)
  const batches = chunked(ids, 100)
  assert.deepEqual(batches.map((batch) => batch.length), [100, 100, 50])
  assert.deepEqual(batches.flat(), ids)
  assert.deepEqual(chunked([], 100), [])
})

test("unowned arrivals link to Discover only when Seerr is available", () => {
  const movie = arrival({ kind: "movie", tmdbId: 603 })
  const show = arrival({ kind: "episode", tmdbId: 1396 })
  assert.equal(arrivalPath(movie, true), "/discover/movie/603")
  assert.equal(arrivalPath(movie, false), null)
  assert.equal(arrivalPath(show, false), null)
  assert.equal(arrivalPath({ ...show, seriesLibraryItemId: "series" }, false), "/item/series")
  assert.equal(arrivalPath({ ...movie, libraryItemId: "owned" }, false), "/item/owned")
})

test("episodes of one series landing together are announced once", () => {
  const landed = (id, seriesLibraryItemId, fields) => ({
    arrival: arrival({ id, seriesTitle: "Severance", ...fields }),
    libraryItemId: `item-${id}`,
    seriesLibraryItemId,
  })
  const announcements = arrivalAnnouncements([
    landed("a", "series-1", { seasonNumber: 1, episodeNumber: 1 }),
    landed("b", "series-1", { seasonNumber: 1, episodeNumber: 2 }),
    landed("c", "series-1", { seasonNumber: 1, episodeNumber: 3 }),
    landed("d", "series-2", { seriesTitle: "Andor", seasonNumber: 2, episodeNumber: 1 }),
    { arrival: arrival({ id: "m", kind: "movie", title: "The Matrix" }), libraryItemId: "movie", seriesLibraryItemId: null },
  ])
  assert.deepEqual(announcements, [
    { message: "3 episodes of Severance are ready to play", playId: null, openId: "series-1" },
    { message: "Andor S2E1 is ready to play", playId: "item-d", openId: "item-d" },
    { message: "The Matrix is ready to play", playId: "movie", openId: "movie" },
  ])
})

test("a next episode Sonarr already has is reported as arriving, not downloading", () => {
  const alert = evaluateBingeGuard({
    seasonNumber: 1,
    episodes: [episode(1, 1, true), episode(1, 2)],
    nextUp: episode(1, 2),
    ownedSeasonNumbers: [1],
    living: series([livingSeason(1, [livingEpisode(1, 3, "available")])]),
    seerrSeasons: null,
  })
  assert.deepEqual(alert, { kind: "arriving-next", remaining: 1, seasonNumber: 1, episodeNumber: 3 })
})

test("an episode arrival without series or numbers falls back to a generic title", () => {
  assert.equal(arrivalTitle(arrival({ title: "Spoiler title", seriesTitle: null })), "Episode")
  assert.equal(arrivalTitle(arrival({ title: "Spoiler title", seriesTitle: "Severance" })), "Severance")
  assert.equal(arrivalTitle(arrival({ kind: "movie", title: "The Matrix" })), "The Matrix")
})

test("the binge guard counts a double episode file for both numbers", () => {
  const owned = [...Array.from({ length: 8 }, (_, index) => episode(1, index + 1, index < 7)), doubleEpisode(1, 9, 10)]
  const alert = evaluateBingeGuard({
    seasonNumber: 1,
    episodes: owned,
    nextUp: episode(1, 8),
    ownedSeasonNumbers: [1],
    living: series([livingSeason(1, [livingEpisode(1, 9, "available"), livingEpisode(1, 10, "available")])]),
    seerrSeasons: [seerrSeason(1, "available"), seerrSeason(2, "unknown")],
  })
  assert.deepEqual(alert, { kind: "request-next-season", remaining: 2, seasonNumber: 2 })
})
