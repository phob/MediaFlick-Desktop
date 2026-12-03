const DEMO = "https://demo.jellyfin.org/stable"
const MOVIES = { role: "link", name: "Movies" }
const LIBRARY_ROUTE = /^\/library\/[0-9a-f]+$/
const CARD_SELECTOR = 'article.signal-card a[aria-label^="Open details for "]'
const PREVIEW_LINK_SELECTOR = '.preview-panel a[aria-label^="Open details for "]'
const STEP_PX = 20
const STEP_MS = 10

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sidebarState = (ctx) => ctx.app.evaluate(`document.querySelector('[data-slot="sidebar"]')?.dataset.state ?? null`)

const readPreviewTitle = (ctx) =>
  ctx.app.evaluate(`(() => {
    const link = document.querySelector(${JSON.stringify(PREVIEW_LINK_SELECTOR)})
    if (!link) return null
    const label = link.getAttribute("aria-label") ?? ""
    return label.startsWith("Open details for ") ? label.slice("Open details for ".length) : label
  })()`)

const readGrid = (ctx) =>
  ctx.app.evaluate(`(() => {
    const rows = [...document.querySelectorAll(".virtual-card-row")]
      .map((row) => {
        const cards = [...row.querySelectorAll("article.signal-card")]
          .map((article) => {
            const link = article.querySelector('a[aria-label^="Open details for "]')
            const rect = article.getBoundingClientRect()
            const label = link?.getAttribute("aria-label") ?? ""
            return {
              name: label.startsWith("Open details for ") ? label.slice("Open details for ".length) : label,
              href: link?.getAttribute("href") ?? null,
              left: Math.round(rect.left),
              top: Math.round(rect.top),
              right: Math.round(rect.right),
              bottom: Math.round(rect.bottom),
              cx: Math.round(rect.left + rect.width / 2),
              cy: Math.round(rect.top + rect.height / 2),
            }
          })
          .filter((card) => card.right > card.left && card.bottom > card.top)
          .sort((a, b) => a.left - b.left)
        const top = cards[0]?.top ?? Math.round(row.getBoundingClientRect().top)
        return { top, cards }
      })
      .filter((row) => row.cards.length > 0)
      .sort((a, b) => a.top - b.top)
    const filtersButton = document.querySelector('button[aria-label^="Filters"]')
    const filtersRect = filtersButton?.getBoundingClientRect()
    const heading = document.querySelector("h1")
    const headingRect = heading?.getBoundingClientRect()
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rows,
      filters: filtersRect
        ? {
            cx: Math.round(filtersRect.left + filtersRect.width / 2),
            cy: Math.round(filtersRect.top + filtersRect.height / 2),
            right: Math.round(filtersRect.right),
            top: Math.round(filtersRect.top),
            bottom: Math.round(filtersRect.bottom),
          }
        : null,
      emptyHeader: headingRect
        ? {
            x: Math.round(window.innerWidth - 32),
            y: Math.round(Math.max(16, headingRect.top + headingRect.height / 2)),
          }
        : { x: Math.round(window.innerWidth - 32), y: 24 },
    }
  })()`)

const readPanelBox = (ctx) =>
  ctx.app.evaluate(`(() => {
    const panel = document.querySelector(".preview-panel")
    if (!panel) return null
    const rect = panel.getBoundingClientRect()
    return {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      right: Math.round(rect.right),
      bottom: Math.round(rect.bottom),
      cx: Math.round(rect.left + rect.width / 2),
      cy: Math.round(rect.top + rect.height / 2),
    }
  })()`)

async function moveTo(ctx, point) {
  await ctx.app.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: point.x,
    y: point.y,
    button: "none",
  })
  return point
}

async function stepMove(ctx, from, to, { stepPx = STEP_PX, stepMs = STEP_MS } = {}) {
  const distance = Math.hypot(to.x - from.x, to.y - from.y)
  const steps = Math.max(1, Math.ceil(distance / stepPx))
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps
    const x = Math.round(from.x + (to.x - from.x) * t)
    const y = Math.round(from.y + (to.y - from.y) * t)
    await ctx.app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" })
    await pause(stepMs)
  }
  return { x: to.x, y: to.y, steps }
}

