import { chromium, firefox, webkit } from "playwright-core"
import assert from "node:assert/strict"
const engine = process.env.ENGINE || "chromium"
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROME_PATH || "/usr/bin/chromium" } : {},
)
try {
  const room = crypto.randomUUID()
  async function open(id) {
    const context = await browser.newContext()
    const page = await context.newPage()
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
  const editor = (page) => page.getByRole("textbox", { name: "Component label" })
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
  await peer.getByRole("button", { name: "Delete Gateway" }).waitFor()
  await editor(peer).press("Enter")
  await peer.getByRole("alert").filter({ hasText: "Gateway" }).waitFor()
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
  await peer.getByRole("button", { name: "Delete Router" }).waitFor()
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
  assert.ok(await saved.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"))
  await peer.getByTitle(long, { exact: true }).dblclick()
  await editor(peer).fill("Unfinished")
  await a.getByRole("button", { name: "Delete " + long }).click()
  await editor(peer).waitFor({ state: "detached" })
  await peer.getByRole("status").filter({ hasText: "was deleted" }).waitFor()
  assert.equal(await peer.locator(".box").count(), 2)
  console.log("Three-tab checks passed")
} finally {
  await browser.close()
}
