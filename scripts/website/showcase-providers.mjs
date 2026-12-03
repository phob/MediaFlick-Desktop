import http from "node:http"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { startCompanionProxy } from "./showcase-proxy.mjs"

export { startCompanionProxy }
export const defaultCatalogPath = path.join(import.meta.dirname, "showcase-catalog.json")

const SCALE_MAX = {
  mdblist_score: 100,
  mdblist_score_average: 100,
  trakt: 100,
  tomatoes: 100,
  popcorn: 100,
  metacritic: 100,
  imdb: 10,
  tmdb: 10,
  metacriticuser: 10,
  myanimelist: 10,
  letterboxd: 5,
  rogerebert: 4,
}

function isoDateOffset(anchorDate, days) {
  const date = new Date(anchorDate.getTime())
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function isoUtcOffset(anchorDate, days, hour = 19) {
  return `${isoDateOffset(anchorDate, days)}T${String(hour).padStart(2, "0")}:00:00Z`
}

function tmdbRemotePoster(slug) {
  return `https://image.tmdb.org/t/p/w500/sc-${slug}-poster.jpg`
}

function posterPath(slug) {
  return `/sc-${slug}-poster.jpg`
}

function backdropPath(slug) {
  return `/sc-${slug}-backdrop.jpg`
}

export function sendJson(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload))
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
  })
  response.end(body)
}

export async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function toNormalizedRatings(fixtureRatings) {
  const list = []
  for (const [sourceId, value] of Object.entries(fixtureRatings ?? {})) {
    const scaleMax = SCALE_MAX[sourceId]
    if (!scaleMax) continue
    const score = Math.round((value / scaleMax) * 100)
    list.push({ sourceId, value, scaleMax, score, votes: 14200 })
  }
  return list
}

