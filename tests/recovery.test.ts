import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { Session, retryDelay } from "../src/session.ts"
import type { Request, Update } from "../src/protocol.ts"

const snapshot: Extract<Update, { type: "room.snapshot" }> = {
  type: "room.snapshot",
  self: "me",
  people: [],
  deletionVersion: 0,
  components: ["a", "b"].map((id) => ({ id, kind: "Server", label: "Server", labelRevision: 0, position: { x: 1, y: 2 } })),
  connections: [{ id: "edge", source: "a", target: "b", label: "SQL", labelRevision: 0 }],
}

function setup(t: TestContext, origin = "http://localhost") {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.mock.method(Math, "random", () => 0.5)
  const sockets: Socket[] = []
  class Socket {
    static OPEN = 1
    readyState = 1
    sent: Request[] = []
    onopen: (() => void) | null = null
    onmessage: ((event: { data: string }) => void) | null = null
    onclose: ((event: { code: number }) => void) | null = null
    constructor(public url: string) {
      sockets.push(this)
    }
    send(data: string) {
      this.sent.push(JSON.parse(data))
    }
    receive(update: Update) {
      this.onmessage?.({ data: JSON.stringify(update) })
    }
    close() {
      this.readyState = 3
    }
    fail(code = 1006) {
      this.onclose?.({ code })
    }
  }
  const original = globalThis.WebSocket
  Object.defineProperty(globalThis, "location", { value: { origin }, configurable: true })
  globalThis.WebSocket = Socket as unknown as typeof WebSocket
  const client = new Session("room", "Guest", () => {})
  t.after(() => {
    client.dispose()
    globalThis.WebSocket = original
    Reflect.deleteProperty(globalThis, "location")
  })
  return { client, sockets, tick: (ms: number) => t.mock.timers.tick(ms) }
}

test("equal jitter stays within half and all of the capped exponential delay", () => {
  for (const [index, base] of [1000, 2000, 4000, 8000, 16000, 30000, 30000].entries()) {
    assert.equal(retryDelay(index, 0), base / 2)
    assert.equal(retryDelay(index, 1), base)
    assert.equal(retryDelay(index, 0.5), base * 0.75)
  }
  assert.equal(retryDelay(2000, 1), 30000)
})

test("one retry per failure, opening does not reset backoff, only a snapshot does", (t) => {
  const { client, sockets, tick } = setup(t)
  for (const [index, delay] of [750, 1500, 3000, 6000, 12000, 22500, 22500].entries()) {
    const socket = sockets[index]
    client.connect()
    socket.onopen!()
    assert.equal(client.online, false)
    const close = socket.onclose!
    close({ code: index === 0 ? 1013 : 1006 })
    close({ code: 1006 })
    client.connect()
    assert.equal(client.status, "reconnecting")
    tick(delay - 1)
    assert.equal(sockets.length, index + 1)
    tick(1)
    assert.equal(sockets.length, index + 2)
  }
  const latest = sockets.at(-1)!
  latest.onopen!()
  latest.receive(snapshot)
  assert.ok(client.online)
  tick(11000)
  assert.ok(client.online)
  latest.fail()
  tick(750)
  assert.equal(sockets.length, 9)
})

test("stalled handshake and missing snapshot expire, obsolete handlers cannot join or overwrite", (t) => {
  const { client, sockets, tick } = setup(t)
  const old = sockets[0]
  const open = old.onopen!,
    message = old.onmessage!,
    close = old.onclose!
  tick(10000)
  assert.equal(old.readyState, 3)
  tick(750)
  const waiting = sockets[1]
  waiting.onopen!()
  waiting.receive({ type: "component.created", component: snapshot.components[0], author: "other" })
  client.send({ type: "component.create", kind: "Client", position: { x: 1, y: 2 } })
  assert.equal(waiting.sent.length, 1)
  assert.equal(client.components.size, 0)
  tick(10000)
  tick(1500)
  const current = sockets[2]
  current.onopen!()
  current.receive(snapshot)
  open()
  message({ data: JSON.stringify({ ...snapshot, self: "stale", components: [] }) })
  close({ code: 1008 })
  tick(30000)
  assert.equal(client.self, "me")
  assert.equal(client.components.size, 2)
  assert.equal(current.sent.length, 1)
  assert.equal(sockets.length, 3)
})

test("permanent protocol rejection and intentional disposal stop retries", (t) => {
  const { client, sockets, tick } = setup(t)
  sockets[0].fail(1008)
  assert.equal(client.status, "rejected")
  client.connect()
  tick(60000)
  assert.equal(sockets.length, 1)
  const second = new Session("room", "Guest", () => {})
  const close = sockets[1].onclose!
  second.dispose()
  close({ code: 1006 })
  second.connect()
  tick(60000)
  assert.equal(sockets.length, 2)
  assert.equal(sockets[1].readyState, 3)
})

test("snapshot replaces graph, reconciles draft revisions and never resends interrupted operations", (t) => {
  const { client, sockets, tick } = setup(t)
  sockets[0].receive(snapshot)
  client.edit(client.components.get("a")!)
  client.drafts.get("a")!.text = "Mine"
  client.save("a")
  client.edit(client.connections.get("edge")!)
  client.connecting = { source: "b", label: "unfinished" }
  client.start("b")
  sockets[0].receive({ type: "drag.granted", node: "b", active: { owner: "me", position: { x: 1, y: 2 }, id: "drag" } })
  client.move("b", { x: 10, y: 15 }, false)
  sockets[0].fail()
  assert.equal(client.pending, undefined)
  assert.equal(client.components.get("b")!.active, undefined)
  assert.equal(client.connecting, undefined)
  assert.equal(client.start("a"), false)
  tick(750)
  const current = sockets[1]
  current.onopen!()
  assert.equal(client.start("a"), false)
  current.receive({
    ...snapshot,
    self: "new",
    components: [{ ...snapshot.components[0], label: "Theirs", labelRevision: 1 }],
    connections: [],
    deletionVersion: 1,
  })
  client.save("a")
  assert.equal(client.drafts.get("a")?.text, "Mine")
  assert.equal(client.drafts.get("a")?.conflict, true)
  assert.equal(client.components.has("b"), false)
  assert.equal(client.drafts.has("edge"), false)
  assert.equal(client.connections.size, 0)
  assert.deepEqual(current.sent, [{ type: "room.join", room: "room", name: "Guest" }])
  client.save("a", 1)
  assert.deepEqual(current.sent.at(-1), { type: "component.rename", node: "a", label: "Mine", expectedRevision: 1 })
})

for (const [origin, expected] of [
  ["http://localhost:5173", "ws://localhost:5173/socket"],
  ["https://board.example", "wss://board.example/socket"],
]) {
  test("WebSocket URL follows " + origin, (t) => {
    const { sockets } = setup(t, origin)
    assert.equal(sockets[0].url, expected)
  })
}
