import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { setTimeout as sleep } from "node:timers/promises"
import { WebSocket } from "ws"
import { PreviewThrottle, intervals } from "../src/preview.ts"
import { attach } from "../rooms.ts"
import type { Point, Request, Update } from "../src/protocol.ts"
import { option, round, save, trials, stats } from "./common.ts"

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

const compare = process.argv.includes("--compare")
async function trial(url: string, size: number, active: number, hz: number, interval?: number) {
  const room = crypto.randomUUID()
  const clients: WebSocket[] = []
  const drags = new Map<string, { owner: number; node: string; id: string; position: Point }>()
  const sent = new Map<string, { time: number; y: number; recipients: Set<number> }>()
  const latency: number[] = []
  const gaps: number[] = []
  const last = new Map<string, number>()
  let generated = 0
  const throttles = new Map<string, PreviewThrottle>()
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
          const key = m.id + ":" + i
          const previous = last.get(key)
          if (previous !== undefined) gaps.push(received - previous)
          last.set(key, received)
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
    function transmit(drag: { node: string; id: string; owner: number }, position: Point) {
      const payload = JSON.stringify({ type: "drag.preview", node: drag.node, id: drag.id, position } satisfies Request)
      if (position.x >= 0) {
        incoming += Buffer.byteLength(payload)
        sent.set(drag.id + ":" + position.x, { recipients: new Set(), y: position.y, time: now() })
      }
      clients[drag.owner].send(payload)
    }
    if (interval !== undefined)
      for (const drag of drags.values()) throttles.set(drag.id, new PreviewThrottle((p) => transmit(drag, p), interval))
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
          if (!warming) generated++
          if (interval === undefined) transmit(drag, position)
          else throttles.get(drag.id)!.push(position)
        }
        slot++
      }
      return (now() - start) / 1000
    }
    await move(warmup, true)
    for (const throttle of throttles.values()) throttle.cancel()
    const elapsed = await move(duration, false)
    for (const throttle of throttles.values()) throttle.cancel()
    for (const { owner, id, node, position } of drags.values())
      clients[owner].send(JSON.stringify({ type: "drag.end", id, node, position } satisfies Request))
    await waitUntil(() => commits.size === size * active)
    const expected = sent.size * (size - 1)
    const result = {
      size,
      active,
      hz,
      elapsed,
      interval,
      generated,
      inputHz: round(generated / active / elapsed),
      suppressed: generated - sent.size,
      actualHz: round(sent.size / active / elapsed),
      sent: sent.size,
      expected,
      received: latency.length,
      deliveriesPerSec: round(latency.length / elapsed),
      incoming,
      outgoing,
      ...stats(latency),
      gaps: stats(gaps),
      correct,
    }
    return { result, latency, gaps }
  } finally {
    for (const throttle of throttles.values()) throttle.cancel()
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
      let baseline = 0
      for (const interval of compare ? intervals : [undefined]) {
        const samples: number[] = [],
          gaps: number[] = []
        let generated = 0
        let elapsed = 0,
          sent = 0,
          incoming = 0,
          outgoing = 0,
          correct = true
        for (let n = 1; n <= trials; n++) {
          const run = await trial("ws://127.0.0.1:" + addr.port + "/socket", size, active, hz, interval)
          const r = run.result
          runs.push({ trial: n, ...r })
          generated += r.generated
          for (const gap of run.gaps) gaps.push(gap)
          elapsed += r.elapsed
          sent += r.sent
          incoming += r.incoming
          outgoing += r.outgoing
          correct &&= r.correct
          for (const sample of run.latency) samples.push(sample)
        }
        const expected = sent * (size - 1)
        if (!baseline) baseline = sent
        const gap = stats(gaps)
        summary.push({
          interval,
          generated,
          inputHz: round(generated / elapsed / active),
          suppressed: generated - sent,
          reductionPct: round(100 * (1 - sent / baseline)),
          gapMean: gap.meanMs,
          gapP95: gap.p95Ms,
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
          ...stats(samples),
          correct,
        })
      }
      console.log("Completed", size, "clients,", active, "dragging at", hz, "Hz")
    }
  }
  console.table(summary)
  await save(compare ? "comparison" : "server", { duration, warmup, summary, runs })
  if (summary.some((row) => !row.correct || row.expected !== row.received || !row.sent)) process.exitCode = 1
} finally {
  wss.close()
  server.close()
}
