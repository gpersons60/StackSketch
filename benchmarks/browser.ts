import { Server } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { intervals, defaultPreviewMs } from "../src/preview.ts"
import { build, preview } from "vite"
import { chromium, firefox, webkit, type Browser, type Page } from "playwright-core"
import { attach } from "../rooms.ts"
import { option, round, save, trials, stats } from "./common.ts"
import type { Request, Update } from "../src/protocol.ts"

const compare = process.argv.includes("--compare")
const engines = process.env.ENGINE ? [process.env.ENGINE] : compare ? ["firefox", "chromium"] : ["chromium"]
const steps = option("STEPS", 120, true)
function observe(page: Page) {
  const counts = { sent: 0, received: 0 }
  const gaps: number[] = []
  let previous: number | undefined
  let commit: Extract<Update, { type: "drag.preview" | "drag.committed" | "drag.cancelled" }> | undefined
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/socket") return
    socket.on("framesent", ({ payload }) => {
      const m: Request = JSON.parse(payload.toString())
      if (m.type === "drag.preview") counts.sent++
    })
    socket.on("framereceived", ({ payload }) => {
      const m: Update = JSON.parse(payload.toString())
      if (m.type === "drag.preview") {
        const time = performance.now()
        if (previous !== undefined) gaps.push(time - previous)
        previous = time
        counts.received++
      }
      if (m.type === "drag.committed") commit = m
    })
  })
  return { counts, gaps, commit: () => commit }
}

async function trial(browser: Browser, url: string) {
  const pages = await Promise.all([browser.newPage(), browser.newPage()])
  try {
    const [actor, peer] = pages
    const outgoing = observe(actor),
      incoming = observe(peer)
    await Promise.all(
      pages.map(async (page) => {
        page.setDefaultTimeout(5000)
        await page.goto(url)
        await page.getByText("2 online").waitFor()
      }),
    )
    const counter = await actor.evaluateHandle(() => {
      let moves = 0
      document.addEventListener(
        "pointermove",
        (event) => {
          if (event.buttons === 1) moves++
        },
        true,
      )
      return () => moves
    })
    const box = await actor.locator(".box").boundingBox()
    if (!box) throw new Error("Missing initial component")
    const x = box.x + 35,
      y = box.y + 40
    await actor.mouse.move(x, y)
    await actor.mouse.down()
    await Promise.all(pages.map((page) => page.locator("aside").waitFor()))
    const initial = outgoing.counts.sent
    const start = performance.now()
    await actor.mouse.move(x + 240, y + 80, { steps })
    await actor.mouse.up()
    const seconds = (performance.now() - start) / 1000
    await Promise.all(pages.map((page) => page.locator("aside").waitFor({ state: "detached" })))
    const moves = await counter.evaluate((read) => read())
    const sent = outgoing.counts.sent,
      received = incoming.counts.received
    const drop = incoming.commit()
    const correct = !!drop && [drop, outgoing.commit()].every((m) => m?.id === drop.id && m.position.x === 240 && m.position.y === 80)
    return {
      seconds,
      gaps: incoming.gaps,
      moves,
      movesPerSec: round(moves / seconds),
      initial,
      sent,
      received,
      finalX: drop?.position.x,
      finalY: drop?.position.y,
      correct,
    }
  } finally {
    await Promise.all(pages.map((page) => page.close()))
  }
}

async function measure(browser: Browser, outDir: string, interval: number) {
  const server = await preview({ build: { outDir }, preview: { host: "127.0.0.1", port: 0, open: false } })
  if (!(server.httpServer instanceof Server)) throw new Error("Expected HTTP preview")
  const wss = attach(server.httpServer)
  try {
    const address = server.httpServer.address()
    if (!address || typeof address === "string") throw new Error("Missing preview address")
    const runs = [],
      samples: number[] = []
    let seconds = 0,
      moves = 0,
      sent = 0,
      initial = 0,
      received = 0
    for (let n = 0; n <= trials; n++) {
      const { gaps, ...r } = await trial(browser, "http://127.0.0.1:" + address.port + "/#" + crypto.randomUUID())
      if (!n) continue
      runs.push({ trial: n, interval, ...r, gap: stats(gaps) })
      for (const gap of gaps) samples.push(gap)
      seconds += r.seconds
      moves += r.moves
      sent += r.sent
      received += r.received
      initial += r.initial
    }
    const gap = stats(samples)
    return {
      runs,
      summary: {
        interval,
        seconds: round(seconds),
        moves,
        inputHz: round(moves / seconds),
        sent,
        received,
        initial,
        previewHz: round((sent - initial) / seconds),
        gapMean: gap.meanMs,
        gapP95: gap.p95Ms,
        correct: runs.every((r) => r.correct && r.moves && r.sent && r.sent === r.received),
      },
    }
  } finally {
    wss.close()
    await server.close()
  }
}

const temp = await mkdtemp(join(tmpdir(), "stacksketch-"))
try {
  const settings = compare ? intervals : [defaultPreviewMs]
  for (const ms of settings) {
    await build({ logLevel: "error", define: { __PREVIEW_MS__: String(ms) }, build: { outDir: join(temp, String(ms)) } })
  }
  for (const engine of engines) {
    const browserType = { chromium, firefox, webkit }[engine]
    if (!browserType) throw new Error("Choose chromium, firefox or webkit")
    const browser = await browserType.launch(engine === "chromium" && process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
    try {
      const runs = [],
        summary = []
      let baseline = 0
      for (const ms of settings) {
        const result = await measure(browser, join(temp, String(ms)), ms)
        runs.push(...result.runs)
        if (!baseline) baseline = result.summary.sent
        summary.push({ ...result.summary, reductionPct: round(100 * (1 - result.summary.sent / baseline)) })
        console.log(engine, ms, "ms completed")
      }
      console.table(summary)
      await save("browser-" + engine, { engine, version: browser.version(), steps, runs, summary })
      if (summary.some((r) => !r.correct)) process.exitCode = 1
    } finally {
      await browser.close()
    }
  }
} finally {
  await rm(temp, { recursive: true, force: true })
}
