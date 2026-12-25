import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once, on } from "node:events"
import { WebSocket } from "ws"
import { attach } from "../rooms.ts"
import type { Request } from "../src/protocol.ts"

async function setup(t: import("node:test").TestContext, lease = 15000) {
  const server = createServer()
  const wss = attach(server, {lease})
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
    connections: [],
    deletionVersion: 0,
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
  a.send({ type: "component.delete", expectedCount: 0, node: db })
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
  b.send({ type: "component.delete", expectedCount: 0, node: server })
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
  a.send({ type: "component.delete", expectedCount: 0, node })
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
  b.send({ type: "component.delete", expectedCount: 0, node })
  assert.equal((await b.next()).type, "component.deleted")
  b.send({ ...rename, expectedRevision: 1, label: "Late" })
  b.send({ type: "component.create", kind: "Queue", position: { x: 0, y: 0 } })
  assert.equal((await b.next()).type, "component.created")
  assert.deepEqual(
    (await join("editing")).snapshot.components.map((c: { kind: string }) => c.kind),
    ["Queue"],
  )
})

test("room-local directed pairs, concurrent creation, revisions and cascading deletion", { timeout: 5000 }, async (t) => {
  const join = await setup(t)
  const a = await join("graph"),
    b = await join("graph"),
    other = await join("elsewhere")
  const source = a.snapshot.components[0].id
  a.send({ type: "component.create", kind: "Client", position: { x: 400, y: 0 } })
  const target = (await a.next()).component.id
  assert.equal((await b.next()).component.id, target)
  const create = { type: "connection.create", source, target, deletionVersion: 0 } as const
  a.send({ ...create, label: "x".repeat(41) })
  a.send({ ...create, target: source })
  a.send({ ...create, target: other.snapshot.components[0].id })
  a.send({ ...create, source: "missing" })
  a.send(create)
  b.send(create)
  const first = await a.next()
  assert.equal(first.type, "connection.created")
  assert.deepEqual(first, await b.next())
  const edge = first.connection
  assert.deepEqual(edge, { source, target, id: edge.id, label: "", labelRevision: 0 })
  assert.match(edge.id, /^[a-f0-9-]{36}$/)
  a.send(create)
  a.send({ ...create, source: target, target: source, label: " SQL " })
  const reverse = (await a.next()).connection
  assert.equal(reverse.source, target)
  assert.equal(reverse.label, "SQL")
  assert.equal((await b.next()).connection.id, reverse.id)
  assert.notEqual(edge.id, reverse.id)
  const rename = { type: "connection.rename", id: edge.id, label: " HTTP ", expectedRevision: 0 } as const
  a.send({ ...rename, label: "x".repeat(41) })
  assert.equal((await a.next()).reason, "invalid")
  a.send(rename)
  const accepted = await b.next()
  assert.deepEqual(accepted, { type: "connection.renamed", id: edge.id, label: "HTTP", labelRevision: 1, author: a.snapshot.self })
  assert.deepEqual(await a.next(), accepted)
  b.send({ ...rename, label: "REST" })
  assert.deepEqual(await b.next(), { type: "connection.renameRejected", id: edge.id, label: "HTTP", labelRevision: 1, reason: "conflict" })
  const recovered = await join("graph")
  assert.deepEqual(recovered.snapshot.connections, [{ ...edge, label: "HTTP", labelRevision: 1 }, reverse])
  b.send({ ...rename, label: "  ", expectedRevision: 1 })
  const cleared = await a.next()
  assert.equal(cleared.label, "")
  assert.equal(cleared.labelRevision, 2)
  a.send({ type: "connection.delete", id: edge.id })
  assert.deepEqual(await a.next(), { type: "connection.deleted", id: edge.id, deletionVersion: 1 })
  a.send({ ...rename, expectedRevision: 2 })
  a.send({ type: "connection.delete", id: edge.id })
  a.send(create)
  a.send({ type: "component.rename", node: target, label: "Still here", expectedRevision: 0 })
  assert.equal((await a.next()).label, "Still here")
  const remaining = await join("graph")
  assert.deepEqual(remaining.snapshot.connections, [reverse])
  assert.equal(remaining.snapshot.components.length, 2)
  a.send({ ...create, deletionVersion: remaining.snapshot.deletionVersion })
  const replacement = (await a.next()).connection
  assert.notEqual(replacement.id, edge.id)
  a.send({ type: "component.delete", expectedCount: 1, node: source })
  a.send({ type: "connection.rename", id: replacement.id, label: "Confirmed", expectedRevision: 0 })
  assert.equal((await a.next()).label, "Confirmed")
  a.send({ type: "component.delete", expectedCount: 2, node: source })
  assert.deepEqual(await a.next(), { type: "component.deleted", node: source })
  a.send(create)
  a.send({ ...rename, id: replacement.id })
  a.send({ type: "component.rename", node: target, label: "Alive", expectedRevision: 1 })
  assert.equal((await a.next()).label, "Alive")
  assert.deepEqual((await join("graph")).snapshot.connections, [])
  other.send({ type: "component.rename", node: other.snapshot.components[0].id, label: "Isolated", expectedRevision: 0 })
  assert.equal((await other.next()).label, "Isolated")
})

