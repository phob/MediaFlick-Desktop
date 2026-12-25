import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

const HTML = "website/public/index.html"
const INPUTS = [
  /^website\/public\/intro\//,
  /^website\/public\/media\/intro[.-]/,
  /^website\/public\/_headers$/,
  /^website\/public\/(?!noscript\.css$)[^/]+\.(js|css)$/,
  /^scripts\/website\/(cdp|check-browser|check-intro)\.mjs$/,
]
const INTRO_MARKUP = /\bintro-|\/intro|<script|rel="stylesheet"/

function fingerprint(blobs, html) {
  const inputs = blobs.filter(([file]) => INPUTS.some((input) => input.test(file))).map(([file, id]) => `${id} ${file}`).sort()
  const markup = html.split(/\r?\n/).filter((line) => INTRO_MARKUP.test(line))
  return createHash("sha256").update([...inputs, ...markup].join("\n")).digest("hex")
}

export function introFingerprints(root) {
  const git = (args, input) => execFileSync("git", args, { cwd: root, encoding: "utf8", input, maxBuffer: 1 << 26, stdio: ["pipe", "pipe", "ignore"] })
  const folders = ["website/public", "scripts/website"]
  const files = [...new Set(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...folders]).split("\0"))].filter((file) => file && existsSync(path.join(root, file)))
  const ids = git(["hash-object", "--stdin-paths"], files.join("\n")).trim().split("\n")
  const current = fingerprint(files.map((file, index) => [file, ids[index]]), readFileSync(path.join(root, HTML), "utf8"))
  try {
    const base = git(["merge-base", "HEAD", "origin/main"]).trim()
    const blobs = git(["ls-tree", "-r", "-z", base, "--", ...folders]).split("\0").filter(Boolean).map((entry) => {
      const [info, file] = entry.split("\t")
      return [file, info.split(" ")[2]]
    })
    return { current, main: fingerprint(blobs, git(["show", `${base}:${HTML}`])) }
  } catch {
    return { current, main: null }
  }
}
