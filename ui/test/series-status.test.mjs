import assert from "node:assert/strict"
import test from "node:test"
import { airingDate, resolveNextAiring, resolveSeriesLifecycle } from "../src/lib/series-status.ts"

process.env.TZ = "America/Los_Angeles"

const NOW = new Date("2026-12-28T12:00:00-08:00")

const lifecycle = (sources) =>
  resolveSeriesLifecycle({ seerr: null, seerrPending: false, sonarr: null, jellyfin: null, ...sources })

const episode = (seasonNumber, episodeNumber, airDateUtc, state = "upcoming") => ({
  seasonNumber,
  episodeNumber,
  title: null,
  overview: null,
  airDate: null,
  airDateUtc,
  monitored: state !== "unmonitored",
  hasFile: false,
  state,
  arrival: null,
})

const sonarr = (seasons, nextAiringUtc = null) => ({
  tracked: true,
  tmdbId: 1,
  tvdbId: 2,
  seriesStatus: "continuing",
  nextAiringUtc,
  refreshedAt: null,
  seasons: Object.entries(seasons).map(([seasonNumber, episodes]) => ({
    seasonNumber: Number(seasonNumber),
    monitored: true,
    episodeCount: episodes.length,
    availableCount: 0,
    downloadingCount: 0,
    missingCount: 0,
    upcomingCount: episodes.length,
    nextAirDateUtc: null,
    episodes,
  })),
})

const seerrEpisode = (airDate, seasonNumber = 3, episodeNumber = 4) => ({ name: "Title", airDate, seasonNumber, episodeNumber })

for (const [seerr, expected] of [
  ["Returning Series", "continuing"],
  ["In Production", "continuing"],
  ["Planned", "upcoming"],
  ["Pilot", "upcoming"],
  ["Ended", "ended"],
  ["Canceled", "cancelled"],
  ["Cancelled", "cancelled"],
  ["CANCELED", "cancelled"],
]) {
  test(`Seerr's "${seerr}" is ${expected} whatever Jellyfin says`, () => {
    assert.equal(lifecycle({ seerr, jellyfin: expected === "ended" ? "Continuing" : "Ended" }), expected)
  })
}

test("Sonarr decides, as on the cards, and Seerr only turns its Ended into Cancelled", () => {
  assert.equal(lifecycle({ sonarr: "ended", seerr: "Returning Series" }), "ended")
  assert.equal(lifecycle({ sonarr: "continuing", seerr: "Ended" }), "continuing")
  assert.equal(lifecycle({ sonarr: "continuing", seerr: "Canceled" }), "continuing")
  assert.equal(lifecycle({ sonarr: "ended", seerr: "Canceled" }), "cancelled")
  assert.equal(lifecycle({ sonarr: "ended", jellyfin: "Continuing" }), "ended")
  assert.equal(lifecycle({ sonarr: "continuing", jellyfin: "Ended" }), "continuing")
  assert.equal(lifecycle({ seerr: "Rumored", sonarr: "upcoming", jellyfin: "Ended" }), "upcoming")
})

test("a series deleted from TheTVDB is not shown as cancelled", () => {
  assert.equal(lifecycle({ sonarr: "deleted" }), null)
  assert.equal(lifecycle({ sonarr: "deleted", jellyfin: "Continuing" }), "continuing")
})

test("Jellyfin decides without the Companion", () => {
  assert.equal(lifecycle({ jellyfin: "Continuing" }), "continuing")
  assert.equal(lifecycle({ jellyfin: "Ended" }), "ended")
  assert.equal(lifecycle({ jellyfin: "Unreleased" }), "upcoming")
  assert.equal(lifecycle({}), null)
})

