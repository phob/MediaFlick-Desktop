import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"

const pendingFor = (ctx, userId) => (ctx.readConfig("pending-deletions.json")?.deletions ?? []).filter((entry) => entry.userId === userId)

const libraryDbPath = (ctx) => {
  const fromLog = [...ctx.appLog().matchAll(/library database ready path=(.+)/g)].at(-1)?.[1]?.trim()
  return fromLog || path.resolve(ctx.configFile("accounts.json"), "..", "..", "..", "data", "mediaflick-desktop", "library.db")
}

const seedQueuedStoppedRow = (dbPath, serverId, userId) => {
  const script = `
import sqlite3, sys
db, server_id, user_id = sys.argv[1], sys.argv[2], sys.argv[3]
con = sqlite3.connect(db, timeout=10.0)
con.execute(
    """INSERT INTO playstate_outbox (
           server_id, user_id, item_id, play_session_id, kind,
           position_ticks, is_paused, failed, play_method, device_id,
           payload_json, attempts, next_retry_at, revision, created_at, updated_at
       ) VALUES (?, ?, 'pending-del-item', 'pending-del-ps', 'stopped', 500000000, 0, 0, 'DirectPlay', 'dev-retry', '{"ItemId":"pending-del-item","PositionTicks":500000000,"Failed":false}', 0, 0, 0, 1, 1)""",
    (server_id, user_id),
)
con.commit()
print(con.execute("SELECT count(*) FROM playstate_outbox WHERE server_id = ? AND user_id = ?", (server_id, user_id)).fetchone()[0])
con.close()
`
  return Number(execFileSync("python3", ["-c", script, dbPath, serverId, userId], { encoding: "utf8" }).trim())
}

const countOutboxRows = (dbPath, serverId, userId) => {
  const script = `
import sqlite3, sys
db, server_id, user_id = sys.argv[1], sys.argv[2], sys.argv[3]
con = sqlite3.connect(db, timeout=10.0)
print(con.execute("SELECT count(*) FROM playstate_outbox WHERE server_id = ? AND user_id = ?", (server_id, user_id)).fetchone()[0])
con.close()
`
  return Number(execFileSync("python3", ["-c", script, dbPath, serverId, userId], { encoding: "utf8" }).trim())
}

