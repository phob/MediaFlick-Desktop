import http from "node:http"
import https from "node:https"

function textFrame(text) {
  const payload = Buffer.from(text)
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  if (payload.length < 65536) return Buffer.concat([Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]), payload])
  const header = Buffer.alloc(10)
  header[0] = 0x81
  header[1] = 127
  header.writeBigUInt64BE(BigInt(payload.length), 2)
  return Buffer.concat([header, payload])
}

export function startProxy({ upstream, fail = () => false, answer = () => null, delay = () => 0, log }) {
  const base = new URL(upstream)
  const prefix = base.pathname.replace(/\/+$/, "")
  const transport = base.protocol === "https:" ? https : http
  const stats = { forwarded: 0, failed: 0, delayed: 0, answered: [], held: [], streams: [], upgrades: 0, refusedUpgrades: 0, pushed: [], replies: [] }
  const upgraded = new Set()
  const relays = new Map()
  let failing = true
  let socketsCut = false

  const target = (request, url) => ({
    protocol: base.protocol,
    hostname: base.hostname,
    port: base.port || undefined,
    method: request.method,
    path: `${prefix}${url.pathname}${url.search}`,
    headers: { ...request.headers, host: base.host },
  })

  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://proxy.invalid")
    const method = request.method ?? "GET"
    if (failing && fail(url, method)) {
      stats.failed++
      if (stats.failed === 1) log(`proxy: failing ${method} ${url.pathname} (first failure)`)
      request.socket.destroy()
      return
    }
    const canned = answer(url, method)
    if (isPromise(canned)) {
      const entry = hold("answer", method, url)
      request.pause()
      canned.then((value) => {
        entry.releasedAt = new Date().toISOString()
        if (value) reply(request, response, url, method, value)
        else delayThenForward(request, response, url, method)
      }, (error) => {
        log(`proxy: the answer gate for ${method} ${url.pathname} failed: ${error.message}`)
        response.destroy()
      })
      return
    }
    if (canned) {
      reply(request, response, url, method, canned)
      return
    }
    delayThenForward(request, response, url, method)
  })

  const hold = (hook, method, url) => {
    const entry = { at: new Date().toISOString(), hook, method, path: url.pathname, search: url.search, releasedAt: null }
    stats.held.push(entry)
    log(`proxy: holding ${method} ${url.pathname} on a gate (${hook})`)
    return entry
  }

  const reply = (request, response, url, method, canned) => {
    const entry = { at: new Date().toISOString(), method, path: url.pathname, search: url.search, status: canned.status }
    stats.answered.push(entry)
    if ((request.headers["content-type"] ?? "").includes("application/json")) {
      const chunks = []
      request.on("data", (chunk) => chunks.push(chunk))
      request.on("end", () => { entry.requestBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) })
    }
    log(`proxy: answered ${method} ${url.pathname} with HTTP ${canned.status}`)
    const isBinary = Buffer.isBuffer(canned.body)
    const body = isBinary ? canned.body : JSON.stringify(canned.body)
    const contentType = isBinary ? (canned.contentType ?? "application/octet-stream") : "application/json; charset=utf-8"
    response.writeHead(canned.status, { "content-type": contentType, "content-length": Buffer.byteLength(body) })
    response.end(body)
    request.resume()
  }

  const delayThenForward = (request, response, url, method) => {
    const held = delay(url, method)
    if (isPromise(held)) {
      stats.delayed++
      const entry = hold("delay", method, url)
      request.pause()
      held.then(() => {
        entry.releasedAt = new Date().toISOString()
        forward(request, response, url, method)
      }, (error) => {
        log(`proxy: the delay gate for ${method} ${url.pathname} failed: ${error.message}`)
        response.destroy()
      })
      return
    }
    if (held > 0) {
      stats.delayed++
      request.pause()
      setTimeout(() => forward(request, response, url, method), held)
      return
    }
    forward(request, response, url, method)
  }

  const forward = (request, response, url, method) => {
    stats.forwarded++
    const stream = /^\/(Videos|Audio)\//i.test(url.pathname) ? { at: new Date().toISOString(), path: url.pathname, range: request.headers.range ?? null, status: null, bytes: 0, firstByteMs: null, durationMs: null, end: null } : null
    const started = Date.now()
    if (stream) {
      stats.streams.push(stream)
      log(`proxy: stream ${method} ${url.pathname} range=${stream.range ?? "none"}`)
    }
    const outbound = transport.request(target(request, url), (reply) => {
      stats.replies.push({ method, path: url.pathname, search: url.search, status: reply.statusCode })
      if (stream) {
        stream.status = reply.statusCode
        stream.firstByteMs = Date.now() - started
        reply.on("data", (chunk) => { stream.bytes += chunk.length })
      }
      response.writeHead(reply.statusCode ?? 502, reply.headers)
      reply.pipe(response)
    })
    response.on("close", () => {
      const finished = response.writableFinished
      if (!finished) outbound.destroy()
      if (stream) {
        stream.durationMs = Date.now() - started
        stream.end = finished ? "complete" : "client closed"
        log(`proxy: stream ${url.pathname} range=${stream.range ?? "none"} → HTTP ${stream.status ?? "none"} after ${stream.firstByteMs ?? "-"} ms, ${stream.end} after ${stream.bytes} bytes in ${stream.durationMs} ms`)
      }
    })
    outbound.on("error", (error) => {
      if (response.destroyed) return
      log(`proxy: upstream ${method} ${url.pathname} failed: ${error.message}`)
      if (!response.headersSent) response.writeHead(502)
      response.end()
    })
    request.pipe(outbound)
  }

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://proxy.invalid")
    if (socketsCut) {
      stats.refusedUpgrades++
      log(`proxy: refused the upgrade of ${url.pathname} while sockets are cut`)
      socket.destroy()
      return
    }
    upgraded.add(socket)
    socket.on("close", () => upgraded.delete(socket))
    socket.on("error", () => socket.destroy())
    const outbound = transport.request(target(request, url))
    const writeHead = (reply, skip = [], extra = []) => {
      const lines = [`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}`]
      for (let i = 0; i < reply.rawHeaders.length; i += 2) {
        if (!skip.includes(reply.rawHeaders[i].toLowerCase())) lines.push(`${reply.rawHeaders[i]}: ${reply.rawHeaders[i + 1]}`)
      }
      socket.write(`${[...lines, ...extra].join("\r\n")}\r\n\r\n`)
    }
    outbound.on("upgrade", (reply, upstreamSocket, upstreamHead) => {
      stats.upgrades++
      log(`proxy: upgraded ${url.pathname} to a WebSocket`)
      writeHead(reply)
      if (upstreamHead.length) socket.write(upstreamHead)
      if (head.length) upstreamSocket.write(head)
      upstreamSocket.on("error", () => socket.destroy())
      relays.set(socket, upstreamSocket)
      socket.on("close", () => relays.delete(socket))
      socket.on("close", () => upstreamSocket.destroy())
      upstreamSocket.on("close", () => socket.destroy())
      upstreamSocket.pipe(socket).pipe(upstreamSocket)
    })
    outbound.on("response", (reply) => {
      log(`proxy: upstream refused the upgrade of ${url.pathname} (HTTP ${reply.statusCode})`)
      writeHead(reply, ["transfer-encoding", "content-length", "connection"], ["Connection: close"])
      reply.pipe(socket)
    })
    outbound.on("error", (error) => {
      log(`proxy: upstream upgrade ${url.pathname} failed: ${error.message}`)
      socket.destroy()
    })
    outbound.end()
  })

  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      const url = `http://127.0.0.1:${port}`
      log(`proxy ${url} -> ${upstream}`)
      resolve({
        url,
        stats,
        heal() {
          failing = false
          log(`proxy: healed after ${stats.failed} failed requests`)
        },
        resumeFailing() {
          failing = true
          log("proxy: failing selected requests again")
        },
        cutSockets() {
          socketsCut = true
          const open = upgraded.size
          for (const socket of upgraded) socket.destroy()
          log(`proxy: cut ${open} open WebSockets; refusing upgrades`)
        },
        push(message) {
          const frame = textFrame(JSON.stringify(message))
          for (const [client, upstreamSocket] of relays) {
            upstreamSocket.unpipe(client)
            client.write(frame)
            upstreamSocket.pipe(client)
          }
          stats.pushed.push({ at: new Date().toISOString(), type: message.MessageType, sockets: relays.size })
          log(`proxy: pushed ${message.MessageType} to ${relays.size} open WebSockets`)
          return relays.size
        },
        restoreSockets() {
          socketsCut = false
          log(`proxy: restored WebSocket upgrades after refusing ${stats.refusedUpgrades}`)
        },
        close: () => new Promise((done) => {
          for (const socket of upgraded) socket.destroy()
          server.closeAllConnections()
          server.close(() => done())
        }),
      })
    })
  })
}

