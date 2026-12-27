import assert from "node:assert/strict"
import test from "node:test"
import {
  RELEASE_DECADES,
  discoveryResultSetKey,
  discoveryResultsForSet,
  readDiscoveryFilters,
  writeDiscoveryFilters,
} from "../src/lib/discovery.ts"

test("decade and genre survive URL serialization together", () => {
  const original = new URLSearchParams("row=movies&library=outside")
  const written = writeDiscoveryFilters(original, "movies", {
    genre: 18,
    decade: 1990,
    sort: "rating",
    minRating: 7,
  })

  assert.equal(written.get("genre"), "18")
  assert.equal(written.get("decade"), "1990")
  assert.equal(written.get("library"), "outside")
  assert.deepEqual(readDiscoveryFilters(written, "movies", true, true, false), {
    genre: 18,
    decade: 1990,
    sort: "rating",
    minRating: 7,
  })
})

test("a theme survives URL serialization and reads only where themes are supported", () => {
  const written = writeDiscoveryFilters(new URLSearchParams("row=movies"), "movies", {
    genre: 878,
    keyword: { id: 14785, name: "underwater" },
  })

  assert.deepEqual(readDiscoveryFilters(written, "movies", true, true, true, true), {
    genre: 878,
    keyword: { id: 14785, name: "underwater" },
    sort: "popular",
  })
  assert.deepEqual(readDiscoveryFilters(written, "movies", true, true, true, false), {
    genre: 878,
    sort: "popular",
  })
  assert.notEqual(
    discoveryResultSetKey("movies", { keyword: { id: 14785, name: "underwater" } }),
    discoveryResultSetKey("movies", {}),
  )
})

test("unsupported decades do not become discovery API filters", () => {
  assert.deepEqual(
    readDiscoveryFilters(new URLSearchParams("genre=18&decade=1995"), "movies", true, true, false),
    { genre: 18, sort: "popular" },
  )
  assert.deepEqual(
    readDiscoveryFilters(new URLSearchParams("decade=1890"), "tv", true, true, false),
    { sort: "popular" },
  )
  assert.deepEqual(
    readDiscoveryFilters(new URLSearchParams("decade=1990"), "movies", true, false, false),
    { sort: "popular" },
  )
})

test("films and series offer the same decades from the current decade back to 1900", () => {
  const currentDecade = Math.floor(new Date().getUTCFullYear() / 10) * 10

  assert.equal(RELEASE_DECADES.movie[0].value, currentDecade)
  assert.equal(RELEASE_DECADES.movie.at(-1).value, 1900)
  assert.deepEqual(RELEASE_DECADES.tv, RELEASE_DECADES.movie)
})

test("every discovery criterion replaces the complete infinite result-set identity", () => {
  const original = discoveryResultSetKey("movies", { sort: "popular" }, "all")
  const alternatives = [
    discoveryResultSetKey("movies", { genre: 18, sort: "popular" }, "all"),
    discoveryResultSetKey("movies", { decade: 1980, sort: "popular" }, "all"),
    discoveryResultSetKey("movies", { sort: "rating" }, "all"),
    discoveryResultSetKey("movies", { minRating: 7, sort: "popular" }, "all"),
    discoveryResultSetKey("movies", { sort: "popular" }, "outside"),
    discoveryResultSetKey("movies", { sort: "popular" }, "library"),
  ]

  assert.equal(new Set([original, ...alternatives]).size, alternatives.length + 1)
})

test("obsolete leading pages cannot mix into a replacement decade", () => {
  const unfiltered = discoveryResultSetKey("movies", { sort: "popular" })
  const eighties = discoveryResultSetKey("movies", { sort: "popular", decade: 1980 })
  const staleLeadingCards = Array.from({ length: 4 }, (_, index) => ({
    mediaType: "movie",
    tmdbId: index + 1,
    title: `Future title ${index + 1}`,
    year: 2026,
  }))
  const currentCards = [
    { mediaType: "movie", tmdbId: 80, title: "Eighties one", year: 1984 },
    { mediaType: "movie", tmdbId: 81, title: "Eighties two", year: 1989 },
  ]

  const visible = discoveryResultsForSet(eighties, [
    { resultSetKey: unfiltered, results: staleLeadingCards },
    { resultSetKey: eighties, results: currentCards },
  ])

  assert.deepEqual(visible, currentCards)
})