export default async function previewDismissal(ctx) {
  const report = { mode: ctx.account ? "account" : "demo", checks: [], scenarios: {} }
  const expect = (condition, message) => {
    report.checks.push({ ok: Boolean(condition), message })
    ctx.step(`${condition ? "ok" : "FAILED"}: ${message}`)
  }

  let viewportOverridden = false
  await ctx.signIn({ server: DEMO, username: "demo" })
  await ctx.press(MOVIES)
  await ctx.until(async () => LIBRARY_ROUTE.test(await ctx.pathname()), "the Movies library")
  await ctx.until(async () => (await ctx.count({ css: CARD_SELECTOR })) >= 6, "Movies cards to render", 60000)
  await ctx.park()
  await ctx.until(async () => (await sidebarState(ctx)) === "collapsed", "the sidebar to collapse")

  try {
    let grid = await readGrid(ctx)
    if (grid.rows.length < 3 || grid.rows[0].cards.length < 3) {
      await ctx.app.send("Emulation.setDeviceMetricsOverride", {
        width: 840,
        height: 720,
        deviceScaleFactor: 1,
        mobile: false,
      })
      viewportOverridden = true
      await ctx.park()
      await ctx.until(async () => (await sidebarState(ctx)) === "collapsed", "the sidebar collapsed at 840x720")
      await ctx.until(async () => {
        grid = await readGrid(ctx)
        return grid.rows.length >= 3 && grid.rows[0].cards.length >= 3 && grid.rows[1].cards.length >= 2
      }, "at least 3 rows with 3 columns in the Movies grid", 15000)
    }

    report.viewport = grid.viewport
    report.rowCounts = grid.rows.map((row) => row.cards.length)
    expect(
      grid.rows.length >= 3 && grid.rows[0].cards.length >= 3 && grid.rows[1].cards.length >= 2,
      `grid has >= 3 rows (${grid.rows.length}) and >= 3 columns (${grid.rows[0].cards.length})`,
    )

    const middleCard = grid.rows[1].cards[1]
    const rowAboveCard = grid.rows[0].cards[1]
    const row0First = grid.rows[0].cards[0]
    const row0Second = grid.rows[0].cards[1]
    const row0Third = grid.rows[0].cards[2]
    const emptyHeader = grid.emptyHeader

    let pointer = await moveTo(ctx, emptyHeader)
    await ctx.until(async () => (await readPreviewTitle(ctx)) === null, "no preview panel open initially")

    pointer = await stepMove(ctx, pointer, { x: middleCard.cx, y: middleCard.cy })
    await ctx.until(async () => (await readPreviewTitle(ctx)) === middleCard.name, `middle-row preview for ${middleCard.name} to open`, 5000)
    const middlePanel = await readPanelBox(ctx)
    await ctx.screenshot("01-middle-row-open")

    pointer = await stepMove(ctx, pointer, { x: middlePanel.cx, y: middlePanel.top + 16 })
    const sweepAboveTarget = { x: rowAboveCard.cx, y: emptyHeader.y }
    const verticalMove = await stepMove(ctx, pointer, sweepAboveTarget)
    pointer = { x: verticalMove.x, y: verticalMove.y }

    const closedAfterVertical = await ctx.until(
      async () => (await readPreviewTitle(ctx)) === null,
      "middle-row preview to close after stepped upward sweep across row 0",
      1500,
    ).then(() => true, () => false)
    await pause(700)
    const titleAfterVerticalWait = await readPreviewTitle(ctx)
    await ctx.screenshot("02-after-vertical-sweep")
    report.scenarios.verticalSweep = {
      card: middleCard.name,
      crossed: rowAboveCard.name,
      steps: verticalMove.steps,
      closed: closedAfterVertical,
      titleAfterWait: titleAfterVerticalWait,
    }
    expect(
      closedAfterVertical && titleAfterVerticalWait === null,
      `middle-row preview for ${middleCard.name} closes and stays closed after sweeping up across ${rowAboveCard.name} into the empty header (after wait: ${titleAfterVerticalWait})`,
    )

    pointer = await stepMove(ctx, pointer, { x: row0Second.cx, y: row0Second.cy })
    await ctx.until(async () => (await readPreviewTitle(ctx)) === row0Second.name, `row-0 preview for ${row0Second.name} to open`, 5000)
    const row0Panel = await readPanelBox(ctx)
    pointer = await stepMove(ctx, pointer, { x: row0Panel.right - 12, y: row0Panel.cy })
    const acrossRightTarget = {
      x: Math.max(row0Third.cx, Math.min(row0Third.right - 8, row0Panel.right + 20)),
      y: row0Third.cy,
    }
    const acrossRight = await stepMove(ctx, pointer, acrossRightTarget)
    const toEmptyRight = await stepMove(ctx, acrossRight, emptyHeader)
    pointer = { x: toEmptyRight.x, y: toEmptyRight.y }

    const closedAfterHorizontal = await ctx.until(
      async () => (await readPreviewTitle(ctx)) === null,
      "row-0 preview to close after sweeping horizontally across neighbor",
      1500,
    ).then(() => true, () => false)
    await pause(700)
    const titleAfterHorizontalWait = await readPreviewTitle(ctx)
    await ctx.screenshot("03-after-horizontal-sweep")
    report.scenarios.horizontalSweep = {
      card: row0Second.name,
      crossed: row0Third.name,
      steps: acrossRight.steps + toEmptyRight.steps,
      closed: closedAfterHorizontal,
      titleAfterWait: titleAfterHorizontalWait,
    }
    expect(
      closedAfterHorizontal && titleAfterHorizontalWait === null,
      `row-0 preview for ${row0Second.name} closes and stays closed after horizontal sweep across ${row0Third.name} (after wait: ${titleAfterHorizontalWait})`,
    )

    pointer = await stepMove(ctx, pointer, { x: middleCard.cx, y: middleCard.cy })
    await ctx.until(async () => (await readPreviewTitle(ctx)) === middleCard.name, `middle-row preview for ${middleCard.name} to reopen before outside click`, 5000)
    const clickTarget = grid.filters ? { x: grid.filters.cx, y: grid.filters.cy } : emptyHeader
    await ctx.app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: clickTarget.x, y: clickTarget.y, button: "none" })
    await ctx.app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: clickTarget.x, y: clickTarget.y, button: "left", clickCount: 1 })
    const titleRightAfterPointerDown = await readPreviewTitle(ctx)
    await ctx.app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: clickTarget.x, y: clickTarget.y, button: "left", clickCount: 1 })
    pointer = clickTarget
    await ctx.screenshot("04-after-outside-click")
    if ((await ctx.count({ role: "menu" })) > 0) {
      await ctx.key("Escape")
      await ctx.until(async () => (await ctx.count({ role: "menu" })) === 0, "Filters menu to close", 3000)
    }
    report.scenarios.outsideClick = {
      card: middleCard.name,
      target: grid.filters ? "Filters button" : "empty header",
      titleRightAfterPointerDown,
    }
    expect(
      titleRightAfterPointerDown === null,
      `outside pointerdown on ${report.scenarios.outsideClick.target} dismisses ${middleCard.name}'s preview immediately (got: ${titleRightAfterPointerDown})`,
    )

    pointer = await stepMove(ctx, pointer, emptyHeader)
    await ctx.until(async () => (await readPreviewTitle(ctx)) === null, "no preview panel open before transition test")
    pointer = await stepMove(ctx, pointer, { x: row0First.cx, y: row0First.cy })
    await ctx.until(async () => (await readPreviewTitle(ctx)) === row0First.name, `preview for ${row0First.name} to open`, 5000)
    pointer = await stepMove(ctx, pointer, { x: row0Third.cx, y: row0Third.cy })
    const switchedToSecond = await ctx.until(
      async () => (await readPreviewTitle(ctx)) === row0Third.name,
      `preview to switch from ${row0First.name} to ${row0Third.name}`,
      5000,
    ).then(() => true, () => false)
    const activeAfterSwitch = await readPreviewTitle(ctx)
    await ctx.screenshot("05-switched-to-card-b")
    report.scenarios.intentionalSwitch = {
      from: row0First.name,
      to: row0Third.name,
      switched: switchedToSecond,
      activeAfterSwitch,
    }
    expect(
      switchedToSecond && activeAfterSwitch === row0Third.name,
      `resting on ${row0Third.name} after ${row0First.name} switches the preview cleanly (active: ${activeAfterSwitch})`,
    )

    await stepMove(ctx, pointer, emptyHeader)
    await ctx.until(async () => (await readPreviewTitle(ctx)) === null, "final preview panel to close", 2000)
  } finally {
    if (viewportOverridden) {
      await ctx.app.send("Emulation.clearDeviceMetricsOverride").catch(() => null)
    }
    ctx.writeEvidence("preview-dismissal.json", report)
  }

  const failed = report.checks.filter((check) => !check.ok)
  if (failed.length) {
    throw new Error(`${failed.length} check(s) failed:\n${failed.map((check) => check.message).join("\n")}`)
  }
}
