import { WebSocket, WebSocketServer } from "ws"
import type { Server } from "node:http"
import { normalizeLabel, kinds, type Link, type Component, type Kind, type Member, type Point, type Update } from "./src/protocol.ts"

type Room = {
  members: Map<WebSocket, Member>
  deletionVersion: number
  deletedPairs: Map<string, number>
  connections: Map<string, Link>
  components: Map<string, Component>
  timers: Map<string, NodeJS.Timeout>
  cleanup?: NodeJS.Timeout
}
function write(socket: WebSocket, data: string) {
  if (socket.readyState !== WebSocket.OPEN) return
  if (socket.bufferedAmount > 1024 * 1024) socket.terminate()
  else socket.send(data)
}
function send(socket: WebSocket, event: Update) {
  write(socket, JSON.stringify(event))
}
function publish(room: Room, event: Update, except?: WebSocket) {
  const data = JSON.stringify(event)
  for (const client of room.members.keys()) if (client !== except) write(client, data)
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
export const limits = { sockets: 100, rooms: 50, members: 32, components: 100, connections: 200 }

export function attach(server: Server, { lease = 15000, production = false } = {}) {
  const rooms = new Map<string, Room>()
  const wss: WebSocketServer = new WebSocketServer({
    server,
    path: "/socket",
    maxPayload: 2048,
    verifyClient: production
      ? ({ req }, done) => {
          const { host, origin } = req.headers
          const sameHost = origin === "https://" + host || (!process.env.RENDER && origin === "http://" + host)
          if (!host || !sameHost) return done(false, 403)
          if (wss.clients.size >= limits.sockets) return done(false, 503)
          done(true)
        }
      : undefined,
  })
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
  wss.on("close", () => {
    clearInterval(timer)
    for (const room of rooms.values()) {
      clearTimeout(room.cleanup)
      for (const expiry of room.timers.values()) clearTimeout(expiry)
    }
    rooms.clear()
    waiting.clear()
  })
  wss.on("connection", (socket) => {
    let room: Room | undefined,
      key = ""
    const id = crypto.randomUUID()
    const timeout = setTimeout(() => socket.close(1013, "Join timed out"), 5000)
    socket.on("pong", () => waiting.delete(socket))
    socket.on("error", () => socket.terminate())
    socket.on("message", (raw, binary) => {
      if (socket.readyState !== WebSocket.OPEN) return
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
        const existing = rooms.get(key)
        if (production && (existing ? existing.members.size >= limits.members : rooms.size >= limits.rooms))
          return socket.close(1013, "Capacity reached")
        room = existing
        if (!room) {
          room = {
            deletionVersion: 0,
            deletedPairs: new Map(),
            members: new Map(),
            connections: new Map(),
            components: new Map(),
            timers: new Map(),
          }
          create(room, "Server", { x: 0, y: 0 })
          rooms.set(key, room)
        }
        clearTimeout(room.cleanup)
        room.members.set(socket, { id, name: m.name.trim() })
        const people = [...room.members.values()]
        send(socket, {
          type: "room.snapshot",
          self: id,
          people,
          components: [...room.components.values()],
          connections: [...room.connections.values()],
          deletionVersion: room.deletionVersion,
        })
        publish(room, { type: "room.people", people }, socket)
        return
      }
      if (m.type === "component.create") {
        if (!kinds.includes(m.kind) || !validPoint(m.position)) return socket.close(1008)
        if (production && room.components.size >= limits.components) return
        return publish(room, { type: "component.created", author: id, component: create(room, m.kind, m.position) })
      }
      if (m.type === "connection.create") {
        if (production && room.connections.size >= limits.connections) return
        const { source, target, deletionVersion } = m
        if (source === target || !room.components.has(source) || !room.components.has(target)) return
        const pair = source + ":" + target
        if (
          !Number.isSafeInteger(deletionVersion) ||
          deletionVersion > room.deletionVersion ||
          deletionVersion < (room.deletedPairs.get(pair) ?? 0)
        )
          return
        for (const edge of room.connections.values()) if (edge.source === source && edge.target === target) return
        const label = normalizeLabel(m.label === undefined ? "" : m.label, true)
        if (label === undefined) return
        const connection = { id: crypto.randomUUID(), source, target, label, labelRevision: 0 }
        room.deletedPairs.delete(pair)
        room.connections.set(connection.id, connection)
        return publish(room, { type: "connection.created", connection })
      }
      if (m.type === "connection.delete") {
        const edge = room.connections.get(m.id)
        if (!edge) return
        room.connections.delete(edge.id)
        const deletionVersion = ++room.deletionVersion
        room.deletedPairs.set(edge.source + ":" + edge.target, deletionVersion)
        return publish(room, { type: "connection.deleted", id: edge.id, deletionVersion })
      }
      if (m.type === "component.rename" || m.type === "connection.rename") {
        const edge = m.type === "connection.rename"
        const item = edge ? room.connections.get(m.id) : room.components.get(m.node)
        if (!item) return
        const label = normalizeLabel(m.label, edge)
        const current = { label: item.label, labelRevision: item.labelRevision }
        const valid = label !== undefined && Number.isSafeInteger(m.expectedRevision) && m.expectedRevision >= 0
        if (!valid || m.expectedRevision !== item.labelRevision) {
          const reason = valid ? "conflict" : "invalid"
          return send(
            socket,
            edge
              ? { type: "connection.renameRejected", id: item.id, ...current, reason }
              : { type: "component.renameRejected", node: item.id, ...current, reason },
          )
        }
        if (label === item.label) return
        item.label = label
        const change = { label, labelRevision: ++item.labelRevision, author: id }
        return publish(
          room,
          edge ? { type: "connection.renamed", id: item.id, ...change } : { type: "component.renamed", node: item.id, ...change },
        )
      }
      const node = m.node
      if (typeof node !== "string") return socket.close(1008)
      const component = room.components.get(node)
      if (!component) return
      if (m.type === "component.delete") {
        if (component.active) return send(socket, { type: "component.busy", node })
        const incident = [...room.connections.values()].filter((edge) => edge.source === node || edge.target === node)
        if (incident.length !== m.expectedCount) return
        for (const edge of incident) room.connections.delete(edge.id)
        for (const pair of room.deletedPairs.keys()) if (pair.startsWith(node + ":") || pair.endsWith(":" + node)) room.deletedPairs.delete(pair)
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
