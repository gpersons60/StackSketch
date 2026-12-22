import { Server } from "node:http"
import { preview } from "vite"
import { chromium, firefox, webkit, type Browser, type Page } from "playwright-core"
import { attach } from "../rooms.ts"
import { option, round, save, trials } from "./common.ts"
import type { Request, Update } from "../src/protocol.ts"

const engine = process.env.ENGINE ?? "chromium"
const steps = option("STEPS", 120, true)
const browserType = { chromium, firefox, webkit }[engine]
if (!browserType) throw new Error("Choose chromium, firefox or webkit")

function observe(page: Page) {
  const counts = { sent: 0, received: 0 }
  let commit: Extract<Update, { type: "drag.preview" | "drag.committed" | "drag.cancelled" }> | undefined
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/socket") return
    socket.on("framesent", ({ payload }) => {
      const m: Request = JSON.parse(payload.toString())
      if (m.type === "drag.preview") counts.sent++
    })
    socket.on("framereceived", ({ payload }) => {
      const m: Update = JSON.parse(payload.toString())
      if (m.type === "drag.preview") counts.received++
      if (m.type === "drag.committed") commit = m
    })
  })
  return { counts, commit: () => commit }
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
      seconds: round(seconds),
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

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } })
if (!(server.httpServer instanceof Server)) throw new Error("Expected HTTP preview")
const wss = attach(server.httpServer)
let browser: Browser | undefined
try {
  const address = server.httpServer.address()
  if (!address || typeof address === "string") throw new Error("Missing preview address")
  browser = await browserType.launch(engine === "chromium" && process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})
  const runs = []
  for (let n = 0; n <= trials; n++) {
    const result = await trial(browser, "http://127.0.0.1:" + address.port + "/#" + crypto.randomUUID())
    if (n) runs.push({ trial: n, ...result })
  }
  console.table(runs)
  await save("browser", { engine, version: browser.version(), steps, runs })
  if (runs.some((r) => !r.correct || !r.moves || !r.sent || r.sent !== r.received)) process.exitCode = 1
} finally {
  await browser?.close()
  wss.close()
  await server.close()
}
