import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once, on } from "node:events"
import { WebSocket } from "ws"
import { attach } from "../rooms.ts"
import type { Request } from "../src/protocol.ts"

async function setup(t: import("node:test").TestContext, lease = 15000) {
  const server = createServer()
  const wss = attach(server, lease)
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
    const messages = on(ws, "message")
    async function next() {
      for (;;) {
        const event = JSON.parse((await messages.next()).value![0].toString())
        if (event.type !== "room.people") return event
      }
    }
    send({ type: "room.join", room, name: "Test" })
    const snapshot = await next()
    return { ws, send, next, snapshot }
  }
  return join
}
test("competing grabs, room isolation, stale messages and recovery", { timeout: 5000 }, async (t) => {
  const join = await setup(t)
  const a = await join("shared"),
    b = await join("shared"),
    c = await join("other")
  let leaked = false
  c.ws.on("message", () => (leaked = true))
  const start = { type: "drag.start", node: a.snapshot.components[0].id } as const
  const broadcast = b.next()
  const messages: string[] = []
  b.ws.on("message", (buf) => messages.push(JSON.parse(buf.toString()).type))
  a.send(start)
  const { active } = await a.next()
  assert.equal((await broadcast).type, "drag.granted")
  b.send(start)
  assert.equal((await b.next()).type, "drag.denied")
  const drop = { type: "drag.end", node: start.node, id: active.id, position: { x: 40, y: 10 } } as const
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
  assert.equal(newcomer.snapshot.components[0].position.x, 9)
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
  client.receive({
    type: "room.snapshot",
    self: "a",
    people: [],
    components: [{ id: "s", kind: "Server", label: "Server", labelRevision: 0, position: { x: 0, y: 0 } }],
  })
  client.start("s")
  client.move("s", { x: 4, y: 7 }, true)
  assert.equal(events.length, 1)
  client.receive({ type: "drag.granted", node: "s", active: { id: "first", owner: "a", position: { x: 0, y: 0 } } })
  assert.deepEqual(events[1], { type: "drag.end", node: "s", id: "first", position: { x: 4, y: 7 } })
})

test("independent drags, busy deletion, isolated edits and snapshot recovery", { timeout: 5000 }, async (t) => {
  const join = await setup(t)
  const a = await join("one"),
    b = await join("one"),
    other = await join("two")
  let leaked = false
  other.ws.on("message", () => (leaked = true))
  const server = a.snapshot.components[0].id
  const origin = { x: 0, y: 0 }
  const both = async (event: Request, sender = a) => {
    const replies = Promise.all([a.next(), b.next()])
    sender.send(event)
    const [first, second] = await replies
    assert.deepEqual(first, second)
    return first
  }
  const created = await both({ type: "component.create", kind: "Database", position: origin })
  assert.equal(created.type, "component.created")
  const db = created.component.id
  assert.notEqual(db, server)
  assert.notDeepEqual(created.component.position, origin)
  const first = await both({ type: "drag.start", node: server })
  const second = await both({ type: "drag.start", node: db }, b)
  assert.equal(second.active.owner, b.snapshot.self)
  a.send({ type: "component.delete", node: db })
  assert.equal((await a.next()).type, "component.busy")
  const move = { type: "drag.preview", node: server, id: first.active.id, position: { x: 75, y: 50 } } as const
  a.send(move)
  assert.deepEqual(await b.next(), move)
  const observer = await join("one")
  const [s, d] = observer.snapshot.components
  assert.deepEqual(s.position, origin)
  assert.deepEqual(s.active.position, move.position)
  assert.deepEqual(d.active, second.active)
  const end = { type: "drag.end", node: db, id: second.active.id, position: { x: 400, y: 200 } } as const
  b.send(end)
  assert.equal((await observer.next()).type, "drag.committed")
  a.send({ ...move, type: "drag.end" })
  assert.equal((await observer.next()).node, server)
  b.send({ type: "component.delete", node: server })
  assert.deepEqual(await observer.next(), { type: "component.deleted", node: server })
  assert.deepEqual((await join("one")).snapshot.components, [
    { id: db, kind: "Database", label: "Database", labelRevision: 0, position: end.position },
  ])
  assert.equal(leaked, false)
})
test("idle drag expires and permits deletion", { timeout: 3000 }, async (t) => {
  const join = await setup(t, 80)
  const a = await join("lease")
  const node = a.snapshot.components[0].id
  a.send({ type: "drag.start", node })
  assert.equal((await a.next()).type, "drag.granted")
  assert.equal((await a.next()).type, "drag.cancelled")
  a.send({ type: "component.delete", node })
  assert.equal((await a.next()).type, "component.deleted")
  assert.deepEqual((await join("lease")).snapshot.components, [])
})

