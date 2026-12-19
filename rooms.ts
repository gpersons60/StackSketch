import { WebSocket, WebSocketServer } from "ws"
import type { Server } from "node:http"
import type { Drag, Member, Point, Update } from "./src/protocol.ts"

type Room = { members: Map<WebSocket, Member>; position: Point; active?: Drag; expiry?: NodeJS.Timeout; cleanup?: NodeJS.Timeout }
function send(socket: WebSocket, event: Update) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event))
}
function publish(room: Room, event: Update, except?: WebSocket) {
  const data = JSON.stringify(event)
  for (const client of room.members.keys()) if (client !== except && client.readyState === WebSocket.OPEN) client.send(data)
}
function finish(room: Room, position?: Point) {
  if (!room.active) return
  clearTimeout(room.expiry)
  const id = room.active.id
  room.active = undefined
  if (position) room.position = position
  publish(room, { type: position ? "drag.committed" : "drag.cancelled", id, position: room.position })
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
        room = rooms.get(key) ?? { members: new Map(), position: { x: 0, y: 0 } }
        rooms.set(key, room)
        clearTimeout(room.cleanup)
        room.members.set(socket, { id, name: m.name.trim() })
        const people = [...room.members.values()]
        send(socket, { type: "room.snapshot", self: id, people, position: room.position, active: room.active })
        publish(room, { type: "room.people", people }, socket)
        return
      }
      if (m.type === "drag.start" && m.node === "server") {
        if (room.active) return send(socket, { type: "drag.denied", active: room.active })
        room.active = { owner: id, id: crypto.randomUUID(), position: room.position }
        room.expiry = setTimeout(finish, lease, room).unref()
        return publish(room, { type: "drag.granted", active: room.active })
      }
      if (!room.active || room.active.owner !== id || m.id !== room.active.id) return
      if (!Number.isFinite(m.position?.x) || !Number.isFinite(m.position?.y)) return socket.close(1008)
      const { x, y } = m.position
      if (m.type === "drag.end") return finish(room, { x, y })
      if (m.type === "drag.preview") {
        room.expiry?.refresh()
        room.active.position = { x, y }
        publish(room, { type: "drag.preview", id: m.id, position: { x, y } }, socket)
      }
    })
    socket.on("close", () => {
      clearTimeout(timeout)
      waiting.delete(socket)
      if (!room) return
      room.members.delete(socket)
      if (room.active?.owner === id) finish(room)
      if (room.members.size) publish(room, { type: "room.people", people: [...room.members.values()] })
      else room.cleanup = setTimeout(() => rooms.delete(key), 1800000).unref()
    })
  })
  return wss
}
