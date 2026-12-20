import { chromium, firefox, webkit } from "playwright-core"
import assert from "node:assert/strict"
const engine = process.env.ENGINE || "chromium"
const browser = await { chromium, firefox, webkit }[engine].launch(engine === "chromium" ? { executablePath: process.env.CHROME_PATH || "/usr/bin/chromium" } : {})
try {
  const room = crypto.randomUUID()
  async function open(id) {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    page.on("pageerror", console.error)
    await page.goto("http://127.0.0.1:5173/#" + id)
    await page.waitForSelector(".on", { timeout: 8000 })
    return page
  }
  const a = await open(room),
    b = await open(room),
    c = await open(room + "c")
  await a.getByText("2 online").waitFor()
  assert.equal(await c.locator(".on").innerText(), "1 online")
  const pos = async (p) => (await p.locator(".box").boundingBox()).x
  const original = await pos(c)
  for (const page of [a, b]) {
    await page.setViewportSize({ width: 640, height: 760 })
    await page.waitForFunction(() => {
      const box = document.querySelector(".box").getBoundingClientRect()
      return Math.abs(box.x + box.width / 2 - innerWidth / 2) < 1
    })
  }
  const x = await pos(a)
  async function drag(p, dx) {
    const box = await p.locator(".box").boundingBox()
    await p.mouse.move(box.x + 50, box.y + 40)
    await p.mouse.down()
    await p.locator("aside").waitFor({ state: "visible" })
    await p.mouse.move(box.x + 50 + dx, box.y + 40, { steps: 8 })
  }
  await drag(a, 100)
  await b.waitForSelector("aside")
  for (const page of [a, b]) {
    await page.waitForFunction((target) => {
      const box = document.querySelector(".box").getBoundingClientRect()
      return getComputedStyle(document.querySelector(".box")).visibility === "visible" && box.x === target && box.right <= innerWidth && box.left >= 0
    }, x + 100)
  }
  await a.mouse.up()
  await b.waitForSelector("aside", { state: "hidden" })
  assert.equal(await pos(b), x + 100)
  assert.equal(await pos(c), original)
  await drag(b, -70)
  await a.waitForSelector("aside")
  await b.close()
  await a.waitForSelector("aside", { state: "hidden" })
  assert.equal(await pos(a), x + 100)
  await a.reload()
  await a.waitForSelector(".on")
  assert.equal(await pos(a), x + 100)
  const peer = await open(room)
  for (const kind of ["Database", "Client", "Queue"]) {
    await a.getByRole("button", { name: "+ " + kind }).click()
    await peer.getByText(kind, { exact: true }).waitFor()
  }
  assert.equal(await c.locator(".box").count(), 1)
  await peer.getByRole("button", { name: "Delete Database" }).click()
  await a.getByText("Database", { exact: true }).waitFor({ state: "detached" })
  await a.reload()
  await a.locator(".box").nth(2).waitFor()
  assert.equal(await a.locator(".box").count(), 3)
  console.log("Three-tab checks passed")
} finally {
  await browser.close()
}
