import { normalizeLabel } from "./protocol.ts"
import type { Point, Request, Update, Member, Component, Link } from "./protocol.ts"
export class Session {
  socket?: WebSocket
  people: Member[] = []
  self = ""
  online = false
  deletionVersion = 0
  connections = new Map<string, Link>()
  selected?: string
  confirming = false
  connecting?: { source?: string; target?: string; label: string }
  reveal?: string
  deletedKind = "component"
  components = new Map<string, Component>()
  drafts = new Map<string, { text: string; original: string; revision: number; saving: boolean; conflict: boolean }>()
  deletionNotice?: ReturnType<typeof setTimeout>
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
  removeLink(id: string) {
    this.removeDraftForDeletion(id, "connection")
    this.connections.delete(id)
    if (this.selected === id) this.selected = undefined
  }
  removeDraftForDeletion(node: string, kind = "component") {
    if (!this.drafts.delete(node)) return
    this.showDeletion(kind)
  }
  showDeletion(kind: string) {
    this.deletedKind = kind
    clearTimeout(this.deletionNotice)
    this.deletionNotice = setTimeout(() => {
      this.deletionNotice = undefined
      this.render()
    }, 3500)
  }
  receive(m: Update) {
    switch (m.type) {
      case "room.snapshot":
        this.online = true
        this.self = m.self
        this.people = m.people
        this.deletionVersion = m.deletionVersion
        const links = new Map(m.connections.map((c) => [c.id, c]))
        for (const id of this.connections.keys()) if (!links.has(id)) this.removeLink(id)
        this.connections = links
        this.components = new Map(m.components.map((c) => [c.id, c]))
        for (const [node, draft] of this.drafts) {
          const c = this.components.get(node) ?? this.connections.get(node)
          if (!c) this.removeDraftForDeletion(node)
          else if (draft.saving && c.label === normalizeLabel(draft.text, this.connections.has(node))) this.drafts.delete(node)
          else {
            draft.saving = false
            draft.conflict = c.labelRevision !== draft.revision
          }
        }
        break
      case "room.people":
        this.people = m.people
        break
      case "component.created":
        this.components.set(m.component.id, m.component)
        if (m.author === this.self) {
          this.reveal = m.component.id
          this.edit(m.component)
        }
        break
      case "connection.created":
        this.connections.set(m.connection.id, m.connection)
        break
      case "connection.deleted":
        this.deletionVersion = m.deletionVersion
        this.removeLink(m.id)
        break
      case "component.deleted":
        for (const [key, edge] of this.connections) if (edge.source === m.node || edge.target === m.node) this.removeLink(key)
        this.removeDraftForDeletion(m.node)
        this.components.delete(m.node)
        if (this.pending?.node === m.node) this.pending = undefined
        break
      case "connection.renamed":
      case "connection.renameRejected":
      case "component.renamed":
      case "component.renameRejected": {
        const c = "node" in m ? this.components.get(m.node) : this.connections.get(m.id)
        if (!c) return
        c.label = m.label
        c.labelRevision = m.labelRevision
        const draft = this.drafts.get(c.id)
        if ("author" in m) {
          if (m.author === this.self) this.drafts.delete(c.id)
          else if (draft) draft.conflict = true
        } else if (draft) {
          draft.saving = false
          draft.conflict = m.reason === "conflict"
        }
        break
      }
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
    if (this.selected && !this.components.has(this.selected) && !this.connections.has(this.selected)) this.selected = undefined
    if (!this.selected) this.confirming = false
    const draft = this.connecting
    if (draft && [draft.source, draft.target].some((id) => id && !this.components.has(id))) {
      this.connecting = undefined
      this.showDeletion("endpoint")
    }
    this.render()
  }
  edit(c: Component | Link) {
    if (!this.online || this.drafts.has(c.id)) return
    this.drafts.set(c.id, { text: c.label, original: c.label, revision: c.labelRevision, saving: false, conflict: false })
    this.render()
  }
  save(node: string, displayedRevision?: number) {
    const draft = this.drafts.get(node)
    const c = this.components.get(node) ?? this.connections.get(node)
    if (!c || !draft || !this.online || draft.saving) return
    const expectedRevision = draft.conflict ? displayedRevision : draft.revision
    if (expectedRevision === undefined) return
    const label = normalizeLabel(draft.text, this.connections.has(node))
    if (label === undefined) return
    if (label === c.label || (!draft.conflict && label === draft.original)) this.drafts.delete(node)
    else {
      draft.saving = true
      this.send(
        "source" in c
          ? { type: "connection.rename", id: node, label, expectedRevision }
          : { type: "component.rename", node, label, expectedRevision },
      )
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
