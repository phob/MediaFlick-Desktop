import { spawn } from "node:child_process"
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import path from "node:path"
import { createInterface } from "node:readline"
import { resolveCargoTargetDir, waitForChild, withCargoLock } from "./cargo-lock.mjs"
import { formatBytes, pruneCefCache, readPinnedCefVersion } from "./prune-cef-cache.mjs"

const root = path.resolve(import.meta.dirname, "..")
const stageDir = path.join(root, "build")
const release = process.argv.includes("--release")
const runtimeLibrary = { linux: "libcef.so", win32: "libcef.dll" }[process.platform]

function linkOrCopyFile(source, target) {
  rmSync(target, { force: true })
  try {
    linkSync(source, target)
  } catch {
    copyFileSync(source, target)
  }
}

function linkOrCopyDir(sourceDir, targetDir) {
  rmSync(targetDir, { recursive: true, force: true })
  mkdirSync(targetDir, { recursive: true })
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, entry.name)
    const targetPath = path.join(targetDir, entry.name)
    if (entry.isDirectory()) {
      linkOrCopyDir(sourcePath, targetPath)
    } else if (entry.isFile()) {
      linkOrCopyFile(sourcePath, targetPath)
    }
  }
}

await withCargoLock(resolveCargoTargetDir(root), async () => {
  const cargo = spawn(
    "cargo",
    ["build", ...(release ? ["--release", "--locked"] : []), "--bin", "mediaflick-desktop", "--message-format=json-render-diagnostics"],
    { cwd: root, stdio: ["ignore", "pipe", "inherit"] },
  )
  const closed = waitForChild(cargo)

  let binary = { executable: "", filenames: [] }
  let cefLinkPaths = []
  for await (const line of createInterface({ input: cargo.stdout })) {
    const message = JSON.parse(line)
    if (message.reason === "compiler-artifact" && message.target.name === "mediaflick-desktop" && message.target.kind.includes("bin")) {
      binary = message
    } else if (message.reason === "build-script-executed" && message.package_id.includes("#cef-dll-sys@")) {
      cefLinkPaths = message.linked_paths.map((entry) => entry.replace(/^native=/, ""))
    }
  }
  const code = await closed
  if (code !== 0) {
    process.exitCode = code
    return
  }
  if (!binary.executable) throw new Error("cargo reported no mediaflick-desktop executable")

  mkdirSync(stageDir, { recursive: true })
  for (const file of binary.filenames) {
    const target = path.join(stageDir, path.basename(file))
    rmSync(target, { force: true })
    copyFileSync(file, target)
  }

  if (runtimeLibrary) {
    const cefDir = cefLinkPaths.find((dir) => existsSync(path.join(dir, runtimeLibrary)))
    if (!cefDir) {
      throw new Error(`cef-dll-sys reported no CEF directory containing ${runtimeLibrary} (link paths: ${cefLinkPaths.join(", ") || "none"})`)
    }
    for (const entry of readdirSync(cefDir, { withFileTypes: true })) {
      if (entry.isFile()) linkOrCopyFile(path.join(cefDir, entry.name), path.join(stageDir, entry.name))
    }
    linkOrCopyDir(path.join(cefDir, "locales"), path.join(stageDir, "locales"))
    console.log(`Staged ${path.basename(binary.executable)} and the CEF runtime from ${cefDir} in build/`)
  } else {
    console.log(`Staged ${path.basename(binary.executable)} in build/`)
  }

  try {
    const activeVersion = readPinnedCefVersion(root)
    const { removed, freedBytes } = pruneCefCache({ cefPath: process.env.CEF_PATH, activeVersion })
    if (removed.length > 0) {
      console.log(`Pruned ${removed.length} stale CEF cache ${removed.length === 1 ? "entry" : "entries"} (${formatBytes(freedBytes)}).`)
    }
  } catch (error) {
    console.warn(`Warning: failed to prune stale CEF cache entries: ${error.message}`)
  }
})
