import type { Point, Request, Update, Member, Drag } from "./protocol.ts"
export class Session {
  socket?: WebSocket
  people: Member[] = []
  self = ""
  online = false
  active?: Drag
  position: Point = { x: 0, y: 0 }
  pending?: { position: Point; ended: boolean }
  constructor(
    public room: string,
    public name: string,
    public render: () => void,
  ) {
    this.connect()
  }
  connect() {
    const socket = (this.socket = new WebSocket(location.origin.replace(/^http/, "ws") + "/socket"))
    socket.onopen = () => this.send({ type: "room.join", room: this.room, name: this.name })
    socket.onmessage = (e) => this.receive(JSON.parse(e.data))
    socket.onclose = () => {
      this.online = false
      this.people = []
      this.pending = undefined
      this.active = undefined
      this.render()
      setTimeout(() => this.connect(), 1000)
    }
  }
  send(event: Request) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(event))
  }
  receive(m: Update) {
    switch (m.type) {
      case "room.snapshot":
        this.online = true
        this.self = m.self
        this.people = m.people
        this.active = m.active
        this.position = m.position
        break
      case "room.people":
        this.people = m.people
        break
      case "drag.granted":
      case "drag.denied":
        this.active = m.active
        if (m.active.owner !== this.self) this.pending = undefined
        else this.flush()
        break
      case "drag.preview":
        if (this.active?.id === m.id) this.active.position = m.position
        break
      case "drag.committed":
      case "drag.cancelled":
        if (this.active?.id !== m.id) return
        this.position = m.position
        this.pending = undefined
        this.active = undefined
    }
    this.render()
  }
  start() {
    if (!this.online || this.pending || this.active) return false
    this.pending = { position: this.position, ended: false }
    this.send({ type: "drag.start", node: "server" })
    return true
  }
  move(position: Point, ended: boolean) {
    if (!this.pending || this.pending.ended) return
    this.pending = { position, ended }
    this.flush()
    this.render()
  }
  flush() {
    if (this.pending && this.active?.owner === this.self)
      this.send({ type: this.pending.ended ? "drag.end" : "drag.preview", position: this.pending.position, id: this.active.id })
  }
}
