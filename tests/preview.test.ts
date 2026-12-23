import test from "node:test"
import assert from "node:assert/strict"
import { intervals, PreviewThrottle } from "../src/preview.ts"
import { Session } from "../src/session.ts"
import type { Request, Update } from "../src/protocol.ts"

const point = (x: number) => ({ x, y: -x })

for (const ms of intervals) {
  test(`leading, latest trailing and idle previews at ${ms} ms`, (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
    const sent: number[] = []
    const throttle = new PreviewThrottle((p) => sent.push(p.x), ms, Date.now)
    throttle.push(point(1))
    assert.deepEqual(sent, [1])
    throttle.push(point(2))
    throttle.push(point(3))
    if (ms) {
      t.mock.timers.tick(ms - 1)
      assert.deepEqual(sent, [1])
      t.mock.timers.tick(1)
      assert.deepEqual(sent, [1, 3])
    } else assert.deepEqual(sent, [1, 2, 3])
    throttle.push(point(3))
    t.mock.timers.tick(500)
    assert.deepEqual(sent, ms ? [1, 3] : [1, 2, 3])
    throttle.push(point(4))
    assert.equal(sent.at(-1), 4)
    throttle.push(point(5))
    throttle.cancel()
    t.mock.timers.tick(500)
    assert.equal(sent.at(-1), ms ? 4 : 5)
  })
}

const snapshot: Update = {
  type: "room.snapshot",
  people: [],
  self: "me",
  deletionVersion: 0,
  connections: [],
  components: ["a", "b"].map((id) => ({ id, kind: "Server", position: point(0), label: "Server", labelRevision: 0 })),
}
class LocalSession extends Session {
  events: Request[] = []
  connect() {}
  send(event: Request) {
    this.events.push(event)
  }
}
function grant(client: Session, node = "a", id = "one") {
  client.receive({ type: "drag.granted", node, active: { id, owner: "me", position: point(0) } })
}
test("local movement stays immediate and the exact drop cancels the trailing preview", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  t.mock.method(performance, "now", () => Date.now())
  const client = new LocalSession("room", "me", () => {})
  client.receive(structuredClone(snapshot))
  client.start("a")
  client.move("a", point(1), false)
  grant(client)
  client.move("a", point(2), false)
  assert.deepEqual(client.pending?.position, point(2))
  t.mock.timers.tick(32)
  client.move("a", point(3), true)
  client.move("a", point(4), true)
  assert.deepEqual(client.events, [
    { type: "drag.start", node: "a" },
    { type: "drag.preview", node: "a", id: "one", position: point(1) },
    { type: "drag.end", node: "a", id: "one", position: point(3) },
  ])
  client.receive({ type: "drag.committed", node: "a", id: "one", position: point(3) })
  client.start("b")
  grant(client, "b", "two")
  t.mock.timers.tick(200)
  assert.equal(client.events.length, 5)
  assert.deepEqual(client.events.at(-1), { type: "drag.preview", node: "b", id: "two", position: point(0) })
})

test("loss of ownership, cancellation, deletion, snapshots and disposal invalidate queued previews", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  t.mock.method(performance, "now", () => Date.now())
  const remote = { owner: "other", position: point(9), id: "other" }
  const updates: Update[] = [
    { type: "drag.denied", node: "a", active: remote },
    { type: "drag.granted", node: "a", active: remote },
    { type: "drag.cancelled", node: "a", id: "one", position: point(0) },
    { type: "component.deleted", node: "a" },
    snapshot,
  ]
  for (const event of [...updates, undefined]) {
    const client = new LocalSession("room", "me", () => {})
    client.receive(structuredClone(snapshot))
    client.start("a")
    grant(client)
    client.move("a", point(1), false)
    if (event) client.receive(structuredClone(event))
    else client.dispose()
    assert.equal(client.pending, undefined)
    t.mock.timers.tick(500)
    assert.equal(client.events.length, 2)
  }
})

test("socket close cancels pending work and disposal prevents automatic reconnect", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  t.mock.method(performance, "now", () => Date.now())
  const events: Request[] = []
  class Socket {
    static OPEN = 1
    readyState = 1
    send(data: string) {
      events.push(JSON.parse(data))
    }
    close() {}
  }
  const original = globalThis.WebSocket
  Object.defineProperty(globalThis, "location", { value: { origin: "http://localhost" }, configurable: true })
  globalThis.WebSocket = Socket as unknown as typeof WebSocket
  try {
    const client = new Session("room", "me", () => {})
    client.receive(structuredClone(snapshot))
    client.start("a")
    grant(client)
    client.move("a", point(2), false)
    const originalSocket = client.socket!
    originalSocket.onclose!(new CloseEvent("close"))
    assert.equal(client.pending, undefined)
    t.mock.timers.tick(1000)
    assert.notEqual(client.socket, originalSocket)
    assert.equal(originalSocket.onmessage, null)
    assert.equal(events.length, 2)
    client.receive(structuredClone(snapshot))
    client.start("b")
    grant(client, "b", "second")
    client.move("b", point(3), false)
    client.socket!.onclose!(new CloseEvent("close"))
    assert.equal(client.pending, undefined)
    client.dispose()
    t.mock.timers.tick(2000)
    assert.equal(client.socket, undefined)
    assert.equal(events.length, 4)
  } finally {
    globalThis.WebSocket = original
    Reflect.deleteProperty(globalThis, "location")
  }
})

test("a burst never postpones the original deadline or repeats the last point", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 })
  const sent: number[] = []
  const throttle = new PreviewThrottle((p) => sent.push(p.x), 33, Date.now)
  throttle.push(point(1))
  for (let x = 2; x <= 4; x++) {
    t.mock.timers.tick(10)
    throttle.push(point(x))
  }
  assert.deepEqual(sent, [1])
  t.mock.timers.tick(3)
  assert.deepEqual(sent, [1, 4])
  throttle.push(point(5))
  throttle.push(point(4))
  t.mock.timers.tick(33)
  assert.deepEqual(sent, [1, 4])
})
