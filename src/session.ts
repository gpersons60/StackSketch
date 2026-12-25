import { PreviewThrottle, defaultPreviewMs } from "./preview.ts"
import { normalizeLabel } from "./protocol.ts"
import type { Point, Request, Update, Member, Component, Link } from "./protocol.ts"

export function retryDelay(failures: number, random = Math.random()) {
  const base = Math.min(30000, 1000 * 2 ** failures)
  return Math.round(base * (0.5 + random * 0.5))
}

const permanentCodes = new Set([1002, 1003, 1007, 1008, 1009, 1010])

export class Session {
  socket?: WebSocket
  private reconnect?: ReturnType<typeof setTimeout>
  private previews?: PreviewThrottle
  people: Member[] = []
  self = ""
  private failures = 0
  private entryTimeout?: ReturnType<typeof setTimeout>
  status: "connecting" | "online" | "reconnecting" | "rejected" | "disposed" = "connecting"
  get online() {
    return this.status === "online"
  }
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
    private previewMs = defaultPreviewMs,
  ) {
    this.connect()
  }
  private resetDrag() {
    this.previews?.cancel()
    this.previews = undefined
    this.pending = undefined
  }
  private releaseSocket() {
    clearTimeout(this.entryTimeout)
    this.entryTimeout = undefined
    const socket = this.socket
    this.socket = undefined
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null
      socket.close()
    }
    this.resetDrag()
    this.people = []
    this.self = ""
    this.connecting = undefined
    this.confirming = false
    this.selected = undefined
    this.reveal = undefined
    for (const c of this.components.values()) c.active = undefined
  }
  dispose() {
    this.status = "disposed"
    clearTimeout(this.reconnect)
    this.reconnect = undefined
    clearTimeout(this.deletionNotice)
    this.deletionNotice = undefined
    this.releaseSocket()
  }
  private failed(socket: WebSocket, code?: number) {
    if (socket !== this.socket) return
    this.releaseSocket()
    if (code !== undefined && permanentCodes.has(code)) this.status = "rejected"
    else {
      this.status = "reconnecting"
      const delay = retryDelay(this.failures++)
      this.reconnect = setTimeout(() => {
        this.reconnect = undefined
        this.connect()
      }, delay)
    }
    this.render()
  }
  connect() {
    if (this.socket || this.reconnect !== undefined || this.status === "disposed" || this.status === "rejected") return
    const socket = (this.socket = new WebSocket(location.origin.replace(/^http/, "ws") + "/socket"))
    this.entryTimeout = setTimeout(() => {
      if (!this.online) this.failed(socket)
    }, 10000)
    socket.onopen = () => {
      if (socket === this.socket) this.send({ type: "room.join", room: this.room, name: this.name })
    }
    socket.onmessage = (e) => {
      if (socket !== this.socket) return
      const update: Update = JSON.parse(e.data)
      if (this.online || update.type === "room.snapshot") this.receive(update)
    }
    socket.onclose = (e) => this.failed(socket, e.code)
  }
  send(event: Request) {
    if (!this.online && event.type !== "room.join") return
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
        this.resetDrag()
        clearTimeout(this.entryTimeout)
        this.entryTimeout = undefined
        this.failures = 0
        this.status = "online"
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
        if (this.pending?.node === m.node) this.resetDrag()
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
          const prior = c.active
          c.active = m.active
          if (this.pending?.node === m.node) {
            if (m.type === "drag.denied" || m.active.owner !== this.self || (prior && prior.id !== m.active.id)) this.resetDrag()
            else if (!prior) this.flush()
          }
        } else if (c.active?.id === m.id) {
          if (m.type === "drag.preview") c.active.position = m.position
          else {
            c.position = m.position
            c.active = undefined
            if (this.pending?.node === m.node) this.resetDrag()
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
    if (active?.owner !== this.self) return
    const id = active.id
    if (ended) {
      this.previews?.cancel()
      this.previews = undefined
      this.send({ type: "drag.end", node, position, id })
      return
    }
    this.previews ??= new PreviewThrottle((latest) => {
      this.send({ type: "drag.preview", node, position: latest, id })
    }, this.previewMs)
    this.previews.push(position)
  }
}