import { connectionGeometry, layoutConnections } from "../src/geometry.ts"
test("boundary intersections, reverse lanes, label alternatives and overlapping cards", () => {
  const a = { x: 0, y: 0 },
    b = { x: 700, y: 0 }
  const route = (from: typeof a, to: typeof a, paired = false) => connectionGeometry(from, to, paired, [a, b])
  assert.deepEqual(route(a, b).start, { x: 226, y: 44 })
  assert.deepEqual(route(a, b).end, { x: 700, y: 44 })
  assert.deepEqual(route(a, { x: 0, y: 300 }).start, { x: 113, y: 88 })
  assert.deepEqual(route(a, { x: 0, y: 300 }).end, { x: 113, y: 300 })
  assert.notEqual(route(a, b, true).start.y, route(b, a, true).end.y)
  assert.equal(route(a, { x: 300, y: 300 }).start.y, 88)
  assert.doesNotMatch(route(a, a).path, /NaN|Infinity/)
  assert.notDeepEqual(route(a, a).start, route(a, a).end)
  const blocked = connectionGeometry(a, b, false, [a, b, { x: 350, y: 0 }], 60)
  assert.deepEqual(blocked.label, { x: 463, y: -22 })
  const offset = connectionGeometry(a, b, false, [a, b, { x: 360, y: 0 }], 60)
  assert.equal(offset.label.x, 226 + 474 * 0.2)
})

test("vertical reverse labels stagger deterministically and return to the midpoint when clear", () => {
  const positions = new Map([
    ["a", { x: 0, y: 0 }],
    ["b", { x: 0, y: 320 }],
  ])
  const first = { id: "1", source: "a", target: "b", label: "HTTP", labelRevision: 0 }
  const second = { ...first, id: "2", source: "b", target: "a", label: "Response" }
  const layout = (links: (typeof first)[]) => layoutConnections(links, positions, new Set())
  const routes = layout([first, second])
  assert.deepEqual(layout([second, first]), routes)
  const a = routes.get("1")!.label,
    b = routes.get("2")!.label
  assert.equal(a.y, 204)
  assert.ok(Math.abs(a.y - b.y) >= 31)
  assert.equal(layout([{ ...first, label: "" }, second]).get("2")!.label.y, 204)
  assert.equal(layout([second]).get("2")!.label.y, 204)
  positions.set("b", { x: 0, y: 132 })
  const tight = layout([{ ...first, label: "A very long label" }, second])
  assert.ok(Math.abs(tight.get("1")!.label.x - tight.get("2")!.label.x) >= 125)
  positions.set("b", { x: 500, y: 0 })
  const horizontal = layout([first, second])
  assert.equal(horizontal.get("1")!.label.x, 363)
  assert.equal(horizontal.get("2")!.label.x, 363)
})

test("crossing labels avoid each other and skip obstructed alternatives", () => {
  const positions = new Map([
    ["a", { x: 500, y: 0 }],
    ["b", { x: 500, y: 600 }],
    ["c", { x: 0, y: 300 }],
    ["d", { x: 1000, y: 300 }],
    ["block", { x: 340, y: 300 }],
  ])
  const vertical = { id: "1", source: "a", target: "b", label: "HTTP", labelRevision: 0 }
  const horizontal = { ...vertical, id: "2", source: "c", target: "d" }
  const routes = layoutConnections([horizontal, vertical], positions, new Set())
  assert.deepEqual(routes.get("1")!.label, { x: 613, y: 344 })
  assert.deepEqual(routes.get("2")!.label, { x: 226 + 774 * 0.65, y: 344 })
})

test("returning participant recovers peer changes after an interrupted drag", { timeout: 5000 }, async (t) => {
  const join = await setup(t)
  const actor = await join("rejoin")
  const peer = await join("rejoin")
  const node = actor.snapshot.components[0].id
  actor.send({ type: "drag.start", node })
  const { active } = await peer.next()
  actor.send({ type: "drag.preview", node, id: active.id, position: { x: 200, y: 40 } })
  assert.equal((await peer.next()).type, "drag.preview")
  actor.ws.terminate()
  assert.equal((await peer.next()).type, "drag.cancelled")
  peer.send({ type: "component.create", kind: "Database", position: { x: 400, y: 0 } })
  const target = (await peer.next()).component.id
  peer.send({ type: "component.rename", node, label: "API", expectedRevision: 0 })
  assert.equal((await peer.next()).labelRevision, 1)
  peer.send({ type: "connection.create", source: node, target, deletionVersion: 0 })
  const edge = (await peer.next()).connection
  peer.send({ type: "connection.rename", id: edge.id, label: "SQL", expectedRevision: 0 })
  assert.equal((await peer.next()).labelRevision, 1)
  const { snapshot } = await join("rejoin")
  assert.notEqual(snapshot.self, actor.snapshot.self)
  assert.deepEqual(snapshot.components[0], { ...actor.snapshot.components[0], label: "API", labelRevision: 1 })
  assert.equal(snapshot.components[1].id, target)
  assert.deepEqual(snapshot.connections, [{ ...edge, label: "SQL", labelRevision: 1 }])
})
