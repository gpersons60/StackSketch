import { WebSocket, WebSocketServer } from "ws"
import type { Server } from "node:http"
import { normalizeLabel, kinds, type Component, type Kind, type Member, type Point, type Update } from "./src/protocol.ts"

type Room = {
  members: Map<WebSocket, Member>
  components: Map<string, Component>
  timers: Map<string, NodeJS.Timeout>
  cleanup?: NodeJS.Timeout
}
function send(socket: WebSocket, event: Update) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event))
}
function publish(room: Room, event: Update, except?: WebSocket) {
  const data = JSON.stringify(event)
  for (const client of room.members.keys()) if (client !== except && client.readyState === WebSocket.OPEN) client.send(data)
}
function validPoint(p: Point) {
  return Number.isFinite(p?.x) && Number.isFinite(p?.y) && Math.abs(p.x) <= 1e7 && Math.abs(p.y) <= 1e7
}
function create(room: Room, kind: Kind, center: Point) {
  const occupied = [...room.components.values()].flatMap((c) => (c.active ? [c.position, c.active.position] : [c.position]))
  for (let radius = 0; ; radius++) {
    for (let row = -radius; row <= radius; row++) {
      for (let col = -radius; col <= radius; col++) {
        if (Math.max(Math.abs(row), Math.abs(col)) !== radius) continue
        const x = Math.round(center.x) + col * 252
        const y = Math.round(center.y) + row * 132
        if (!validPoint({ x, y }) || occupied.some((p) => Math.abs(x - p.x) < 242 && Math.abs(y - p.y) < 108)) continue
        const component = { id: crypto.randomUUID(), kind, label: kind, labelRevision: 0, position: { x, y } }
        room.components.set(component.id, component)
        return component
      }
    }
  }
}
function finish(room: Room, component: Component, position?: Point) {
  if (!component.active) return
  const node = component.id
  clearTimeout(room.timers.get(node))
  room.timers.delete(node)
  const id = component.active.id
  component.active = undefined
  if (position) component.position = position
  publish(room, { type: position ? "drag.committed" : "drag.cancelled", node, id, position: component.position })
}
export function attach(server: Server, lease = 15000) {
  const rooms = new Map<string, Room>()
  const wss = new WebSocketServer({ server, path: "/socket", maxPayload: 2048 })
  const waiting = new Set<WebSocket>()
  const timer = setInterval(() => {
    for (const socket of wss.clients) {
      if (waiting.has(socket)) {
        socket.terminate()
        continue
      }
      waiting.add(socket)
      socket.ping()
    }
  }, 15000)
  wss.on("close", () => clearInterval(timer))
  wss.on("connection", (socket) => {
    let room: Room | undefined,
      key = ""
    const id = crypto.randomUUID()
    const timeout = setTimeout(() => socket.close(1008), 5000)
    socket.on("pong", () => waiting.delete(socket))
    socket.on("error", () => socket.terminate())
    socket.on("message", (raw, binary) => {
      let m
      try {
        m = JSON.parse(raw.toString())
      } catch {
        return socket.close(1007)
      }
      if (binary || !m || typeof m.type !== "string") return socket.close(1008)
      if (!room) {
        if (
          m.type !== "room.join" ||
          typeof m.room !== "string" ||
          !/^[\w-]{1,64}$/.test(m.room) ||
          typeof m.name !== "string" ||
          !m.name.trim() ||
          m.name.length > 24
        )
          return socket.close(1008)
        clearTimeout(timeout)
        key = m.room
        room = rooms.get(key)
        if (!room) {
          room = { members: new Map(), components: new Map(), timers: new Map() }
          create(room, "Server", { x: 0, y: 0 })
          rooms.set(key, room)
        }
        clearTimeout(room.cleanup)
        room.members.set(socket, { id, name: m.name.trim() })
        const people = [...room.members.values()]
        send(socket, { type: "room.snapshot", self: id, people, components: [...room.components.values()] })
        publish(room, { type: "room.people", people }, socket)
        return
      }
      if (m.type === "component.create") {
        if (!kinds.includes(m.kind) || !validPoint(m.position)) return socket.close(1008)
        return publish(room, { type: "component.created", component: create(room, m.kind, m.position) })
      }
      const node = m.node
      if (typeof node !== "string") return socket.close(1008)
      const component = room.components.get(node)
      if (!component) return
      if (m.type === "component.rename") {
        const label = normalizeLabel(m.label)
        const { labelRevision } = component
        const valid = label && Number.isSafeInteger(m.expectedRevision) && m.expectedRevision >= 0
        if (!valid || m.expectedRevision !== labelRevision) {
          const reason = valid ? "conflict" : "invalid"
          return send(socket, { type: "component.renameRejected", node, label: component.label, labelRevision, reason })
        }
        if (label === component.label) return
        component.label = label
        component.labelRevision++
        return publish(room, { type: "component.renamed", node, label, labelRevision: component.labelRevision, author: id })
      }
      if (m.type === "component.delete") {
        if (component.active) return send(socket, { type: "component.busy", node })
        room.components.delete(node)
        return publish(room, { type: "component.deleted", node })
      }
      if (m.type === "drag.start") {
        if (component.active) return send(socket, { type: "drag.denied", node, active: component.active })
        component.active = { owner: id, id: crypto.randomUUID(), position: component.position }
        room.timers.set(node, setTimeout(finish, lease, room, component).unref())
        return publish(room, { type: "drag.granted", node, active: component.active })
      }
      if (m.type !== "drag.end" && m.type !== "drag.preview") return socket.close(1008)
      if (!component.active || component.active.owner !== id || m.id !== component.active.id) return
      if (!validPoint(m.position)) return socket.close(1008)
      const { x, y } = m.position
      if (m.type === "drag.end") return finish(room, component, { x, y })
      room.timers.get(node)?.refresh()
      component.active.position = { x, y }
      publish(room, { type: "drag.preview", node, id: m.id, position: { x, y } }, socket)
    })
    socket.on("close", () => {
      clearTimeout(timeout)
      waiting.delete(socket)
      if (!room) return
      room.members.delete(socket)
      for (const component of room.components.values()) if (component.active?.owner === id) finish(room, component)
      if (room.members.size) publish(room, { type: "room.people", people: [...room.members.values()] })
      else room.cleanup = setTimeout(() => rooms.delete(key), 1800000).unref()
    })
  })
  return wss
}
