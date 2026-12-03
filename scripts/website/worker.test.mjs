import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"
import worker from "../../website/worker.js"

const root = path.resolve(import.meta.dirname, "../..")
const sampleMp4 = await readFile(path.join(root, "website", "public", "media", "player.mp4"))
const total = sampleMp4.byteLength

const BASE_HEADERS = {
  "Content-Type": "video/mp4",
  "Cache-Control": "public, max-age=604800",
  "Content-Security-Policy": "default-src 'self'",
  "X-Content-Type-Options": "nosniff",
  ETag: '"hero-mp4-test"',
}

function makeEnv(bytes = sampleMp4, extraHeaders = {}) {
  return {
    ASSETS: {
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/media/missing.mp4") {
          return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain" } })
        }
        const headers = new Headers({ ...BASE_HEADERS, "Content-Length": String(bytes.byteLength), ...extraHeaders })
        return new Response(request.method === "HEAD" ? null : bytes, { status: 200, headers })
      },
    },
  }
}

describe("website/worker.js HTTP Range handling", () => {
  it("serves full GET without Range with Accept-Ranges and preserved headers", async () => {
    const response = await worker.fetch(new Request("https://flick.media/media/player.mp4"), makeEnv())
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("accept-ranges"), "bytes")
    assert.equal(response.headers.get("content-type"), "video/mp4")
    assert.equal(response.headers.get("cache-control"), "public, max-age=604800")
    assert.equal(response.headers.get("content-security-policy"), "default-src 'self'")
    const body = Buffer.from(await response.arrayBuffer())
    assert.equal(body.byteLength, total)
    assert.deepEqual(body, sampleMp4)
  })

  it("serves HEAD with Accept-Ranges and an empty body", async () => {
    const response = await worker.fetch(new Request("https://flick.media/media/player.mp4", { method: "HEAD" }), makeEnv())
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("accept-ranges"), "bytes")
    assert.equal(response.headers.get("content-type"), "video/mp4")
    const body = Buffer.from(await response.arrayBuffer())
    assert.equal(body.byteLength, 0)
  })

  it("answers Safari's initial bytes=0-1 probe with 206 and exact two bytes", async () => {
    const request = new Request("https://flick.media/media/player.mp4", { headers: { Range: "bytes=0-1" } })
    const response = await worker.fetch(request, makeEnv(sampleMp4, { "Content-Encoding": "gzip" }))
    assert.equal(response.status, 206)
    assert.equal(response.headers.get("accept-ranges"), "bytes")
    assert.equal(response.headers.get("content-range"), `bytes 0-1/${total}`)
    assert.equal(response.headers.get("content-length"), "2")
    assert.equal(response.headers.get("content-encoding"), null)
    assert.equal(response.headers.get("content-type"), "video/mp4")
    assert.equal(response.headers.get("cache-control"), "public, max-age=604800")
    assert.equal(response.headers.get("content-security-policy"), "default-src 'self'")
    const body = Buffer.from(await response.arrayBuffer())
    assert.deepEqual(body, sampleMp4.subarray(0, 2))
  })

  it("answers middle byte range bytes=100-599 with exact 500 bytes", async () => {
    const request = new Request("https://flick.media/media/player.mp4", { headers: { Range: "bytes=100-599" } })
    const response = await worker.fetch(request, makeEnv())
    assert.equal(response.status, 206)
    assert.equal(response.headers.get("content-range"), `bytes 100-599/${total}`)
    assert.equal(response.headers.get("content-length"), "500")
    const body = Buffer.from(await response.arrayBuffer())
    assert.equal(body.byteLength, 500)
    assert.deepEqual(body, sampleMp4.subarray(100, 600))
  })

  it("answers open-ended range bytes=1000- and suffix range bytes=-256", async () => {
    const openReq = new Request("https://flick.media/media/player.mp4", { headers: { Range: "bytes=1000-" } })
    const openRes = await worker.fetch(openReq, makeEnv())
    assert.equal(openRes.status, 206)
    assert.equal(openRes.headers.get("content-range"), `bytes 1000-${total - 1}/${total}`)
    assert.equal(openRes.headers.get("content-length"), String(total - 1000))
    assert.deepEqual(Buffer.from(await openRes.arrayBuffer()), sampleMp4.subarray(1000))

    const suffixReq = new Request("https://flick.media/media/player.mp4", { headers: { Range: "bytes=-256" } })
    const suffixRes = await worker.fetch(suffixReq, makeEnv())
    assert.equal(suffixRes.status, 206)
    assert.equal(suffixRes.headers.get("content-range"), `bytes ${total - 256}-${total - 1}/${total}`)
    assert.equal(suffixRes.headers.get("content-length"), "256")
    assert.deepEqual(Buffer.from(await suffixRes.arrayBuffer()), sampleMp4.subarray(total - 256))
  })

  it("returns 416 with Content-Range bytes */<total> for unsatisfiable or malformed ranges", async () => {
    for (const bad of [`bytes=${total}-`, "bytes=500-100", "bytes=-0", "bytes=-", "bytes=0-1, 2-3", "items=0-1"]) {
      const request = new Request("https://flick.media/media/player.mp4", { headers: { Range: bad } })
      const response = await worker.fetch(request, makeEnv())
      assert.equal(response.status, 416, `expected 416 for ${bad}`)
      assert.equal(response.headers.get("content-range"), `bytes */${total}`)
      assert.equal(response.headers.get("accept-ranges"), "bytes")
    }

    const emptyRes = await worker.fetch(
      new Request("https://flick.media/media/player.mp4", { headers: { Range: "bytes=0-0" } }),
      makeEnv(Buffer.alloc(0)),
    )
    assert.equal(emptyRes.status, 416)
    assert.equal(emptyRes.headers.get("content-range"), "bytes */0")
  })

  it("passes through 404 and non-GET/HEAD requests cleanly", async () => {
    const missing = await worker.fetch(
      new Request("https://flick.media/media/missing.mp4", { headers: { Range: "bytes=0-1" } }),
      makeEnv(),
    )
    assert.equal(missing.status, 404)

    const options = await worker.fetch(
      new Request("https://flick.media/media/player.mp4", { method: "OPTIONS" }),
      makeEnv(),
    )
    assert.equal(options.status, 200)
  })
})
