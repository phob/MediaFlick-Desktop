const RANGE_PATTERN = /^bytes=(\d*)-(\d*)$/

function parseByteRange(header, total) {
  if (total === 0) return null
  const match = RANGE_PATTERN.exec(header.trim())
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return null
  if (!rawStart) {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null
    return { start: Math.max(0, total - suffix), end: total - 1 }
  }
  const start = Number(rawStart)
  const end = rawEnd ? Math.min(Number(rawEnd), total - 1) : total - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= total || end < start) return null
  return { start, end }
}

export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") return env.ASSETS.fetch(request)
    const rangeHeader = request.headers.get("range")
    if (request.method === "HEAD" || !rangeHeader) {
      const assetResponse = await env.ASSETS.fetch(request)
      const headers = new Headers(assetResponse.headers)
      headers.set("Accept-Ranges", "bytes")
      return new Response(request.method === "HEAD" ? null : assetResponse.body, {
        status: assetResponse.status,
        headers,
      })
    }
    const assetResponse = await env.ASSETS.fetch(new Request(request.url, { method: "GET" }))
    if (!assetResponse.ok) return assetResponse
    const body = await assetResponse.arrayBuffer()
    const total = body.byteLength
    const range = parseByteRange(rangeHeader, total)
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes */${total}`,
        },
      })
    }
    const headers = new Headers(assetResponse.headers)
    headers.delete("Content-Encoding")
    headers.set("Accept-Ranges", "bytes")
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${total}`)
    headers.set("Content-Length", String(range.end - range.start + 1))
    return new Response(body.slice(range.start, range.end + 1), { status: 206, headers })
  },
}