export function buildShowcaseState(catalog, { jellyfinUserId = "00000000000000000000000000000001", anchorDate = new Date() } = {}) {
  const moviesBySlug = new Map(catalog.movies.map((movie) => [movie.slug, movie]))
  const moviesByTmdb = new Map(catalog.movies.map((movie) => [movie.tmdbId, movie]))
  const seriesBySlug = new Map(catalog.series.map((show) => [show.slug, show]))
  const seriesByTmdb = new Map(catalog.series.map((show) => [show.tmdbId, show]))
  const seriesById = new Map(catalog.series.map((show, index) => [index + 1, show]))

  const sonarrSeries = catalog.series.map((show, index) => {
    const id = index + 1
    const isFeatured = Boolean(show.featuredLiving)
    const isJudex = show.slug === "judex"
    const s1OnDisk = show.episodes.filter((ep) => ep.onDisk).length
    const s1Total = show.episodes.length
    const seasons = [
      {
        seasonNumber: 1,
        monitored: true,
        statistics: {
          episodeCount: s1Total,
          episodeFileCount: s1OnDisk,
          totalEpisodeCount: s1Total,
          nextAiring: isJudex ? isoUtcOffset(anchorDate, 6) : null,
        },
      },
    ]
    if (isFeatured) {
      seasons.push(
        {
          seasonNumber: 2,
          monitored: true,
          statistics: {
            episodeCount: 6,
            episodeFileCount: 0,
            totalEpisodeCount: 6,
            nextAiring: isoUtcOffset(anchorDate, 3),
          },
        },
        {
          seasonNumber: 3,
          monitored: true,
          statistics: {
            episodeCount: 4,
            episodeFileCount: 0,
            totalEpisodeCount: 4,
            nextAiring: isoUtcOffset(anchorDate, 14),
          },
        },
      )
    }
    return {
      id,
      title: show.title,
      tvdbId: show.tvdbId,
      tmdbId: show.tmdbId,
      year: show.year,
      status: isFeatured || isJudex ? "continuing" : "ended",
      nextAiring: isFeatured ? isoUtcOffset(anchorDate, 3) : isJudex ? isoUtcOffset(anchorDate, 6) : null,
      monitored: true,
      images: [{ coverType: "poster", remoteUrl: tmdbRemotePoster(show.slug) }],
      seasons,
      statistics: {
        episodeCount: s1Total,
        episodeFileCount: s1OnDisk,
        totalEpisodeCount: s1Total,
      },
    }
  })

  const sonarrEpisodesBySeries = new Map()
  for (const [seriesId, show] of seriesById.entries()) {
    const episodes = show.episodes.map((ep, idx) => {
      const airOffset = ep.missing ? -5 : ep.arriving ? -1 : -(18 - idx)
      const airDate = isoDateOffset(anchorDate, airOffset)
      return {
        id: seriesId * 1000 + ep.episode,
        seriesId,
        tvdbId: show.tvdbId * 100 + ep.episode,
        seasonNumber: ep.season,
        episodeNumber: ep.episode,
        title: ep.title,
        overview: ep.overview,
        airDate,
        airDateUtc: `${airDate}T19:00:00Z`,
        monitored: true,
        hasFile: Boolean(ep.onDisk),
      }
    })
    if (show.featuredLiving) {
      for (let number = 1; number <= 6; number++) {
        const airDate = isoDateOffset(anchorDate, -(10 - number))
        episodes.push({
          id: seriesId * 1000 + 200 + number,
          seriesId,
          tvdbId: show.tvdbId * 100 + 200 + number,
          seasonNumber: 2,
          episodeNumber: number,
          title: `Chapter II.${number}`,
          overview: "Showcase fixture ghost season episode for Living Library capture.",
          airDate,
          airDateUtc: `${airDate}T19:00:00Z`,
          monitored: true,
          hasFile: false,
        })
      }
      for (let number = 1; number <= 4; number++) {
        const airDate = isoDateOffset(anchorDate, 10 + number * 4)
        episodes.push({
          id: seriesId * 1000 + 300 + number,
          seriesId,
          tvdbId: show.tvdbId * 100 + 300 + number,
          seasonNumber: 3,
          episodeNumber: number,
          title: `Chapter III.${number}`,
          overview: "Showcase fixture upcoming season episode for Living Library capture.",
          airDate,
          airDateUtc: `${airDate}T19:00:00Z`,
          monitored: true,
          hasFile: false,
        })
      }
    }
    sonarrEpisodesBySeries.set(seriesId, episodes)
  }

  const sonarrQueueRecords = []
  let queueId = 100
  for (const [seriesId, show] of seriesById.entries()) {
    const seriesRecord = sonarrSeries[seriesId - 1]
    for (const ep of show.episodes) {
      if (ep.arriving) {
        const size = 2_000_000_000
        const sizeleft = Math.round(size * (1 - ep.arriving.progress))
        sonarrQueueRecords.push({
          id: ++queueId,
          seriesId,
          episodeId: seriesId * 1000 + ep.episode,
          seasonNumber: ep.season,
          status: ep.arriving.status,
          trackedDownloadState: ep.arriving.status === "warning" ? "downloading" : "downloading",
          trackedDownloadStatus: ep.arriving.status === "warning" ? "warning" : "ok",
          size,
          sizeleft,
          timeleft: ep.arriving.timeleft,
          quality: { quality: { name: ep.arriving.quality } },
          series: seriesRecord,
          episode: {
            seasonNumber: ep.season,
            episodeNumber: ep.episode,
            title: ep.title,
          },
        })
      }
      if (ep.upgrade) {
        const size = 4_000_000_000
        const sizeleft = Math.round(size * 0.8)
        sonarrQueueRecords.push({
          id: ++queueId,
          seriesId,
          episodeId: seriesId * 1000 + ep.episode,
          seasonNumber: ep.season,
          status: "downloading",
          trackedDownloadState: "downloading",
          trackedDownloadStatus: "ok",
          size,
          sizeleft,
          timeleft: "00:15:00",
          quality: { quality: { name: "Remux-1080p" } },
          series: seriesRecord,
          episode: {
            seasonNumber: ep.season,
            episodeNumber: ep.episode,
            title: ep.title,
          },
        })
      }
    }
  }

  const sonarrCalendar = [
    { seriesSlug: "perils-of-pauline", season: 1, episode: 6, title: "The Shattered Plane", offset: -4, hasFile: false },
    { seriesSlug: "les-vampires", season: 1, episode: 7, title: "Satanas", offset: -2, hasFile: true },
    { seriesSlug: "fantomas", season: 2, episode: 1, title: "Return of the Shadow", offset: 2, hasFile: false },
    { seriesSlug: "judex", season: 1, episode: 5, title: "The Secret Signal", offset: 5, hasFile: false },
    { seriesSlug: "exploits-of-elaine", season: 1, episode: 4, title: "The Frozen Safe", offset: 8, hasFile: false },
    { seriesSlug: "les-vampires", season: 3, episode: 1, title: "Chapter III.1", offset: 14, hasFile: false },
  ].map((item, idx) => {
    const show = seriesBySlug.get(item.seriesSlug)
    const seriesRecord = sonarrSeries.find((entry) => entry.tvdbId === show.tvdbId)
    const date = isoDateOffset(anchorDate, item.offset)
    return {
      id: 9000 + idx,
      seriesId: seriesRecord.id,
      seasonNumber: item.season,
      episodeNumber: item.episode,
      title: item.title,
      airDate: date,
      airDateUtc: `${date}T19:00:00Z`,
      monitored: true,
      hasFile: item.hasFile,
      series: seriesRecord,
    }
  })

  const radarrMovieOffsets = {
    charge: { digital: -6, status: "released", isAvailable: true, hasFile: true },
    wings: { digital: 3, status: "released", isAvailable: true, hasFile: false },
    sunrise: { inCinemas: 6, digital: 24, status: "inCinemas", isAvailable: false, hasFile: false },
    "passion-of-joan-of-arc": { digital: 10, status: "released", isAvailable: true, hasFile: false },
    "the-lodger": { inCinemas: 16, digital: 32, status: "announced", isAvailable: false, hasFile: false },
  }

  const radarrMovies = catalog.movies
    .filter((movie) => movie.slug in radarrMovieOffsets)
    .map((movie, idx) => {
      const cfg = radarrMovieOffsets[movie.slug]
      return {
        id: 500 + idx,
        title: movie.title,
        tmdbId: movie.tmdbId,
        year: movie.year,
        monitored: true,
        hasFile: cfg.hasFile,
        isAvailable: cfg.isAvailable,
        status: cfg.status,
        inCinemas: cfg.inCinemas != null ? `${isoDateOffset(anchorDate, cfg.inCinemas)}T00:00:00Z` : null,
        digitalRelease: cfg.digital != null ? `${isoDateOffset(anchorDate, cfg.digital)}T00:00:00Z` : null,
        physicalRelease: null,
        images: [{ coverType: "poster", remoteUrl: tmdbRemotePoster(movie.slug) }],
      }
    })

  const wingsMovie = radarrMovies.find((movie) => movie.tmdbId === 900030)
  const radarrQueueRecords = wingsMovie
    ? [
        {
          id: 701,
          movieId: wingsMovie.id,
          status: "downloading",
          trackedDownloadState: "downloading",
          trackedDownloadStatus: "ok",
          size: 8_500_000_000,
          sizeleft: Math.round(8_500_000_000 * 0.28),
          timeleft: "00:04:00",
          quality: { quality: { name: "Bluray-2160p" } },
          movie: wingsMovie,
        },
      ]
    : []

  const seerrGenreList = [
    { id: 878, name: "Science Fiction", backdrops: [backdropPath("charge"), backdropPath("metropolis")] },
    { id: 14, name: "Fantasy", backdrops: [backdropPath("sintel"), backdropPath("spring")] },
    { id: 27, name: "Horror", backdrops: [backdropPath("night-of-the-living-dead"), backdropPath("nosferatu")] },
    { id: 35, name: "Comedy", backdrops: [backdropPath("the-general"), backdropPath("big-buck-bunny")] },
    { id: 18, name: "Drama", backdrops: [backdropPath("sunrise"), backdropPath("passion-of-joan-of-arc")] },
    { id: 9648, name: "Mystery", backdrops: [backdropPath("les-vampires"), backdropPath("the-lodger")] },
    { id: 16, name: "Animation", backdrops: [backdropPath("sprite-fright"), backdropPath("cosmos-laundromat")] },
  ]

  function movieSeerrMediaInfo(movie) {
    if (movie.inLibrary) {
      return { id: movie.tmdbId, tmdbId: movie.tmdbId, status: 5, status4k: 5 }
    }
    if (movie.seerrState === "downloading") {
      const downloadEntry = [{ title: movie.title, size: 8_500_000_000, sizeLeft: 2_380_000_000, status: "downloading" }]
      return {
        id: movie.tmdbId,
        tmdbId: movie.tmdbId,
        status: 3,
        status4k: 3,
        downloadStatus: downloadEntry,
        downloadStatus4k: downloadEntry,
      }
    }
    if (["searching", "in-cinemas", "unreleased"].includes(movie.seerrState)) {
      return { id: movie.tmdbId, tmdbId: movie.tmdbId, status: 3, status4k: 1 }
    }
    return { id: movie.tmdbId, tmdbId: movie.tmdbId, status: 1, status4k: 1 }
  }

  function showSeerrMediaInfo(show) {
    if (show.seerrState === "awaiting-episodes") {
      return {
        id: show.tmdbId,
        tmdbId: show.tmdbId,
        tvdbId: show.tvdbId,
        status: 3,
        status4k: 1,
        seasons: [{ seasonNumber: 1, status: 3, status4k: 1 }],
      }
    }
    return {
      id: show.tmdbId,
      tmdbId: show.tmdbId,
      tvdbId: show.tvdbId,
      status: 5,
      status4k: 1,
      seasons: [{ seasonNumber: 1, status: 5, status4k: 1 }],
    }
  }

  function toSeerrSearchResult(item, mediaType) {
    if (mediaType === "movie") {
      return {
        id: item.tmdbId,
        mediaType: "movie",
        title: item.title,
        releaseDate: `${item.year}-01-01`,
        overview: item.overview,
        posterPath: posterPath(item.slug),
        backdropPath: backdropPath(item.slug),
        voteAverage: item.fixtureRatings?.tmdb ?? 7.8,
        mediaInfo: movieSeerrMediaInfo(item),
      }
    }
    return {
      id: item.tmdbId,
      mediaType: "tv",
      name: item.title,
      firstAirDate: `${item.year}-01-01`,
      overview: item.overview,
      posterPath: posterPath(item.slug),
      backdropPath: backdropPath(item.slug),
      voteAverage: item.fixtureRatings?.tmdb ?? 7.5,
      mediaInfo: showSeerrMediaInfo(item),
    }
  }

  const seerrDiscoverMovies = [
    moviesBySlug.get("wings"),
    moviesBySlug.get("sunrise"),
    moviesBySlug.get("passion-of-joan-of-arc"),
    moviesBySlug.get("the-lodger"),
    moviesBySlug.get("charge"),
    moviesBySlug.get("sintel"),
    moviesBySlug.get("metropolis"),
    moviesBySlug.get("spring"),
    moviesBySlug.get("tears-of-steel"),
    moviesBySlug.get("the-general"),
    moviesBySlug.get("sprite-fright"),
    moviesBySlug.get("nosferatu"),
    moviesBySlug.get("cabinet-of-dr-caligari"),
    moviesBySlug.get("cosmos-laundromat"),
    moviesBySlug.get("the-gold-rush"),
    moviesBySlug.get("safety-last"),
  ].filter(Boolean)

  const seerrTrending = [
    toSeerrSearchResult(moviesBySlug.get("wings"), "movie"),
    toSeerrSearchResult(moviesBySlug.get("sunrise"), "movie"),
    toSeerrSearchResult(seriesBySlug.get("les-vampires"), "tv"),
    toSeerrSearchResult(moviesBySlug.get("passion-of-joan-of-arc"), "movie"),
    toSeerrSearchResult(moviesBySlug.get("the-lodger"), "movie"),
    toSeerrSearchResult(seriesBySlug.get("judex"), "tv"),
    toSeerrSearchResult(moviesBySlug.get("charge"), "movie"),
    toSeerrSearchResult(moviesBySlug.get("sintel"), "movie"),
    toSeerrSearchResult(moviesBySlug.get("metropolis"), "movie"),
    toSeerrSearchResult(moviesBySlug.get("spring"), "movie"),
    toSeerrSearchResult(seriesBySlug.get("fantomas"), "tv"),
    toSeerrSearchResult(moviesBySlug.get("tears-of-steel"), "movie"),
    toSeerrSearchResult(moviesBySlug.get("the-general"), "movie"),
    toSeerrSearchResult(moviesBySlug.get("sprite-fright"), "movie"),
    toSeerrSearchResult(moviesBySlug.get("nosferatu"), "movie"),
    toSeerrSearchResult(moviesBySlug.get("cabinet-of-dr-caligari"), "movie"),
  ]

  const seerrRequests = [
    {
      id: 1,
      status: 2,
      type: "movie",
      is4k: true,
      createdAt: isoUtcOffset(anchorDate, -1, 14),
      updatedAt: isoUtcOffset(anchorDate, -1, 15),
      media: movieSeerrMediaInfo(moviesBySlug.get("wings")),
      seasons: [],
    },
    {
      id: 2,
      status: 2,
      type: "movie",
      is4k: false,
      createdAt: isoUtcOffset(anchorDate, -2, 16),
      updatedAt: isoUtcOffset(anchorDate, -2, 17),
      media: movieSeerrMediaInfo(moviesBySlug.get("sunrise")),
      seasons: [],
    },
    {
      id: 3,
      status: 2,
      type: "movie",
      is4k: false,
      createdAt: isoUtcOffset(anchorDate, -3, 11),
      updatedAt: isoUtcOffset(anchorDate, -3, 12),
      media: movieSeerrMediaInfo(moviesBySlug.get("passion-of-joan-of-arc")),
      seasons: [],
    },
    {
      id: 4,
      status: 2,
      type: "tv",
      is4k: false,
      createdAt: isoUtcOffset(anchorDate, -4, 18),
      updatedAt: isoUtcOffset(anchorDate, -4, 19),
      media: showSeerrMediaInfo(seriesBySlug.get("judex")),
      seasons: [{ seasonNumber: 1 }],
    },
    {
      id: 5,
      status: 2,
      type: "movie",
      is4k: false,
      createdAt: isoUtcOffset(anchorDate, -6, 10),
      updatedAt: isoUtcOffset(anchorDate, -6, 11),
      media: movieSeerrMediaInfo(moviesBySlug.get("the-lodger")),
      seasons: [],
    },
    {
      id: 6,
      status: 2,
      type: "movie",
      is4k: true,
      createdAt: isoUtcOffset(anchorDate, -9, 13),
      updatedAt: isoUtcOffset(anchorDate, -8, 13),
      media: movieSeerrMediaInfo(moviesBySlug.get("sintel")),
      seasons: [],
    },
  ]

  function seerrMovieDetail(movie) {
    return {
      id: movie.tmdbId,
      title: movie.title,
      originalTitle: movie.title,
      releaseDate: `${movie.year}-01-01`,
      overview: movie.overview,
      tagline: movie.tagline ?? "",
      posterPath: posterPath(movie.slug),
      backdropPath: backdropPath(movie.slug),
      voteAverage: movie.fixtureRatings?.tmdb ?? 7.8,
      voteCount: 4200,
      runtime: movie.runtimeMinutes,
      status: movie.seerrState === "unreleased" ? "In Production" : "Released",
      genres: (movie.genres ?? []).map((name, i) => ({ id: i + 1, name })),
      externalIds: { imdbId: movie.imdbId },
      mediaInfo: movieSeerrMediaInfo(movie),
      credits: {
        cast: (movie.cast ?? []).map((person, i) => ({ id: 1000 + i, name: person.name, character: person.role })),
        crew: (movie.directors ?? []).map((name, i) => ({ id: 2000 + i, name, job: "Director", department: "Directing" })),
      },
    }
  }

  function seerrTvDetail(show) {
    return {
      id: show.tmdbId,
      name: show.title,
      originalName: show.title,
      firstAirDate: `${show.year}-01-01`,
      overview: show.overview,
      posterPath: posterPath(show.slug),
      backdropPath: backdropPath(show.slug),
      voteAverage: show.fixtureRatings?.tmdb ?? 7.5,
      voteCount: 1850,
      numberOfSeasons: show.featuredLiving ? 3 : 1,
      numberOfEpisodes: show.episodes.length,
      status: "Returning Series",
      genres: (show.genres ?? []).map((name, i) => ({ id: i + 1, name })),
      externalIds: { imdbId: show.imdbId, tvdbId: show.tvdbId },
      seasons: [{ seasonNumber: 1, name: "Season 1", episodeCount: show.episodes.length, airDate: `${show.year}-01-01` }],
      mediaInfo: showSeerrMediaInfo(show),
      credits: {
        cast: (show.cast ?? []).map((person, i) => ({ id: 3000 + i, name: person.name, character: person.role })),
        crew: [],
      },
    }
  }

  const membershipByTmdb = new Map()
  const franchises = catalog.franchises.map((franchise) => {
    const items = []
    let order = 0
    for (const slug of franchise.movieSlugs) {
      const movie = moviesBySlug.get(slug)
      if (!movie) continue
      membershipByTmdb.set(movie.tmdbId, franchise.collectionId)
      items.push({
        mediaType: "movie",
        tmdbId: movie.tmdbId,
        title: movie.title,
        originalTitle: null,
        year: movie.year,
        overview: movie.overview,
        releaseDate: `${movie.year}-01-01`,
        sourceOrder: order++,
        posterPath: posterPath(movie.slug),
        backdropPath: backdropPath(movie.slug),
        adult: false,
      })
    }
    for (const missing of franchise.missingItems ?? []) {
      membershipByTmdb.set(missing.tmdbId, franchise.collectionId)
      items.push({
        mediaType: "movie",
        tmdbId: missing.tmdbId,
        title: missing.title,
        originalTitle: null,
        year: missing.year,
        overview: missing.overview,
        releaseDate: missing.releaseDate,
        sourceOrder: order++,
        posterPath: posterPath(missing.posterSlug),
        backdropPath: backdropPath(missing.posterSlug),
        adult: false,
      })
    }
    return {
      collectionId: franchise.collectionId,
      name: franchise.name,
      posterPath: posterPath(franchise.posterSlug),
      backdropPath: backdropPath(franchise.backdropSlug),
      committedAt: Math.floor(anchorDate.getTime() / 1000),
      items,
    }
  })

  const ratingsIndex = new Map()
  for (const movie of catalog.movies) {
    const ratings = toNormalizedRatings(movie.fixtureRatings)
    ratingsIndex.set(`tmdb:movie:${movie.tmdbId}`, ratings)
    ratingsIndex.set(`imdb:movie:${movie.imdbId}`, ratings)
  }
  for (const show of catalog.series) {
    const ratings = toNormalizedRatings(show.fixtureRatings)
    ratingsIndex.set(`tmdb:tv:${show.tmdbId}`, ratings)
    ratingsIndex.set(`tmdb:show:${show.tmdbId}`, ratings)
    ratingsIndex.set(`imdb:tv:${show.imdbId}`, ratings)
  }

  return {
    jellyfinUserId,
    anchorDate,
    moviesByTmdb,
    seriesByTmdb,
    sonarrSeries,
    sonarrEpisodesBySeries,
    sonarrQueueRecords,
    sonarrCalendar,
    radarrMovies,
    radarrQueueRecords,
    seerrGenreList,
    seerrDiscoverMovies,
    seerrTrending,
    seerrRequests,
    seerrMovieDetail,
    seerrTvDetail,
    membershipByTmdb,
    franchises,
    ratingsIndex,
  }
}

