import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { WebSocket } from "ws"
import { attach } from "../rooms.ts"
import type { Request } from "../src/protocol.ts"

test("competing grabs, room isolation, stale messages and recovery", { timeout: 5000 }, async (t) => {
  const server = createServer()
  const wss = attach(server)
  t.after(() => {
    for (const c of wss.clients) c.terminate()
    wss.close()
    server.close()
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const addr = server.address()
  assert(addr && typeof addr === "object")
  const url = "ws://127.0.0.1:" + addr.port + "/socket"
  async function join(room: string) {
    const ws = new WebSocket(url)
    await once(ws, "open")
    const send = (event: Request) => ws.send(JSON.stringify(event))
    const next = async () => JSON.parse((await once(ws, "message"))[0].toString())
    send({ type: "room.join", room, name: "Test" })
    const snapshot = await next()
    return { ws, send, next, snapshot }
  }
  const a = await join("shared"),
    b = await join("shared"),
    c = await join("other")
  let leaked = false
  c.ws.on("message", () => (leaked = true))
  const start = { type: "drag.start", node: "server" } as const
  const denied = once(b.ws, "message")
  const messages: string[] = []
  b.ws.on("message", (buf) => messages.push(JSON.parse(buf.toString()).type))
  a.send(start)
  const { active } = await a.next()
  await denied
  b.send(start)
  assert.equal((await b.next()).type, "drag.denied")
  const drop = { type: "drag.end", id: active.id, position: { x: 40, y: 10 } } as const
  b.send(drop)
  a.send({ ...drop, type: "drag.preview" })
  assert.equal((await b.next()).type, "drag.preview")
  a.ws.terminate()
  const cancelled = await b.next()
  assert.equal(cancelled.type, "drag.cancelled")
  assert.deepEqual(cancelled.position, { x: 0, y: 0 })
  b.send(start)
  const grant = await b.next()
  b.send(drop)
  b.send({ ...drop, id: grant.active.id, position: { x: 9, y: 5 } })
  assert.equal((await b.next()).position.x, 9)
  const newcomer = await join("shared")
  assert.equal(newcomer.snapshot.position.x, 9)
  assert.equal(leaked, false)
  assert.equal(messages.filter((type) => type === "drag.committed").length, 1)
})

import { Session } from "../src/session.ts"
test("a quick drop waits for ownership and keeps its final position", () => {
  const events: Request[] = []
  class LocalSession extends Session {
    connect() {}
    send(event: Request) {
      events.push(event)
    }
  }
  const client = new LocalSession("room", "Guest", () => {})
  client.receive({ type: "room.snapshot", self: "a", people: [], position: { x: 0, y: 0 } })
  client.start()
  client.move({ x: 4, y: 7 }, true)
  assert.equal(events.length, 1)
  client.receive({ type: "drag.granted", active: { id: "first", owner: "a", position: { x: 0, y: 0 } } })
  assert.deepEqual(events[1], { type: "drag.end", id: "first", position: { x: 4, y: 7 } })
})
