import http from "node:http"
import net from "node:net"
import { readFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import path from "node:path"
import { defaultCatalogPath, sendJson, readBody, buildShowcaseState } from "./showcase-providers.mjs"

const root = path.resolve(import.meta.dirname, "../..")
const defaultArtworkDir = path.join(root, "build", "website-capture", "showcase-media", "artwork")

const SOURCE_CATALOG = [
  { id: "imdb", label: "IMDb", shortLabel: "IMDb", scaleMax: 10, format: "decimal", known: true },
  { id: "tomatoes", label: "Rotten Tomatoes", shortLabel: "RT", scaleMax: 100, format: "percent", known: true },
  { id: "popcorn", label: "RT Audience", shortLabel: "RT Aud", scaleMax: 100, format: "percent", known: true },
  { id: "letterboxd", label: "Letterboxd", shortLabel: "LB", scaleMax: 5, format: "decimal", known: true },
  { id: "metacritic", label: "Metacritic", shortLabel: "MC", scaleMax: 100, format: "integer", known: true },
  { id: "metacriticuser", label: "Metacritic User", shortLabel: "MC User", scaleMax: 10, format: "decimal", known: true },
  { id: "tmdb", label: "TMDB", shortLabel: "TMDB", scaleMax: 10, format: "decimal", known: true },
  { id: "trakt", label: "Trakt", shortLabel: "Trakt", scaleMax: 100, format: "percent", known: true },
  { id: "myanimelist", label: "MyAnimeList", shortLabel: "MAL", scaleMax: 10, format: "decimal", known: true },
  { id: "rogerebert", label: "Roger Ebert", shortLabel: "Ebert", scaleMax: 4, format: "decimal", known: true },
  { id: "mdblist_score", label: "MDBList Score", shortLabel: "MDB", scaleMax: 100, format: "integer", known: true },
  { id: "mdblist_score_average", label: "MDBList Average", shortLabel: "MDB Avg", scaleMax: 100, format: "integer", known: true },
]

export async function startCompanionProxy({
  upstreamUrl,
  catalogPath = defaultCatalogPath,
  artworkDir = defaultArtworkDir,
  port = 0,
  anchorDate = new Date(),
} = {}) {
  if (!upstreamUrl) throw new Error("upstreamUrl is required")
  const upstream = new URL(upstreamUrl)
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"))
  const state = buildShowcaseState(catalog, { anchorDate })

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1")
    const pathname = url.pathname

    if (request.method === "GET" && pathname === "/System/Info/Public") {
      const upstreamRes = await fetch(new URL(request.url, upstream), {
        headers: { Accept: "application/json" },
      })
      const body = upstreamRes.ok ? await upstreamRes.json() : {}
      return sendJson(response, 200, { ...body, ServerName: "Showcase Cinema" })
    }

    if (request.method === "GET" && pathname === "/MediaFlick/info") {
      const upstreamRes = await fetch(new URL(request.url, upstream), {
        headers: { Authorization: request.headers.authorization ?? "", Accept: "application/json" },
      })
      const base = upstreamRes.ok ? await upstreamRes.json() : { pluginVersion: "0.2.3.0", apiVersion: 1, capabilities: [], services: {} }
      const caps = new Set(base.capabilities ?? [])
      caps.add("ratings-v1")
      caps.add("collection-experience-v1")
      caps.add("franchise-memberships-v1")
      const nowUnix = Math.floor(Date.now() / 1000)
      const resetUnix = nowUnix + 86400
      const merged = {
        ...base,
        capabilities: [...caps],
        services: { ...(base.services ?? {}), mdblist: true, tmdb: true },
        ratings: {
          boundaryVersion: 1,
          supportedBoundary: { min: 1, max: 1 },
          available: true,
          valid: true,
          status: "valid",
          origin: "server_mdblist",
          fallbackOnly: false,
          credentialPrecedence: ["plugin", "none"],
          sources: SOURCE_CATALOG,
          quota: { limit: 1000, remaining: 942, resetAt: resetUnix },
          retryAt: null,
          lastCheckedAt: nowUnix,
          tmdb: {
            configured: true,
            valid: true,
            status: "valid",
            detail: "Showcase fixture TMDB provider ready",
            quota: null,
            retryAt: null,
            lastCheckedAt: nowUnix,
            storage: "aspnet_data_protection",
            active: false,
            fallbackOnly: false,
          },
        },
      }
      return sendJson(response, 200, merged)
    }

    if (request.method === "POST" && pathname === "/MediaFlick/ratings/v1/batch") {
      const body = JSON.parse((await readBody(request)).toString("utf8") || "{}")
      const nowUnix = Math.floor(Date.now() / 1000)
      const items = (body.items ?? []).map((target) => {
        const key = `${target.provider}:${target.mediaType}:${target.providerId}`
        const ratings = state.ratingsIndex.get(key)
          ?? state.ratingsIndex.get(`${target.provider}:movie:${target.providerId}`)
          ?? state.ratingsIndex.get(`${target.provider}:tv:${target.providerId}`)
          ?? []
        return {
          itemId: target.itemId,
          ratings,
          origin: "server_mdblist",
          fetchedAt: nowUnix,
          sourceUpdatedAt: new Date(nowUnix * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
          stale: false,
        }
      })
      return sendJson(response, 200, {
        boundaryVersion: 1,
        items,
        quota: { limit: 1000, remaining: 942, resetAt: nowUnix + 86400 },
        retryAt: null,
        diagnostic: null,
      })
    }

    if (request.method === "POST" && pathname === "/MediaFlick/collection-experience/v1/franchises") {
      const body = JSON.parse((await readBody(request)).toString("utf8") || "{}")
      const requestedIds = Array.isArray(body.tmdbIds) ? body.tmdbIds.map(Number).filter((id) => id > 0) : []
      const memberships = requestedIds.map((tmdbId) => ({
        tmdbId,
        collectionId: state.membershipByTmdb.get(tmdbId) ?? null,
      }))
      return sendJson(response, 200, {
        memberships,
        franchises: state.franchises,
      })
    }

    if (request.method === "POST" && pathname === "/MediaFlick/collection-experience/v1/identities") {
      await readBody(request)
      return sendJson(response, 200, { mappings: [] })
    }

    if (
      request.method === "POST"
      && (pathname === "/MediaFlick/collection-experience/v1/preview" || pathname === "/MediaFlick/collection-experience/v1/results")
    ) {
      await readBody(request)
      return sendJson(response, 200, { items: [], total: 0, movies: 0, series: 0, sourceIdentity: "showcase-fixture" })
    }

    if (request.method === "GET" && pathname === "/MediaFlick/collection-experience/v1/artwork") {
      const fileParam = url.searchParams.get("path") ?? ""
      const match = /^\/(sc-[a-z0-9-]+-(?:poster|backdrop)\.jpg)$/.exec(fileParam)
      if (!match) return sendJson(response, 404, { message: "unknown showcase artwork" })
      const file = path.join(artworkDir, match[1])
      if (!existsSync(file)) return sendJson(response, 404, { message: `missing artwork ${match[1]}` })
      const bytes = await readFile(file)
      response.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": bytes.length,
        "Cache-Control": "public, max-age=3600",
      })
      response.end(bytes)
      return
    }

    const proxyReq = http.request(
      {
        hostname: upstream.hostname,
        port: Number(upstream.port) || 80,
        path: request.url,
        method: request.method,
        headers: { ...request.headers, host: upstream.host },
      },
      (proxyRes) => {
        response.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers)
        proxyRes.pipe(response)
      },
    )
    proxyReq.on("error", (error) => {
      if (!response.headersSent) sendJson(response, 502, { message: error.message })
    })
    request.pipe(proxyReq)
  })

  server.on("upgrade", (request, socket, head) => {
    const upstreamSocket = net.connect(Number(upstream.port) || 80, upstream.hostname, () => {
      const headerLines = [`${request.method} ${request.url} HTTP/${request.httpVersion}`]
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        const key = request.rawHeaders[i]
        const value = key.toLowerCase() === "host" ? upstream.host : request.rawHeaders[i + 1]
        headerLines.push(`${key}: ${value}`)
      }
      upstreamSocket.write(`${headerLines.join("\r\n")}\r\n\r\n`)
      if (head?.length) upstreamSocket.write(head)
      upstreamSocket.pipe(socket)
      socket.pipe(upstreamSocket)
    })
    upstreamSocket.on("error", () => socket.destroy())
    socket.on("error", () => upstreamSocket.destroy())
  })

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve))
  const address = server.address()
  return {
    server,
    port: address.port,
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}
