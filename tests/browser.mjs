import { chromium, firefox, webkit } from "playwright-core"
import assert from "node:assert/strict"
const engine = process.env.ENGINE || "chromium"
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROME_PATH || "/usr/bin/chromium" } : {},
)
try {
  const room = crypto.randomUUID()
  async function open(id, simulateOutage = false) {
    const context = await browser.newContext()
    const page = await context.newPage()
    if (simulateOutage)
      await page.addInitScript(() => {
        window.WebSocket = class extends WebSocket {
          constructor(...args) {
            super(...args)
            if (new URL(this.url).pathname !== "/socket") return
            window.roomSocket = this
            this.addEventListener("open", () => {
              if (window.offline) this.close(4001)
            })
          }
        }
      })
    page.setDefaultTimeout(5000)
    page.on("pageerror", console.error)
    await page.goto((process.env.STACKSKETCH_URL || "http://127.0.0.1:5173") + "/#" + id)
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
      return (
        getComputedStyle(document.querySelector(".box")).visibility === "visible" && box.x === target && box.right <= innerWidth && box.left >= 0
      )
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
  const editor = (page) => page.getByRole("textbox", { name: "Component label" })
  const button = (page, name) => page.getByRole("button", { name, exact: true })
  async function remove(page, name) {
    await page.getByTitle(name, { exact: true }).click()
    await button(page, "Delete component").click()
    await button(page, "Confirm delete").click()
  }
  for (const kind of ["Database", "Client", "Queue"]) {
    await a.getByRole("button", { name: "+ " + kind }).click()
    await peer.getByText(kind, { exact: true }).waitFor()
    await editor(a).waitFor()
    assert.deepEqual(await editor(a).evaluate((el) => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [
      true,
      0,
      kind.length,
    ])
    assert.equal(await editor(peer).count(), 0)
    await editor(a).press("Escape")
  }
  assert.equal(await c.locator(".box").count(), 1)
  await remove(peer, "Database")
  await a.getByText("Database", { exact: true }).waitFor({ state: "detached" })
  await a.reload()
  await a.locator(".box").nth(2).waitFor()
  assert.equal(await a.locator(".box").count(), 3)
  async function switchAway(page, draft) {
    const tab = await page.context().newPage()
    await tab.bringToFront()
    // Headless engines can keep background pages focused.
    await editor(page).evaluate((input) => input.blur())
    await page.bringToFront()
    await tab.close()
    await editor(page).focus()
    assert.equal(await editor(page).inputValue(), draft)
  }
  await a.getByText("Server", { exact: true }).dblclick()
  await editor(a).fill("  Gateway  ")
  await switchAway(a, "  Gateway  ")
  await peer.getByText("Server", { exact: true }).dblclick()
  await editor(peer).fill("API")
  await editor(a).press("Enter")

  await peer.getByRole("alert").filter({ hasText: "Gateway" }).waitFor()
  assert.equal(await editor(peer).evaluate((el) => el.selectionStart), 3)
  await switchAway(peer, "API")
  await peer.locator("header b").click()
  await peer.getByRole("alert").filter({ hasText: "Gateway" }).waitFor()
  await a.getByText("Gateway", { exact: true }).dblclick()
  await editor(a).fill("New gateway")
  await editor(a).press("Enter")
  await peer.getByRole("alert").filter({ hasText: "New gateway" }).waitFor()
  assert.equal(await editor(peer).inputValue(), "API")
  await editor(peer).press("Enter")
  await a.getByText("API", { exact: true }).waitFor()
  await a.getByText("API", { exact: true }).dblclick()
  await editor(a).fill("   ")
  await editor(a).press("Enter")
  await a.getByRole("alert").waitFor()
  await editor(a).press("Escape")
  await a.getByText("API", { exact: true }).dblclick()
  await editor(a).fill("Routing")
  await a.locator("header b").click()
  await peer.getByText("Routing", { exact: true }).waitFor()
  await peer.reload()
  await peer.getByText("Routing", { exact: true }).dblclick()
  await editor(peer).fill("Discard this")
  await a.getByText("Routing", { exact: true }).dblclick()
  await editor(a).fill("Router")
  await editor(a).press("Enter")
  await peer.getByRole("alert").filter({ hasText: "Router" }).waitFor()
  await peer.locator("header b").click()
  await peer.getByRole("alert").filter({ hasText: "Router" }).waitFor()
  await editor(peer).press("Escape")
  await peer.getByText("Router", { exact: true }).dblclick()
  const long = "W".repeat(40)
  for (const colorScheme of ["light", "dark"]) {
    await peer.emulateMedia({ colorScheme })
    await editor(peer).fill("")
    await editor(peer).pressSequentially(long)
    assert.equal(await editor(peer).evaluate((input) => input.selectionStart), long.length)
    await peer.waitForFunction(() => {
      const input = document.querySelector(".label input")
      return input.scrollWidth > input.clientWidth && input.scrollLeft > 0
    })
    assert.deepEqual(
      await editor(peer).evaluate((input) => {
        const style = getComputedStyle(input)
        return [style.color, style.backgroundColor]
      }),
      ["rgb(23, 45, 44)", "rgb(255, 255, 255)"],
    )
  }
  await editor(peer).press("Enter")
  const saved = a.getByTitle(long, { exact: true })
  await saved.waitFor()
  assert.ok(
    await saved.evaluate(
      (el) => el.scrollHeight > el.clientHeight && el.clientHeight === 42 && getComputedStyle(el).textOverflow === "ellipsis",
    ),
  )
  await peer.getByTitle(long, { exact: true }).dblclick()
  await editor(peer).fill("Unfinished")
  await remove(a, long)
  await editor(peer).waitFor({ state: "detached" })
  await peer.getByRole("status").filter({ hasText: "was deleted" }).waitFor()
  assert.equal(await peer.locator(".box").count(), 2)
  const graph = await open(room + "graph")
  const watcher = await open(room + "graph")
  await graph.getByRole("button", { name: "+ Database" }).click()
  const card = (page, name) => page.locator(".box").filter({ hasText: name })
  await editor(graph).press("Escape")
  const source = card(graph, "Database")
  const target = card(graph, "Server")
  async function connect(from, to) {
    await button(graph, "Connect").click()
    await from.click()
    await to.click()
    await button(graph, "Create").click()
  }
  await button(graph, "Connect").click()
  await source.click()
  await graph.locator(".chosen").waitFor()
  await target.click()
  await button(graph, "Swap direction").click()
  assert.equal(await graph.locator(".direction b").first().innerText(), "Server")
  await graph.keyboard.press("Escape")
  assert.equal(await graph.locator(".connect-form").count(), 0)
  assert.equal(await watcher.locator(".react-flow__edge-path").count(), 0)
  await connect(source, target)
  const line = (page) => page.locator(".react-flow__edge-path").first()
  await line(watcher).waitFor()
  assert.ok(await line(graph).getAttribute("marker-end"))
  async function aligned(page) {
    await page.waitForFunction(() => {
      const path = document.querySelector(".react-flow__edge-path")
      const start = path.getPointAtLength(0).matrixTransform(path.getScreenCTM())
      const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM())
      const near = (p, el) => {
        const r = el.getBoundingClientRect()
        return (
          p.x >= r.left - 2 &&
          p.x <= r.right + 2 &&
          p.y >= r.top - 2 &&
          p.y <= r.bottom + 2 &&
          Math.min(Math.abs(p.x - r.left), Math.abs(p.x - r.right), Math.abs(p.y - r.top), Math.abs(p.y - r.bottom)) < 2
        )
      }
      const [server, db] = document.querySelectorAll(".box")
      return near(start, db) && near(end, server)
    })
  }
  await aligned(graph)
  const box = await card(graph, "Server").boundingBox()
  await graph.mouse.move(box.x + 35, box.y + 35)
  await graph.mouse.down()
  await graph.mouse.move(box.x + 235, box.y + 115, { steps: 8 })
  await watcher.waitForSelector("aside")
  await watcher.waitForFunction(() => document.querySelector(".box").getBoundingClientRect().x > 700)
  await aligned(watcher)
  await graph.mouse.up()
  await graph.locator(".react-flow__controls-zoomin").click()
  await graph.waitForFunction(() => document.querySelector(".box").getBoundingClientRect().width > 250)
  const beforePan = await source.boundingBox()
  await graph.mouse.move(300, 550)
  await graph.mouse.down()
  await graph.mouse.move(250, 510, { steps: 6 })
  await graph.mouse.up()
  assert.ok((await source.boundingBox()).x < beforePan.x - 30)
  await aligned(graph)
  const hit = (page) => page.locator(".react-flow__edge-interaction").first()
  await hit(graph).dblclick()
  const input = (page) => page.getByRole("textbox", { name: "Connection label" })
  await input(graph).fill("HTTP")
  await hit(watcher).dblclick()
  await input(watcher).fill("SQL")
  await input(graph).press("Enter")
  await graph.getByTitle("HTTP", { exact: true }).waitFor()
  await watcher.getByRole("alert").filter({ hasText: "HTTP" }).waitFor()
  assert.equal(await input(watcher).inputValue(), "SQL")
  await watcher.locator("header b").click()
  await input(watcher).press("Enter")
  await graph.getByTitle("SQL", { exact: true }).dblclick()
  await input(graph).fill("")
  await input(graph).press("Enter")
  await watcher.getByTitle("SQL", { exact: true }).waitFor({ state: "detached" })
  await hit(graph).click()
  await graph.keyboard.press("Backspace")
  await button(graph, "Cancel").click()
  assert.equal(await line(graph).count(), 1)
  await graph.keyboard.press("Delete")
  await button(graph, "Confirm delete").click()
  await line(watcher).waitFor({ state: "detached" })
  assert.equal(await watcher.locator(".box").count(), 2)
  await connect(source, target)
  await hit(graph).click()
  await graph.getByRole("button", { name: "Delete connection" }).click()
  await button(graph, "Confirm delete").click()
  await line(graph).waitFor({ state: "detached" })
  await connect(source, target)
  await watcher.getByTitle("Database", { exact: true }).click()
  await button(watcher, "Delete component").click()
  await watcher.getByText(/removes 1 connection/).waitFor()
  await button(graph, "Connect").click()
  await target.click()
  await source.click()
  const optional = graph.getByRole("textbox", { name: "Optional connection label" })
  await optional.fill(" REST ")
  await optional.press("Enter")
  await watcher.getByTitle("REST", { exact: true }).waitFor()
  await watcher.getByText(/removes 2 connections/).waitFor()
  await button(watcher, "Cancel").click()
  await watcher.reload()
  await watcher.locator(".react-flow__edge-path").nth(1).waitFor()
  await button(graph, "Connect").click()
  await source.click()
  await remove(watcher, "Database")
  await graph.getByRole("status").filter({ hasText: "deleted" }).waitFor()
  assert.equal(await graph.locator(".connect-form").count(), 0)
  await line(watcher).waitFor({ state: "detached" })
  await line(graph).waitFor({ state: "detached" })
  const returning = await open(room + "recovery", true)
  const online = await open(room + "recovery")
  await returning.getByText("2 online").waitFor()
  await returning.getByTitle("Server", { exact: true }).dblclick()
  await editor(returning).fill("My draft")
  await returning.evaluate(() => {
    window.offline = true
    window.roomSocket.close(4001)
  })
  await returning.getByText("Reconnecting…").waitFor()
  await online.getByText("1 online").waitFor()
  assert.ok(await button(returning, "+ Database").isDisabled())
  assert.equal(await editor(returning).isEditable(), false)
  await online.getByTitle("Server", { exact: true }).dblclick()
  await editor(online).fill("Remote")
  await editor(online).press("Enter")
  await online.getByTitle("Remote", { exact: true }).waitFor()
  await button(online, "+ Database").click()
  await editor(online).press("Escape")
  await returning.evaluate(() => {
    window.offline = false
  })
  await returning.getByText("2 online").waitFor({ timeout: 10000 })
  await returning.getByTitle("Database", { exact: true }).waitFor()
  await returning.getByRole("alert").filter({ hasText: "Remote" }).waitFor()
  assert.equal(await editor(returning).inputValue(), "My draft")
  await editor(returning).press("Escape")
  await returning.getByTitle("Remote", { exact: true }).waitFor()
  await button(returning, "+ Queue").click()
  await online.getByTitle("Queue", { exact: true }).waitFor()
  console.log("Workspace, connection and recovery checks passed")
} finally {
  await browser.close()
}
