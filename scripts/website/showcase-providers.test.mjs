import assert from "node:assert/strict"
import http from "node:http"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { startArrSeerrServer, startCompanionProxy } from "./showcase-providers.mjs"

const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
])

test("loopback Sonarr, Radarr, and Seerr endpoints serve deterministic showcase fixtures", async () => {
  const userId = "11111111222233334444555566667777"
  const anchorDate = new Date("2026-12-03T12:00:00Z")
  const arr = await startArrSeerrServer({ jellyfinUserId: userId, anchorDate })
  try {
    const sonarrQueue = await (await fetch(`${arr.baseUrl}/sonarr/api/v3/queue`)).json()
    const radarrQueue = await (await fetch(`${arr.baseUrl}/radarr/api/v3/queue`)).json()
    assert.equal(sonarrQueue.records.length, 6)
    assert.equal(radarrQueue.records.length, 1)
    assert.equal(sonarrQueue.records.length + radarrQueue.records.length, 7)

    const lesVampiresQueue = sonarrQueue.records.filter((record) => record.series.tvdbId === 910001)
    assert.equal(lesVampiresQueue.length, 4)
    assert.equal(lesVampiresQueue[0].episode.episodeNumber, 4)
    assert.equal(lesVampiresQueue[0].timeleft, "00:15:00")
    assert.equal(lesVampiresQueue[1].episode.episodeNumber, 8)
    assert.equal(lesVampiresQueue[1].timeleft, "00:02:00")

    const warningRecord = sonarrQueue.records.find((record) => record.status === "warning")
    assert.ok(warningRecord, "expected one stalled/warning queue item for Downloading · 7 indicator")

    const sonarrSeries = await (await fetch(`${arr.baseUrl}/sonarr/api/v3/series`)).json()
    const featured = sonarrSeries.find((series) => series.tvdbId === 910001)
    assert.deepEqual(featured.seasons.map((season) => season.seasonNumber), [1, 2, 3])
    assert.equal(featured.images[0].remoteUrl, "https://image.tmdb.org/t/p/w500/sc-les-vampires-poster.jpg")

    const episodes = await (await fetch(`${arr.baseUrl}/sonarr/api/v3/episode?seriesId=${featured.id}`)).json()
    assert.equal(episodes.filter((ep) => ep.seasonNumber === 1 && ep.hasFile).length, 7)
    assert.equal(episodes.filter((ep) => ep.seasonNumber === 2 && !ep.hasFile).length, 6)
    assert.equal(episodes.filter((ep) => ep.seasonNumber === 3 && !ep.hasFile).length, 4)

    const calendar = await (await fetch(`${arr.baseUrl}/sonarr/api/v3/calendar`)).json()
    assert.ok(calendar.some((entry) => entry.airDate < "2026-12-03" && entry.hasFile))
    assert.ok(calendar.some((entry) => entry.airDate < "2026-12-03" && !entry.hasFile))
    assert.ok(calendar.some((entry) => entry.airDate > "2026-12-03" && entry.episodeNumber === 1))

    const seerrUsers = await (await fetch(`${arr.baseUrl}/seerr/api/v1/user`)).json()
    assert.equal(seerrUsers.results[0].jellyfinUserId, userId)
    const requests = await (await fetch(`${arr.baseUrl}/seerr/api/v1/request`)).json()
    assert.equal(requests.results.length, 6)
    const detail = await (await fetch(`${arr.baseUrl}/seerr/api/v1/movie/900030`)).json()
    assert.equal(detail.title, "Wings")
    assert.equal(detail.posterPath, "/sc-wings-poster.jpg")
  } finally {
    await arr.close()
  }
})

test("Companion fixture proxy merges /MediaFlick/info, serves ratings, franchises, artwork, and forwards Jellyfin traffic", async () => {
  const artworkDir = await mkdtemp(path.join(os.tmpdir(), "mf-showcase-art-"))
  await writeFile(path.join(artworkDir, "sc-charge-poster.jpg"), TINY_JPEG)
  const upstream = http.createServer((request, response) => {
    if (request.url === "/MediaFlick/info") {
      response.writeHead(200, { "Content-Type": "application/json" })
      response.end(JSON.stringify({
        pluginVersion: "0.2.3.0",
        apiVersion: 1,
        capabilities: ["living-library-v1", "calendar-v1", "seerr-v1"],
        services: { sonarr: true, radarr: true, seerr: true, mdblist: false, tmdb: false },
        livingLibraryRestricted: false,
      }))
      return
    }
    response.writeHead(200, { "Content-Type": "application/json" })
    response.end(JSON.stringify({ forwardedPath: request.url }))
  })
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  const upstreamPort = upstream.address().port
  const proxy = await startCompanionProxy({ upstreamUrl: `http://127.0.0.1:${upstreamPort}`, artworkDir })

  try {
    const info = await (await fetch(`${proxy.baseUrl}/MediaFlick/info`)).json()
    assert.ok(info.capabilities.includes("living-library-v1"))
    assert.ok(info.capabilities.includes("ratings-v1"))
    assert.ok(info.capabilities.includes("collection-experience-v1"))
    assert.ok(info.capabilities.includes("franchise-memberships-v1"))
    assert.equal(info.services.sonarr, true)
    assert.equal(info.services.mdblist, true)
    assert.equal(info.services.tmdb, true)
    assert.equal(info.ratings.boundaryVersion, 1)
    assert.equal(info.ratings.sources.length, 12)

    const ratingsRes = await fetch(`${proxy.baseUrl}/MediaFlick/ratings/v1/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        boundaryVersion: 1,
        items: [{ itemId: "tmdb:movie:900002", kind: "Movie", mediaType: "movie", provider: "tmdb", providerId: "900002" }],
      }),
    })
    const ratingsBody = await ratingsRes.json()
    assert.equal(ratingsBody.boundaryVersion, 1)
    assert.equal(ratingsBody.items.length, 1)
    assert.equal(ratingsBody.items[0].ratings.length, 12)

    const franchisesRes = await fetch(`${proxy.baseUrl}/MediaFlick/collection-experience/v1/franchises`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tmdbIds: [900001, 900002, 999999] }),
    })
    const franchisesBody = await franchisesRes.json()
    assert.equal(franchisesBody.franchises.length, 9)
    assert.deepEqual(franchisesBody.memberships, [
      { tmdbId: 900001, collectionId: 950002 },
      { tmdbId: 900002, collectionId: 950003 },
      { tmdbId: 999999, collectionId: null },
    ])

    const artRes = await fetch(`${proxy.baseUrl}/MediaFlick/collection-experience/v1/artwork?size=w500&path=/sc-charge-poster.jpg`)
    assert.equal(artRes.status, 200)
    assert.equal(artRes.headers.get("content-type"), "image/jpeg")
    assert.deepEqual(Buffer.from(await artRes.arrayBuffer()), TINY_JPEG)

    const badArtRes = await fetch(`${proxy.baseUrl}/MediaFlick/collection-experience/v1/artwork?size=w500&path=/../secret.jpg`)
    assert.equal(badArtRes.status, 404)

    const publicInfo = await (await fetch(`${proxy.baseUrl}/System/Info/Public`)).json()
    assert.equal(publicInfo.ServerName, "Showcase Cinema")

    const passthrough = await (await fetch(`${proxy.baseUrl}/Users/Public`)).json()
    assert.equal(passthrough.forwardedPath, "/Users/Public")
  } finally {
    await proxy.close()
    await new Promise((resolve) => upstream.close(() => resolve()))
    await rm(artworkDir, { recursive: true, force: true })
  }
})
