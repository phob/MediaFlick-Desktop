import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { defaultCefCacheDir, parsePinnedCefVersion, pruneCefCache } from "./prune-cef-cache.mjs"

function createTempCefCache() {
  return mkdtempSync(path.join(os.tmpdir(), "mediaflick-cef-prune-"))
}

test("parsePinnedCefVersion extracts the CEF version from cef-dll-sys", () => {
  const lockfile = [
    "[[package]]",
    'name = "cef"',
    'version = "158.1.1+158.0.7"',
    "",
    "[[package]]",
    'name = "cef-dll-sys"',
    'version = "158.1.1+158.0.7"',
  ].join("\n")

  assert.equal(parsePinnedCefVersion(lockfile), "158.0.7")
  assert.equal(parsePinnedCefVersion('name = "other"\nversion = "1.0.0"\n'), null)
})

test("defaultCefCacheDir matches Linux and Windows cache layouts", () => {
  assert.equal(
    defaultCefCacheDir("linux", { XDG_CACHE_HOME: "/tmp/xdg" }, "/home/user"),
    path.join("/tmp/xdg", "mediaflick", "cef"),
  )
  assert.equal(
    defaultCefCacheDir("linux", {}, "/home/user"),
    path.join("/home/user", ".cache", "mediaflick", "cef"),
  )
  assert.equal(
    defaultCefCacheDir("win32", { LOCALAPPDATA: "C:\\Users\\user\\AppData\\Local" }, "C:\\Users\\user"),
    path.join("C:\\Users\\user\\AppData\\Local", "MediaFlick", "cache", "cef"),
  )
})

test("pruneCefCache removes old versions, legacy dirs, and extracted archives while preserving active and unknown files", () => {
  const cacheDir = createTempCefCache()
  try {
    const activeExtracted = path.join(cacheDir, "158.0.7", "cef_linux_x86_64")
    mkdirSync(activeExtracted, { recursive: true })
    writeFileSync(path.join(activeExtracted, "archive.json"), '{"version":"158.0.7"}')
    writeFileSync(path.join(activeExtracted, "libcef.so"), "runtime")
    const activeArchive = path.join(cacheDir, "158.0.7", "cef_binary_158.0.7_linux64_minimal.tar.bz2")
    writeFileSync(activeArchive, "0123456789")

    const oldVersion = path.join(cacheDir, "156.0.31", "cef_linux_x86_64")
    mkdirSync(oldVersion, { recursive: true })
    writeFileSync(path.join(oldVersion, "libcef.so"), "old-runtime")

    const legacyDir = path.join(cacheDir, "linux-x86_64", "158.0.7", "cef_linux_x86_64")
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(path.join(legacyDir, "libcef.so"), "legacy")

    const unrelatedDir = path.join(cacheDir, "custom-notes")
    mkdirSync(unrelatedDir, { recursive: true })
    writeFileSync(path.join(unrelatedDir, "keep.txt"), "keep")

    const dry = pruneCefCache({ cefPath: cacheDir, activeVersion: "158.0.7", dryRun: true })
    assert.equal(dry.removed.length, 3)
    assert.ok(dry.freedBytes > 0)
    assert.ok(existsSync(activeArchive))
    assert.ok(existsSync(path.join(cacheDir, "156.0.31")))
    assert.ok(existsSync(path.join(cacheDir, "linux-x86_64")))

    const actual = pruneCefCache({ cefPath: cacheDir, activeVersion: "158.0.7" })
    assert.equal(actual.removed.length, 3)
    assert.equal(actual.freedBytes, dry.freedBytes)
    assert.ok(existsSync(path.join(activeExtracted, "libcef.so")))
    assert.ok(!existsSync(activeArchive))
    assert.ok(!existsSync(path.join(cacheDir, "156.0.31")))
    assert.ok(!existsSync(path.join(cacheDir, "linux-x86_64")))
    assert.ok(existsSync(path.join(unrelatedDir, "keep.txt")))
  } finally {
    rmSync(cacheDir, { recursive: true, force: true })
  }
})

test("pruneCefCache keeps active version archive when extraction is not complete", () => {
  const cacheDir = createTempCefCache()
  try {
    const activeDir = path.join(cacheDir, "158.0.7")
    mkdirSync(activeDir, { recursive: true })
    const activeArchive = path.join(activeDir, "cef_binary_158.0.7.tar.bz2")
    writeFileSync(activeArchive, "archive-bytes")

    const result = pruneCefCache({ cefPath: cacheDir, activeVersion: "158.0.7" })
    assert.equal(result.removed.length, 0)
    assert.ok(existsSync(activeArchive))
  } finally {
    rmSync(cacheDir, { recursive: true, force: true })
  }
})
