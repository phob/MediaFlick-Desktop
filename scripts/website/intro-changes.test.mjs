import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, before, beforeEach, describe, it } from "node:test"
import { introFingerprints } from "./intro-changes.mjs"

const PAGE = `<script src="/intro/gate.js?v=1"></script>
<p class="intro-line">You want to watch one movie.</p>
<h2>Skip intros</h2>
<img src="/media/home.webp?v=1" />
`

describe("introFingerprints", () => {
  let root
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, stdio: "ignore" })
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  const changed = () => {
    const { current, main } = introFingerprints(root)
    assert.ok(main)
    return current !== main
  }

  before(() => {
    root = mkdtempSync(path.join(tmpdir(), "mediaflick-intro-changes-"))
    git("init", "-q")
    write("website/public/index.html", PAGE)
    for (const file of ["intro/intro.js", "intro/media/wall.webp", "media/intro.webm", "media/home.webp", "site.js", "styles.css", "companion/index.html"]) write(`website/public/${file}`, "original")
    git("add", ".")
    git("commit", "-qm", "base")
    git("update-ref", "refs/remotes/origin/main", "HEAD")
  })
  beforeEach(() => {
    git("reset", "-q", "--hard", "origin/main")
    git("clean", "-qfd")
  })
  after(() => rmSync(root, { recursive: true, force: true }))

  it("ignores page text, page images and the Companion guide", () => {
    write("website/public/index.html", PAGE.replace("Skip intros", "Skip every intro").replace("home.webp?v=1", "home.webp?v=2"))
    write("website/public/media/home.webp", "new")
    write("website/public/media/added.webp", "new")
    write("website/public/companion/index.html", "new")
    assert.equal(changed(), false)
  })

  for (const file of ["intro/intro.js", "intro/media/wall.webp", "intro/added.js", "media/intro.webm", "site.js", "styles.css"]) {
    it(`notices a change to ${file}`, () => {
      write(`website/public/${file}`, "new")
      assert.equal(changed(), true)
    })
  }

  it("notices the intro's own text, also once committed", () => {
    write("website/public/index.html", PAGE.replace("one movie", "two movies"))
    assert.equal(changed(), true)
    git("commit", "-qam", "edit")
    assert.equal(changed(), true)
  })

  it("notices a deleted intro file", () => {
    rmSync(path.join(root, "website/public/intro/intro.js"))
    assert.equal(changed(), true)
  })

  it("knows no main without origin/main", () => {
    git("update-ref", "-d", "refs/remotes/origin/main")
    try {
      assert.equal(introFingerprints(root).main, null)
    } finally {
      git("update-ref", "refs/remotes/origin/main", "HEAD")
    }
  })
})
