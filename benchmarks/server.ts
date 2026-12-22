import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { setTimeout as sleep } from "node:timers/promises"
import { WebSocket } from "ws"
import { attach } from "../rooms.ts"
import type { Point, Request, Update } from "../src/protocol.ts"
import { option, round, save, trials } from "./common.ts"

const duration = option("SECONDS_PER_TRIAL", 2)
const warmup = option("WARMUP_SECONDS", 0.5)
const now = () => performance.now()

async function waitUntil(test: () => boolean) {
  const deadline = now() + 5000
  while (!test()) {
    if (now() > deadline) throw new Error("Timed out waiting for room events")
    await sleep(2)
  }
}

function latencyStats(values: number[]) {
  values.sort((a, b) => a - b)
  return { meanMs: round(values.reduce((sum, n) => sum + n, 0) / values.length), p95Ms: round(values[Math.ceil(values.length * 0.95) - 1]) }
}

async function trial(url: string, size: number, active: number, hz: number) {
  const room = crypto.randomUUID()
  const clients: WebSocket[] = []
  const drags = new Map<string, { owner: number; node: string; id: string; position: Point }>()
  const sent = new Map<string, { time: number; y: number; recipients: Set<number> }>()
  const latency: number[] = []
  const components: string[] = []
  const members: string[] = []
  const commits = new Set<string>()
  let incoming = 0,
    outgoing = 0,
    correct = true
  try {
    for (let i = 0; i < size; i++) {
      const ws = new WebSocket(url)
      clients.push(ws)
      ws.on("message", (raw) => {
        const received = now()
        const m: Update = JSON.parse(raw.toString())
        if (m.type === "room.snapshot") {
          members[i] = m.self
          if (!i) components.push(...m.components.map((c) => c.id))
        } else if (m.type === "component.created" && !i) components.push(m.component.id)
        else if (m.type === "drag.granted" && m.active.owner === members[i]) {
          drags.set(m.active.id, { owner: i, node: m.node, id: m.active.id, position: m.active.position })
        } else if (m.type === "drag.preview") {
          if (m.position.x < 0) return // Warm-up uses a disjoint coordinate range.
          const drag = drags.get(m.id)
          const entry = sent.get(m.id + ":" + m.position.x)
          assert(drag && drag.owner !== i && drag.node === m.node && entry && entry.y === m.position.y && !entry.recipients.has(i))
          entry.recipients.add(i)
          latency.push(received - entry.time)
          outgoing += Buffer.byteLength(raw as Buffer)
        } else if (m.type === "drag.committed") {
          const drag = drags.get(m.id)
          if (!drag || m.node !== drag.node || m.position.x !== drag.position.x || m.position.y !== drag.position.y) correct = false
          commits.add(m.id + ":" + i)
        }
      })
      await once(ws, "open")
      ws.send(JSON.stringify({ type: "room.join", room, name: "Guest " + i } satisfies Request))
    }
    await waitUntil(() => members.filter(Boolean).length === size)
    for (let i = 1; i < active; i++)
      clients[0].send(JSON.stringify({ type: "component.create", kind: "Server", position: { x: 0, y: i * 150 } } satisfies Request))
    await waitUntil(() => components.length === active)
    for (let i = 0; i < active; i++) clients[i].send(JSON.stringify({ type: "drag.start", node: components[i] } satisfies Request))
    await waitUntil(() => drags.size === active)
    async function move(seconds: number, warming: boolean) {
      const start = now(),
        end = start + seconds * 1000
      let slot = 0
      while (now() < end) {
        const due = start + (slot * 1000) / hz
        const delay = Math.min(due, end) - now()
        if (delay > 0) {
          await sleep(delay)
          continue
        }
        if (due >= end) break
        // Skip missed slots instead of sending a burst to catch up.
        slot = Math.max(slot, Math.floor(((now() - start) * hz) / 1000))
        const t = slot / (seconds * hz)
        for (const drag of drags.values()) {
          const position = { x: (warming ? -200 : 0) + 180 * t, y: drag.owner * 150 + Math.round(45 * Math.sin(t * 2 * Math.PI)) }
          drag.position = position
          const payload = JSON.stringify({ type: "drag.preview", node: drag.node, id: drag.id, position } satisfies Request)
          if (!warming) {
            incoming += Buffer.byteLength(payload)
            sent.set(drag.id + ":" + position.x, { recipients: new Set(), y: position.y, time: now() })
          }
          clients[drag.owner].send(payload)
        }
        slot++
      }
      return (now() - start) / 1000
    }
    await move(warmup, true)
    const elapsed = await move(duration, false)
    for (const { owner, id, node, position } of drags.values())
      clients[owner].send(JSON.stringify({ type: "drag.end", id, node, position } satisfies Request))
    await waitUntil(() => commits.size === size * active)
    const expected = sent.size * (size - 1)
    const result = {
      size,
      active,
      hz,
      elapsed,
      actualHz: round(sent.size / active / elapsed),
      sent: sent.size,
      expected,
      received: latency.length,
      deliveriesPerSec: round(latency.length / elapsed),
      incoming,
      outgoing,
      ...latencyStats(latency),
      correct,
    }
    return { result, latency }
  } finally {
    await Promise.all(
      clients.map(async (ws) => {
        if (ws.readyState === WebSocket.CLOSED) return
        const closed = once(ws, "close")
        ws.close()
        await closed
      }),
    )
  }
}

const server = createServer()
const wss = attach(server)
try {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const addr = server.address()
  assert(addr && typeof addr === "object")
  const runs = [],
    summary = []
  for (const [size, active] of [
    [2, 1],
    [5, 1],
    [10, 1],
    [25, 1],
    [10, 3],
  ]) {
    for (const hz of [60, 120]) {
      const samples: number[] = []
      let elapsed = 0,
        sent = 0,
        incoming = 0,
        outgoing = 0,
        correct = true
      for (let n = 1; n <= trials; n++) {
        const run = await trial("ws://127.0.0.1:" + addr.port + "/socket", size, active, hz)
        const r = run.result
        runs.push({ trial: n, ...r })
        elapsed += r.elapsed
        sent += r.sent
        incoming += r.incoming
        outgoing += r.outgoing
        correct &&= r.correct
        for (const sample of run.latency) samples.push(sample)
      }
      const expected = sent * (size - 1)
      summary.push({
        size,
        active,
        hz,
        actualHz: round(sent / elapsed / active),
        sent,
        expected,
        received: samples.length,
        deliveriesPerSec: round(samples.length / elapsed),
        incoming,
        outgoing,
        ...latencyStats(samples),
        correct,
      })
      console.log("Completed", size, "clients,", active, "dragging at", hz, "Hz")
    }
  }
  console.table(summary)
  await save("server", { duration, warmup, summary, runs })
  if (summary.some((row) => !row.correct || row.expected !== row.received || !row.sent)) process.exitCode = 1
} finally {
  wss.close()
  server.close()
}
