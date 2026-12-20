import type { Point, Request, Update, Member, Component } from "./protocol.ts"
export class Session {
  socket?: WebSocket
  people: Member[] = []
  self = ""
  online = false
  components = new Map<string, Component>()
  pending?: { node: string; position: Point; ended: boolean }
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
      for (const c of this.components.values()) c.active = undefined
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
        this.components = new Map(m.components.map((c) => [c.id, c]))
        break
      case "room.people":
        this.people = m.people
        break
      case "component.created":
        this.components.set(m.component.id, m.component)
        break
      case "component.deleted":
        this.components.delete(m.node)
        if (this.pending?.node === m.node) this.pending = undefined
        break
      case "component.busy":
        return
      default: {
        const c = this.components.get(m.node)
        if (!c) return
        if ("active" in m) {
          c.active = m.active
          if (this.pending?.node === m.node) {
            if (m.active.owner !== this.self) this.pending = undefined
            else this.flush()
          }
        } else if (c.active?.id === m.id) {
          if (m.type === "drag.preview") c.active.position = m.position
          else {
            c.position = m.position
            c.active = undefined
            if (this.pending?.node === m.node) this.pending = undefined
          }
        }
      }
    }
    this.render()
  }
  start(node: string) {
    const c = this.components.get(node)
    if (!this.online || this.pending || !c || c.active) return false
    this.pending = { node, position: c.position, ended: false }
    this.send({ type: "drag.start", node })
    return true
  }
  move(node: string, position: Point, ended: boolean) {
    if (this.pending?.node !== node || this.pending.ended) return
    this.pending = { node, position, ended }
    this.flush()
    this.render()
  }
  flush() {
    if (!this.pending) return
    const { node, ended, position } = this.pending
    const active = this.components.get(node)?.active
    if (active?.owner === this.self) this.send({ type: ended ? "drag.end" : "drag.preview", node, position, id: active.id })
  }
}