test("rename validation, conflict, room isolation and recovery after movement", { timeout: 5000 }, async (t) => {
  const join = await setup(t)
  const a = await join("labels"),
    b = await join("labels"),
    other = await join("isolated")
  let leaked = false
  other.ws.on("message", () => (leaked = true))
  const initial = a.snapshot.components[0]
  const node = initial.id
  assert.equal(initial.label, "Server")
  assert.equal(initial.labelRevision, 0)
  const rename = { type: "component.rename", node, label: " Server ", expectedRevision: 0 } as const
  a.send(rename)
  for (const label of ["   ", "x".repeat(41)]) {
    a.send({ ...rename, label })
    assert.deepEqual(await a.next(), { type: "component.renameRejected", node, label: "Server", labelRevision: 0, reason: "invalid" })
  }
  const label = "A".repeat(40)
  a.send({ ...rename, label: " " + label + " " })
  const accepted = { type: "component.renamed", node, label, labelRevision: 1, author: a.snapshot.self }
  assert.deepEqual(await a.next(), accepted)
  assert.deepEqual(await b.next(), accepted)
  b.send({ ...rename, label: "Draft" })
  assert.deepEqual(await b.next(), { type: "component.renameRejected", node, label, labelRevision: 1, reason: "conflict" })
  b.send({ ...rename, label: "Draft", expectedRevision: 1 })
  assert.deepEqual(await a.next(), { ...accepted, label: "Draft", labelRevision: 2, author: b.snapshot.self })
  a.send({ type: "drag.start", node })
  const grant = await a.next()
  const position = { x: 100, y: 50 }
  a.send({ type: "drag.end", node, id: grant.active.id, position })
  assert.equal((await a.next()).type, "drag.committed")
  a.ws.close()
  await once(a.ws, "close")
  assert.deepEqual((await join("labels")).snapshot.components, [{ ...initial, label: "Draft", labelRevision: 2, position }])
  assert.equal(leaked, false)
})

test("rename during drag and delayed rename after deletion", { timeout: 5000 }, async (t) => {
  const join = await setup(t)
  const a = await join("editing"),
    b = await join("editing")
  const node = a.snapshot.components[0].id
  a.send({ type: "drag.start", node })
  const { active } = await a.next()
  assert.equal((await b.next()).active.id, active.id)
  const rename = { type: "component.rename", node, label: "Gateway", expectedRevision: 0 } as const
  b.send(rename)
  assert.equal((await a.next()).labelRevision, 1)
  assert.equal((await b.next()).label, "Gateway")
  a.send({ type: "drag.end", node, id: active.id, position: { x: 25, y: 12 } })
  assert.equal((await b.next()).type, "drag.committed")
  const [saved] = (await join("editing")).snapshot.components
  assert.equal(saved.labelRevision, 1)
  assert.equal(saved.label, "Gateway")
  assert.equal(saved.position.x, 25)
  b.send({ type: "component.delete", node })
  assert.equal((await b.next()).type, "component.deleted")
  b.send({ ...rename, expectedRevision: 1, label: "Late" })
  b.send({ type: "component.create", kind: "Queue", position: { x: 0, y: 0 } })
  assert.equal((await b.next()).type, "component.created")
  assert.deepEqual(
    (await join("editing")).snapshot.components.map((c: { kind: string }) => c.kind),
    ["Queue"],
  )
})
