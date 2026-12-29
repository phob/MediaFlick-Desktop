import { createHash } from "node:crypto"
import http from "node:http"

const RELEASES = "/repos/phob/mediaflick-desktop/releases"
const CHUNK = 64 * 1024

export async function startReleaseFeed(origin) {
  const { hostname, port } = new URL(origin)
  const feed = { releases: [], listFails: false, download: "ok", slowMs: 0, stats: { latest: 0, list: 0, downloads: 0, startedAt: 0, finished: 0 } }
  const installers = new Map()
  let release = () => {}

  const send = async (response, installer) => {
    const mode = feed.download
    const body = mode === "corrupt" ? Buffer.alloc(installer.length, "x") : installer
    response.writeHead(200, { "content-type": "application/octet-stream", "content-length": body.length })
    const half = Math.floor(body.length / 2)
    if (mode === "drop" || mode === "hold") {
      for (let sent = 0; sent < half; sent += CHUNK) {
        response.write(body.subarray(sent, Math.min(half, sent + CHUNK)))
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      if (mode === "drop") return void setTimeout(() => response.destroy(), 200)
      await new Promise((resolve) => { release = resolve })
      response.end(body.subarray(half))
    } else {
      const chunks = Math.ceil(body.length / CHUNK)
      for (let index = 0; index < chunks; index++) {
        response.write(body.subarray(index * CHUNK, (index + 1) * CHUNK))
        if (feed.slowMs) await new Promise((resolve) => setTimeout(resolve, feed.slowMs / chunks))
      }
      response.end()
    }
    feed.stats.finished += 1
  }

  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, origin)
    const json = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
    if (pathname === `${RELEASES}/latest`) {
      feed.stats.latest += 1
      const latest = feed.releases.find((entry) => entry.tag_name.startsWith("v") && !entry.draft && !entry.prerelease)
      return latest ? json(200, latest) : json(404, { message: "Not Found" })
    }
    if (pathname === RELEASES) {
      feed.stats.list += 1
      return feed.listFails ? json(500, { message: "Server Error" }) : json(200, feed.releases)
    }
    const installer = installers.get(pathname)
    if (!installer) return json(404, { message: "Not Found" })
    feed.stats.downloads += 1
    feed.stats.startedAt = Date.now()
    void send(response, installer)
  })
  await new Promise((resolve, reject) => server.once("error", reject).listen(Number(port), hostname, resolve))

  return Object.assign(feed, {
    entry(version, body, { installer = null, tag = `v${version}`, ...flags } = {}) {
      const name = `MediaFlickDesktop-Setup-${version}.exe`
      const pathname = `/download/${tag}/${name}`
      if (installer) installers.set(pathname, installer)
      const assets = installer
        ? [{ name, browser_download_url: `${origin}${pathname}`, size: installer.length, digest: `sha256:${createHash("sha256").update(installer).digest("hex")}` }]
        : []
      return { tag_name: tag, body, draft: false, prerelease: false, assets, ...flags }
    },
    releaseDownload: () => release(),
    close: () => new Promise((resolve) => {
      release()
      server.closeAllConnections()
      server.close(resolve)
    }),
  })
}
