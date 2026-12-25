import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { once, on } from "node:events"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { WebSocket } from "ws"
import { productionServer } from "../production.ts"
import { limits } from "../rooms.ts"

async function start(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "stack-test-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, "assets"))
  mkdirSync(join(dir, ".vite"))
  const file = "assets/index-abcd1234.js",
    css = "assets/index-abcd1234.css"
  writeFileSync(join(dir, ".vite/manifest.json"), JSON.stringify({ "index.html": { file, css: [css] } }))
  for (const path of [file, css, "index.html", "assets/unlisted.js"]) writeFileSync(join(dir, path), path)
  const { server, shutdown } = productionServer(pathToFileURL(dir + "/"))
  t.after(shutdown)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const addr = server.address()
  assert(addr && typeof addr === "object")
  const host = "127.0.0.1:" + addr.port
  return { url: "http://" + host, ws: "ws://" + host + "/socket", origin: "https://" + host, shutdown }
}

test("production serves only the entry page, manifest assets and readiness", async (t) => {
  const { url } = await start(t)
  const health = await fetch(url + "/health")
  assert.equal(health.status, 200)
  assert.equal(await health.text(), "ok")
  for (const [path, mime, cache] of [
    ["/", "text/html", "no-cache"],
    ["/index.html", "text/html", "no-cache"],
    ["/assets/index-abcd1234.js?v=1", "text/javascript", "immutable"],
    ["/assets/index-abcd1234.css", "text/css", "immutable"],
  ]) {
    const response = await fetch(url + path)
    assert.equal(response.status, 200)
    assert.ok(response.headers.get("content-type")?.startsWith(mime))
    assert.ok(response.headers.get("cache-control")?.includes(cache))
    await response.text()
  }
  for (const path of [
    "/assets/unlisted.js",
    "/.vite/manifest.json",
    "/assets/missing.css",
    "/rooms.ts",
    "/src/main.tsx",
    "/assets/..%2fpackage.json",
    "/.env",
  ]) {
    assert.equal((await fetch(url + path)).status, 404)
  }
  assert.equal((await fetch(url + "/health", { method: "POST" })).status, 405)
})

test("production rejects missing and foreign origins, bounds components, closes sockets on shutdown", { timeout: 5000 }, async (t) => {
  const { ws, origin, shutdown } = await start(t)
  for (const bad of [undefined, "https://other.example"]) {
    const socket = new WebSocket(ws, { origin: bad })
    const [err] = await once(socket, "error")
    assert.match(err.message, /403/)
  }
  const socket = new WebSocket(ws, { origin })
  await once(socket, "open")
  const messages = on(socket, "message")
  const next = async () => JSON.parse((await messages.next()).value![0].toString())
  const send = (event: object) => socket.send(JSON.stringify(event))
  send({ type: "room.join", room: "capacity", name: "Test" })
  const initial = (await next()).components[0]
  for (let i = 0; i < limits.components; i++) send({ type: "component.create", kind: "Queue", position: { x: 300 * (i + 1), y: 0 } })
  for (let i = 1; i < limits.components; i++) assert.equal((await next()).type, "component.created")
  send({ type: "drag.start", node: initial.id })
  assert.equal((await next()).type, "drag.granted")
  const closed = once(socket, "close")
  shutdown()
  assert.equal((await closed)[0], 1001)
})