test("Ended waits for Seerr, which may say Cancelled, and nothing else waits", () => {
  assert.equal(lifecycle({ jellyfin: "Ended", seerrPending: true }), null)
  assert.equal(lifecycle({ sonarr: "ended", seerrPending: true }), null)
  assert.equal(lifecycle({ jellyfin: "Ended", seerrPending: false }), "ended")
  assert.equal(lifecycle({ jellyfin: "Continuing", seerrPending: true }), "continuing")
  assert.equal(lifecycle({ jellyfin: "Unreleased", seerrPending: true }), "upcoming")
  assert.equal(lifecycle({ seerr: "Ended", seerrPending: true }), "ended")
})

test("Sonarr's earliest future episode wins, monitored or not", () => {
  const living = sonarr({
    2: [episode(2, 9, "2027-03-01T02:00:00Z"), episode(2, 10, "2027-03-08T02:00:00Z")],
    1: [episode(1, 8, "2026-12-20T02:00:00Z", "available"), episode(1, 9, "2027-01-03T02:00:00Z", "unmonitored")],
  }, "2027-03-01T02:00:00Z")
  assert.deepEqual(resolveNextAiring(living, seerrEpisode("2026-12-29"), NOW), {
    seasonNumber: 1, episodeNumber: 9, airDate: "2027-01-03T02:00:00Z", hasTime: true,
  })
})

test("specials and episodes already on air are not the next episode", () => {
  const living = sonarr({
    0: [episode(0, 3, "2026-12-30T02:00:00Z")],
    1: [episode(1, 1, null), episode(1, 2, NOW.toISOString()), episode(1, 3, "2026-12-28T20:00:01Z")],
  })
  assert.equal(resolveNextAiring(living, null, NOW)?.episodeNumber, 3)
  assert.equal(resolveNextAiring(sonarr({ 0: [episode(0, 3, "2026-12-30T02:00:00Z")] }), null, NOW), null)
})

test("Seerr's date stands in when Sonarr knows no future episode", () => {
  const expected = { seasonNumber: 3, episodeNumber: 4, airDate: "2027-01-05", hasTime: false }
  assert.deepEqual(resolveNextAiring(null, seerrEpisode("2027-01-05"), NOW), expected)
  assert.deepEqual(
    resolveNextAiring(sonarr({ 1: [episode(1, 1, "2026-12-01T02:00:00Z")] }), seerrEpisode("2027-01-05"), NOW),
    expected,
  )
})

test("Seerr's date is a calendar day where the viewer is: today counts, yesterday does not", () => {
  const lateEvening = new Date("2026-12-28T23:30:00-08:00")
  assert.equal(resolveNextAiring(null, seerrEpisode("2026-12-28"), lateEvening)?.airDate, "2026-12-28")
  assert.equal(resolveNextAiring(null, seerrEpisode("2026-12-27"), lateEvening), null)
  assert.equal(resolveNextAiring(null, seerrEpisode("2027-13-01"), lateEvening), null)
  assert.equal(resolveNextAiring(null, seerrEpisode("2027-02-30"), lateEvening), null)
  assert.equal(resolveNextAiring(null, seerrEpisode(null), NOW), null)
  assert.equal(resolveNextAiring(null, null, NOW), null)
})

test("an episode Sonarr already knows has aired does not reappear via Seerr's cached air day", () => {
  const living = sonarr({
    3: [episode(3, 4, "2026-12-28T17:00:00Z", "missing")],
  })
  assert.equal(resolveNextAiring(living, seerrEpisode("2026-12-28", 3, 4), NOW), null)
  assert.equal(resolveNextAiring(living, seerrEpisode("2026-12-28", 3, 5), NOW)?.episodeNumber, 5)
})

test("Seerr's day stays the same day and Sonarr's time keeps its instant", () => {
  const day = airingDate({ airDate: "2027-01-05", hasTime: false })
  assert.deepEqual([day.getFullYear(), day.getMonth(), day.getDate()], [2027, 0, 5])
  assert.equal(airingDate({ airDate: "2027-01-03T02:00:00Z", hasTime: true }).getTime(), Date.UTC(2027, 0, 3, 2))
})
