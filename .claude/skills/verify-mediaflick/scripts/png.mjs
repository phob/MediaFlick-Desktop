import { readFileSync } from "node:fs"
import { inflateSync } from "node:zlib"

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

export function decodePng(filePath) {
  const buffer = readFileSync(filePath)
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const chunks = []
  let offset = 8
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString("ascii", offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === "IHDR") {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === "IDAT") {
      chunks.push(data)
    } else if (type === "IEND") {
      break
    }
    offset += 12 + length
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType}`)
  }
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const raw = inflateSync(Buffer.concat(chunks))
  const pixels = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const srcRow = y * (stride + 1) + 1
    const dstRow = y * stride
    for (let x = 0; x < stride; x++) {
      const value = raw[srcRow + x]
      const a = x >= bpp ? pixels[dstRow + x - bpp] : 0
      const b = y > 0 ? pixels[dstRow - stride + x] : 0
      const c = x >= bpp && y > 0 ? pixels[dstRow - stride + x - bpp] : 0
      let decoded = value
      if (filter === 1) decoded = (value + a) & 255
      else if (filter === 2) decoded = (value + b) & 255
      else if (filter === 3) decoded = (value + ((a + b) >> 1)) & 255
      else if (filter === 4) decoded = (value + paeth(a, b, c)) & 255
      pixels[dstRow + x] = decoded
    }
  }
  return {
    width,
    height,
    rgbAt(x, y) {
      const cx = Math.max(0, Math.min(width - 1, Math.round(x)))
      const cy = Math.max(0, Math.min(height - 1, Math.round(y)))
      const index = cy * stride + cx * bpp
      return { r: pixels[index], g: pixels[index + 1], b: pixels[index + 2] }
    },
  }
}