export default async function accountDeletionRetry(ctx) {
  if (!ctx.account?.signedOut) throw new Error("account-deletion-retry requires --account SERVER --signed-out")

  const report = {}
  const playstateRequests = []
  const proxy = await ctx.proxy({
    upstream: ctx.account.server,
    answer: (url, method) => {
      if (method === "POST" && url.pathname.startsWith("/Sessions/Playing")) {
        playstateRequests.push({ method, path: url.pathname, at: new Date().toISOString() })
        return { status: 503, body: { error: "playstate blocked by account-deletion-retry" } }
      }
      return null
    },
  })

  await ctx.fill({ role: "textbox", name: "Server" }, proxy.url)
  const first = await ctx.signIn({})
  ctx.revokeAppSessionAfterRun()
  const firstToken = ctx.appSession()
  const userId = (await ctx.api("/api/status")).body.userId
  report.userId = userId

  const plant = ctx.configFile("accounts.json.bak")
  rmSync(plant, { recursive: true, force: true })
  mkdirSync(plant)
  writeFileSync(`${plant}/blocker`, "planted by account-deletion-retry")
  ctx.step("planted a directory at accounts.json.bak")

  await ctx.until(async () => {
    const status = (await ctx.api("/api/status")).body
    return status.bootstrap?.state === "ready" && !status.syncing && !status.syncProgress?.active
  }, "the first sync to finish", 180000)

  const beforePendingRelaunch = playstateRequests.length
  let dbPath = ""
  let serverId = ""
  try {
    await ctx.press({ role: "link", name: "Settings" })
    await ctx.press({ role: "link", name: "Application", within: { role: "navigation", name: "Settings navigation" } })
    await ctx.fill({ role: "textbox", name: "Type DELETE to confirm local account deletion" }, "DELETE")
    await ctx.press({ role: "button", name: "Delete local account data" })
    await ctx.press({ role: "button", name: "Delete local account data", within: { role: "alertdialog", name: "Delete local account data?" } })
    await ctx.find({ role: "link", name: "Back to sign in" }, { timeout: 20000 })
    ctx.step("the UI shows the app signed out after the failed deletion")
    const pendingEntries = pendingFor(ctx, userId)
    report.pendingAfterFailure = pendingEntries.length
    ctx.check(report.pendingAfterFailure === 1, "the failed deletion left its journal entry")
    const status = (await ctx.api("/api/status")).body
    report.statusAfterFailure = { authenticated: status.authenticated }
    ctx.check(status.authenticated === false, "/api/status reports the half-deleted account as signed out")
    await ctx.screenshot("01-after-failed-delete")

    serverId = pendingEntries[0].serverId
    dbPath = libraryDbPath(ctx)
    report.seededPendingOutboxRows = seedQueuedStoppedRow(dbPath, serverId, userId)
    if (report.seededPendingOutboxRows !== 1) {
      throw new Error(`expected 1 seeded playstate_outbox row, got ${report.seededPendingOutboxRows}`)
    }

    await ctx.relaunch()
    await ctx.sleep(2000)
    const relaunchedPendingStatus = (await ctx.api("/api/status")).body
    report.authenticatedWhileDeletionPending = relaunchedPendingStatus.authenticated
    ctx.check(relaunchedPendingStatus.authenticated === false, "relaunching while deletion is still pending keeps the session signed out")
    await ctx.find({ role: "textbox", name: "Server" }, { timeout: 20000 })
    report.pendingAfterBlockedRelaunch = pendingFor(ctx, userId).length
    ctx.check(report.pendingAfterBlockedRelaunch === 1, "the pending deletion stays queued while accounts.json.bak blocks cleanup")
    report.replayedOnPendingDeletionRelaunch = playstateRequests.length - beforePendingRelaunch
    ctx.check(report.replayedOnPendingDeletionRelaunch === 0, "startup with a pending deletion never replays queued playstate to Jellyfin")
  } finally {
    rmSync(plant, { recursive: true, force: true })
    ctx.step("removed the planted directory")
  }
  await firstToken.revoke()

  await ctx.fill({ role: "textbox", name: "Server" }, proxy.url)
  await ctx.signIn({})
  ctx.revokeAppSessionAfterRun()
  report.pendingAfterSignIn = pendingFor(ctx, userId).length
  ctx.check(report.pendingAfterSignIn === 0, "signing in again finished the pending deletion")
  await ctx.sleep(500)
  report.outboxRowsAfterDeletionFinished = countOutboxRows(dbPath, serverId, userId)
  report.replayedAfterFinishingDeletion = playstateRequests.length - beforePendingRelaunch
  const postCleanupFailures = []
  if (report.outboxRowsAfterDeletionFinished !== 0) {
    postCleanupFailures.push(`expected 0 playstate_outbox rows after finishing pending deletion, got ${report.outboxRowsAfterDeletionFinished}`)
  }
  if (report.replayedAfterFinishingDeletion !== 0) {
    postCleanupFailures.push(`expected 0 replayed playstate requests after finishing pending deletion, got ${report.replayedAfterFinishingDeletion}`)
  }
  ctx.check(
    postCleanupFailures.length === 0,
    postCleanupFailures.length === 0
      ? "finishing pending deletion purged the queued outbox row and sent zero playstate reports to Jellyfin"
      : postCleanupFailures.join("; "),
  )
  await ctx.screenshot("02-signed-in-again")

  await ctx.relaunch()
  await ctx.find({ role: "link", name: "Settings" }, { timeout: 60000 })
  const relaunched = (await ctx.api("/api/status")).body
  report.statusAfterRelaunch = { authenticated: relaunched.authenticated, userId: relaunched.userId }
  ctx.check(relaunched.authenticated === true && relaunched.userId === userId, "the relaunch keeps the new session")
  report.pendingAfterRelaunch = pendingFor(ctx, userId).length
  ctx.check(report.pendingAfterRelaunch === 0, "no deletion is pending after the relaunch")
  await ctx.screenshot("03-after-relaunch")
  ctx.writeEvidence("account-deletion-retry.json", { ...report, firstSignIn: first?.userName ?? null })
}