const isPromise = (value) => typeof value?.then === "function"

const JELLYFIN_SEGMENT_TYPES = ["Unknown", "Commercial", "Preview", "Recap", "Outro", "Intro"]
const compactId = (id) => id.replace(/-/g, "").toLowerCase()

export function mediaSegmentsAnswer(segmentsByItemId) {
  const byId = new Map(Object.entries(segmentsByItemId).map(([id, segments]) => [compactId(id), { id: compactId(id), segments }]))
  return (url, method) => {
    const match = method === "GET" && url.pathname.match(/^\/MediaSegments\/([^/]+)$/i)
    const item = match && byId.get(compactId(decodeURIComponent(match[1])))
    if (!item) return null
    const include = url.searchParams.getAll("includeSegmentTypes").map((type) => type.toLowerCase())
    const items = item.segments
      .filter((segment) => !include.length || include.includes(segment.type.toLowerCase()))
      .map((segment, index) => {
        if (!JELLYFIN_SEGMENT_TYPES.includes(segment.type)) throw new Error(`not a Jellyfin media segment type: ${segment.type}`)
        return {
          Id: `5e6d${item.id.slice(4, 24)}${String(index + 1).padStart(8, "0")}`,
          ItemId: item.id,
          Type: segment.type,
          StartTicks: Math.round(segment.startS * 1e7),
          EndTicks: Math.round(segment.endS * 1e7),
        }
      })
    return { status: 200, body: { Items: items, TotalRecordCount: items.length, StartIndex: 0 } }
  }
}