export async function startArrSeerrServer({ catalogPath = defaultCatalogPath, port = 0, jellyfinUserId = "00000000000000000000000000000001", anchorDate = new Date() } = {}) {
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"))
  let currentUserId = jellyfinUserId
  const state = buildShowcaseState(catalog, { jellyfinUserId: currentUserId, anchorDate })

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1")
    const pathname = url.pathname

    if (pathname === "/sonarr/api/v3/system/status") {
      return sendJson(response, 200, { appName: "Sonarr", version: "4.0.0-showcase" })
    }
    if (pathname === "/sonarr/api/v3/queue") {
      return sendJson(response, 200, {
        page: 1,
        pageSize: 100,
        totalRecords: state.sonarrQueueRecords.length,
        records: state.sonarrQueueRecords,
      })
    }
    if (pathname === "/sonarr/api/v3/series") {
      const tvdbId = Number(url.searchParams.get("tvdbId") ?? 0)
      const list = tvdbId > 0
        ? state.sonarrSeries.filter((entry) => entry.tvdbId === tvdbId)
        : state.sonarrSeries
      return sendJson(response, 200, list)
    }
    if (pathname === "/sonarr/api/v3/episode") {
      const seriesId = Number(url.searchParams.get("seriesId") ?? 0)
      return sendJson(response, 200, state.sonarrEpisodesBySeries.get(seriesId) ?? [])
    }
    if (pathname === "/sonarr/api/v3/calendar") {
      return sendJson(response, 200, state.sonarrCalendar)
    }

    if (pathname === "/radarr/api/v3/system/status") {
      return sendJson(response, 200, { appName: "Radarr", version: "5.0.0-showcase" })
    }
    if (pathname === "/radarr/api/v3/queue") {
      return sendJson(response, 200, {
        page: 1,
        pageSize: 100,
        totalRecords: state.radarrQueueRecords.length,
        records: state.radarrQueueRecords,
      })
    }
    if (pathname === "/radarr/api/v3/movie") {
      const tmdbId = Number(url.searchParams.get("tmdbId") ?? 0)
      const list = tmdbId > 0
        ? state.radarrMovies.filter((entry) => entry.tmdbId === tmdbId)
        : state.radarrMovies
      return sendJson(response, 200, list)
    }

    if (pathname === "/seerr/api/v1/status") {
      return sendJson(response, 200, { version: "2.0.0-showcase", commitTag: "showcase", updateAvailable: false })
    }
    if (pathname === "/seerr/api/v1/user") {
      return sendJson(response, 200, {
        pageInfo: { pages: 1, pageSize: 50, results: 1, page: 1 },
        results: [{ id: 1, jellyfinUserId: currentUserId, displayName: "cinema", username: "cinema", permissions: 2 }],
      })
    }
    if (pathname === "/seerr/api/v1/user/import-from-jellyfin" && request.method === "POST") {
      const raw = await readBody(request)
      const parsed = JSON.parse(raw.toString("utf8") || "{}")
      const imported = parsed.jellyfinUserIds?.[0]
      if (imported) currentUserId = imported
      return sendJson(response, 200, [{ id: 1, jellyfinUserId: currentUserId, username: "cinema" }])
    }
    if (pathname === "/seerr/api/v1/auth/me") {
      return sendJson(response, 200, { id: 1, displayName: "cinema", username: "cinema", permissions: 2 })
    }
    if (/^\/seerr\/api\/v1\/user\/\d+\/quota$/.test(pathname)) {
      return sendJson(response, 200, {
        movie: { days: 7, limit: 20, used: 5, remaining: 15, restricted: false },
        tv: { days: 7, limit: 20, used: 1, remaining: 19, restricted: false },
      })
    }
    if (pathname === "/seerr/api/v1/settings/public") {
      return sendJson(response, 200, { movie4kEnabled: true, series4kEnabled: true, partialRequestsEnabled: true })
    }
    if (pathname === "/seerr/api/v1/discover/genreslider/movie" || pathname === "/seerr/api/v1/discover/genreslider/tv") {
      return sendJson(response, 200, state.seerrGenreList)
    }
    if (pathname === "/seerr/api/v1/discover/trending") {
      return sendJson(response, 200, { page: 1, totalPages: 1, totalResults: state.seerrTrending.length, results: state.seerrTrending })
    }
    if (pathname === "/seerr/api/v1/discover/movies" || pathname === "/seerr/api/v1/discover/movies/upcoming") {
      const results = state.seerrDiscoverMovies.map((movie) => ({
        id: movie.tmdbId,
        mediaType: "movie",
        title: movie.title,
        releaseDate: `${movie.year}-01-01`,
        overview: movie.overview,
        posterPath: posterPath(movie.slug),
        backdropPath: backdropPath(movie.slug),
        voteAverage: movie.fixtureRatings?.tmdb ?? 7.8,
        mediaInfo: state.seerrMovieDetail(movie).mediaInfo,
      }))
      return sendJson(response, 200, { page: 1, totalPages: 1, totalResults: results.length, results })
    }
    if (pathname === "/seerr/api/v1/discover/tv" || pathname === "/seerr/api/v1/discover/tv/upcoming") {
      const results = catalog.series.map((show) => ({
        id: show.tmdbId,
        mediaType: "tv",
        name: show.title,
        firstAirDate: `${show.year}-01-01`,
        overview: show.overview,
        posterPath: posterPath(show.slug),
        backdropPath: backdropPath(show.slug),
        voteAverage: show.fixtureRatings?.tmdb ?? 7.5,
        mediaInfo: state.seerrTvDetail(show).mediaInfo,
      }))
      return sendJson(response, 200, { page: 1, totalPages: 1, totalResults: results.length, results })
    }
    if (pathname === "/seerr/api/v1/search") {
      const query = (url.searchParams.get("query") ?? "").toLowerCase()
      const results = state.seerrTrending.filter((item) => (item.title ?? item.name ?? "").toLowerCase().includes(query))
      return sendJson(response, 200, { page: 1, totalPages: 1, totalResults: results.length, results })
    }
    if (pathname === "/seerr/api/v1/request") {
      const filter = url.searchParams.get("filter") ?? "all"
      const filtered = state.seerrRequests.filter((item) => {
        if (filter === "available") return item.media.status === 5
        if (filter === "processing") return item.media.status === 3
        if (filter === "pending") return item.status === 1
        return true
      })
      return sendJson(response, 200, {
        pageInfo: { page: 1, pages: 1, results: filtered.length },
        results: filtered,
      })
    }
    const movieMatch = /^\/seerr\/api\/v1\/movie\/(\d+)$/.exec(pathname)
    if (movieMatch) {
      const movie = state.moviesByTmdb.get(Number(movieMatch[1]))
      if (!movie) return sendJson(response, 404, { message: "not found" })
      return sendJson(response, 200, state.seerrMovieDetail(movie))
    }
    const tvMatch = /^\/seerr\/api\/v1\/tv\/(\d+)$/.exec(pathname)
    if (tvMatch) {
      const show = state.seriesByTmdb.get(Number(tvMatch[1]))
      if (!show) return sendJson(response, 404, { message: "not found" })
      return sendJson(response, 200, state.seerrTvDetail(show))
    }
    if (pathname === "/seerr/api/v1/service/radarr") {
      return sendJson(response, 200, [{ id: 1, name: "Radarr", is4k: false, isDefault: true, activeProfileId: 1 }])
    }
    if (pathname === "/seerr/api/v1/service/sonarr") {
      return sendJson(response, 200, [{ id: 1, name: "Sonarr", is4k: false, isDefault: true, activeProfileId: 1 }])
    }
    if (pathname === "/seerr/api/v1/service/radarr/1" || pathname === "/seerr/api/v1/service/sonarr/1") {
      return sendJson(response, 200, { profiles: [{ id: 1, name: "HD-1080p" }, { id: 2, name: "Ultra-HD" }] })
    }

    return sendJson(response, 404, { message: `unknown showcase provider route ${pathname}` })
  })

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve))
  const address = server.address()
  return {
    server,
    port: address.port,
    baseUrl: `http://127.0.0.1:${address.port}`,
    setJellyfinUserId(userId) {
      currentUserId = userId
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

if (import.meta.url === `file://${process.argv[1]}` || import.meta.url === `file:///${process.argv[1]?.replaceAll("\\", "/")}`) {
  const mode = process.argv[2]
  if (mode === "arr") {
    const port = Number(process.argv[3] ?? 0)
    const userId = process.argv[4] ?? "00000000000000000000000000000001"
    const arr = await startArrSeerrServer({ port, jellyfinUserId: userId })
    console.log(JSON.stringify({ mode: "arr", port: arr.port, baseUrl: arr.baseUrl }))
    process.on("SIGTERM", () => arr.close().then(() => process.exit(0)))
    process.on("SIGINT", () => arr.close().then(() => process.exit(0)))
  } else if (mode === "proxy") {
    const upstreamUrl = process.argv[3]
    const port = Number(process.argv[4] ?? 0)
    const proxy = await startCompanionProxy({ upstreamUrl, port })
    console.log(JSON.stringify({ mode: "proxy", port: proxy.port, baseUrl: proxy.baseUrl }))
    process.on("SIGTERM", () => proxy.close().then(() => process.exit(0)))
    process.on("SIGINT", () => proxy.close().then(() => process.exit(0)))
  } else {
    throw new Error("usage: showcase-providers.mjs arr [port] [userId] | proxy <upstreamUrl> [port]")
  }
}
