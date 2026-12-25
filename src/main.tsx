import { createRoot } from "react-dom/client"
import { useState, useRef, useLayoutEffect, type PointerEvent } from "react"
import {
  Handle,
  Position,
  BaseEdge,
  EdgeLabelRenderer,
  MarkerType,
  type EdgeProps,
  ReactFlow,
  Background,
  Controls,
  useReactFlow,
} from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import "./style.css"
import { normalizeLabel, kinds, type Component, type Link } from "./protocol.ts"
import { cardSize, layoutConnections } from "./geometry.ts"
import { Session } from "./session.ts"

const room = /^#[\w-]{1,64}$/.test(location.hash) ? location.hash.slice(1) : crypto.randomUUID().slice(0, 8)
history.replaceState(null, "", "#" + room)
window.onhashchange = () => location.reload()
const app = document.getElementById("root")!
const root = createRoot(app)
declare const __PREVIEW_MS__: number
const session = new Session(
  room,
  "Guest " + Math.floor(100 + Math.random() * 900),
  render,
  typeof __PREVIEW_MS__ === "undefined" ? undefined : __PREVIEW_MS__,
)
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) session.dispose()
})
app.addEventListener(
  "click",
  (event) => {
    const editor = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-editor]") : null
    for (const id of session.drafts.keys()) {
      if (id !== editor?.dataset.editor) session.save(id)
    }
  },
  true,
)

function CanvasCamera() {
  const flow = useReactFlow()
  useLayoutEffect(() => {
    const canvas = document.querySelector("main")!
    let width = canvas.clientWidth
    let height = canvas.clientHeight
    const observer = new ResizeObserver(() => {
      const nextWidth = canvas.clientWidth
      const nextHeight = canvas.clientHeight
      if (!nextWidth || !nextHeight || (width === nextWidth && height === nextHeight)) return
      const { x, y, zoom } = flow.getViewport()
      void flow.setViewport({ x: x + (nextWidth - width) / 2, y: y + (nextHeight - height) / 2, zoom })
      width = nextWidth
      height = nextHeight
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [flow])
  const reveal = session.reveal
  useLayoutEffect(() => {
    if (!reveal) return
    const card = session.components.get(reveal)
    if (!card) return
    session.reveal = undefined
    const nav = document.querySelector("nav")!.getBoundingClientRect()
    const canvas = document.querySelector("main")!.getBoundingClientRect()
    const { x, y, zoom } = flow.getViewport()
    const left = x + card.position.x * zoom,
      top = y + card.position.y * zoom
    const dx = Math.max(12 - left, Math.min(0, canvas.width - left - cardSize.width * zoom - 12))
    const dy = Math.max(32 - top, Math.min(0, nav.top - canvas.top - top - cardSize.height * zoom - 16))
    if (dx || dy) void flow.setViewport({ x: x + dx, y: y + dy, zoom })
  }, [reveal, flow])
  return (
    <nav aria-label="Add components">
      {kinds.map((kind) => (
        <button
          key={kind}
          disabled={!session.online || !!session.connecting || session.confirming}
          onClick={() => {
            const rect = document.querySelector("main")!.getBoundingClientRect()
            const center = flow.screenToFlowPosition({
              x: rect.left + rect.width / 2,
              y: (rect.top + document.querySelector("nav")!.getBoundingClientRect().top) / 2,
            })
            session.send({ type: "component.create", kind, position: { x: center.x - 113, y: center.y - 44 } })
          }}
        >
          + {kind}
        </button>
      ))}
      <button
        disabled={!session.online || !!session.connecting || session.confirming}
        onClick={() => {
          session.connecting = { label: "" }
          selectItem()
        }}
      >
        Connect
      </button>
    </nav>
  )
}

const categories = { Server: "COMPUTE", Database: "STORAGE", Client: "FRONTEND", Queue: "MESSAGING" }
function selectLabel(input: HTMLInputElement | null) {
  input?.select()
}
function Label({ data }: { data: Component | Link }) {
  const { id } = data
  const edge = "source" in data
  const draft = session.drafts.get(id)
  const invalid = draft && normalizeLabel(draft.text, edge) === undefined
  return (
    <div
      className="label"
      data-editor={draft ? id : undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation()
        if (!draft && !session.connecting && !session.confirming) session.edit(data)
      }}
    >
      {draft ? (
        <>
          <input
            aria-label={edge ? "Connection label" : "Component label"}
            autoFocus
            ref={selectLabel}
            readOnly={draft.saving || !session.online}
            value={draft.text}
            onChange={(e) => {
              draft.text = e.target.value
              render()
            }}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.nativeEvent.isComposing || draft.saving) return
              if (e.key === "Enter") session.save(id, data.labelRevision)
              if (e.key === "Escape") {
                session.drafts.delete(id)
                render()
              }
            }}
          />
          {(invalid || draft.conflict) && (
            <span role="alert">
              {invalid && (edge ? "Use up to 40 characters. " : "Use 1–40 characters. ")}
              {draft.conflict && <>Name changed to “{data.label || "Unlabelled"}”. Enter replaces it. Escape keeps it.</>}
            </span>
          )}
        </>
      ) : (
        <strong title={data.label}>{data.label || "Add label"}</strong>
      )}
    </div>
  )
}

function ComponentBox({ data }: { data: Component }) {
  const { id, kind, position, active } = data
  const flow = useReactFlow()
  const offset = useRef<{ x: number; y: number; id: number } | null>(null)
  useLayoutEffect(() => {
    if (session.pending?.node !== id) offset.current = null
  })
  function start(e: PointerEvent<HTMLDivElement>) {
    if (session.connecting || session.confirming || e.button || offset.current || !session.start(id)) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    offset.current = { x: p.x - position.x, y: p.y - position.y, id: e.pointerId }
  }
  function move(e: PointerEvent, ended: boolean) {
    const o = offset.current
    if (!o || o.id !== e.pointerId) return
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    session.move(id, { x: p.x - o.x, y: p.y - o.y }, ended)
    if (ended) offset.current = null
  }
  const owner = session.people.find((p) => p.id === active?.owner)
  return (
    <div
      className={
        "box nodrag nopan" +
        (session.connecting ? " choosing" : "") +
        (session.connecting?.source === id || session.selected === id ? " chosen" : "")
      }
      onClick={(event) => {
        if (event.target instanceof HTMLInputElement || session.confirming) return
        const d = session.connecting
        if (!d) return selectItem(id)
        if (!d.source) d.source = id
        else if (!d.target && d.source !== id) d.target = id
        render()
      }}
      onPointerDown={start}
      onPointerMove={(e) => move(e, false)}
      onPointerUp={(e) => move(e, true)}
      onPointerCancel={() => {
        offset.current = null
        session.move(id, position, true)
      }}
    >
      {/* React Flow measures these anchors on mount. The custom edge computes the visible endpoints. */}
      <Handle type="source" position={Position.Right} isConnectable={false} style={{ visibility: "hidden" }} />
      <Handle type="target" position={Position.Left} isConnectable={false} style={{ visibility: "hidden" }} />
      <svg width="42" height="42" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="2">
        {kind === "Database" && (
          <>
            <ellipse cx="20" cy="10" rx="13" ry="5" />
            <path d="M7 10v20a13 5 0 0 0 26 0V10M7 20a13 5 0 0 0 26 0" />
          </>
        )}
        {kind === "Client" && (
          <>
            <rect x="5" y="7" width="30" height="21" rx="3" />
            <path d="M20 28v6m-9 0h18" />
          </>
        )}
        {kind === "Queue" && <path d="M3 10h8v20H3zM16 10h8v20h-8zM29 10h8v20h-8z" />}
        {kind === "Server" &&
          [8, 22].map((y) => (
            <g key={y}>
              <rect x="6" y={y} width="28" height="10" rx="3" />
              <path d={`M11 ${y + 5}h3m3 0h2`} />
            </g>
          ))}
      </svg>
      <div className="caption">
        <small>{categories[kind]}</small>
        <Label data={data} />
      </div>
      {owner && <aside>{owner.id === session.self ? "You" : owner.name} · moving</aside>}
    </div>
  )
}
function ConnectionPath(props: EdgeProps) {
  const { id, markerEnd, style } = props
  const {
    link,
    path,
    label: { x, y },
  } = props.data as { link: Link; path: string; label: { x: number; y: number } }
  const editing = session.drafts.has(id)
  return (
    <>
      <BaseEdge path={path} markerEnd={markerEnd} style={style} interactionWidth={20} />
      {(link.label || editing) && (
        <EdgeLabelRenderer>
          <div
            className={"link-label nodrag nopan" + (editing ? " editing" : "")}
            style={{ transform: "translate(-50%, -50%) translate(" + x + "px, " + y + "px)" }}
            onClick={(e) => {
              e.stopPropagation()
              selectItem(id)
            }}
          >
            <Label data={link} />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}
function selectItem(id?: string) {
  if (id && (!session.online || session.connecting || session.confirming)) return
  session.selected = id
  session.confirming = false
  render()
}
function cancel() {
  session.connecting = undefined
  session.confirming = false
  render()
}
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && (session.connecting || session.confirming)) {
    cancel()
    return
  }
  if (e.target instanceof Element && e.target.closest("input,textarea,[contenteditable]")) return
  if (session.online && session.selected && !session.connecting && (e.key === "Delete" || e.key === "Backspace")) {
    e.preventDefault()
    session.confirming = true
    render()
  }
})
function ConnectionForm() {
  const d = session.connecting!
  const from = d.source && session.components.get(d.source)
  const to = d.target && session.components.get(d.target)
  const label = normalizeLabel(d.label, true)
  const duplicate = [...session.connections.values()].some((edge) => edge.source === d.source && edge.target === d.target)
  return (
    <form
      className="link-tools connect-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (!from || !to || duplicate || label === undefined || !session.online) return
        session.send({ type: "connection.create", source: from.id, target: to.id, label, deletionVersion: session.deletionVersion })
        cancel()
      }}
    >
      {from && to ? (
        <>
          <div className="direction">
            <span>
              From <b>{from.label}</b>
            </span>
            <button
              type="button"
              aria-label="Swap direction"
              onClick={() => {
                ;[d.source, d.target] = [d.target, d.source]
                render()
              }}
            >
              ⇄
            </button>
            <span>
              To <b>{to.label}</b>
            </span>
          </div>
          <input
            autoFocus
            aria-label="Optional connection label"
            placeholder="Optional label"
            value={d.label}
            onChange={(e) => {
              d.label = e.target.value
              render()
            }}
          />
          {duplicate && <span role="alert">Already connected in this direction.</span>}
          {label === undefined && <span role="alert">Use up to 40 characters.</span>}
          <button disabled={!session.online || duplicate || label === undefined}>Create</button>
        </>
      ) : (
        <span>{from ? "Select a destination for " + from.label : "Select a source component"}</span>
      )}
      <button type="button" onClick={cancel}>
        Cancel
      </button>
    </form>
  )
}
function ItemTools({ item }: { item: Link | Component }) {
  const edge = "source" in item
  const count = edge ? 0 : [...session.connections.values()].filter((c) => c.source === item.id || c.target === item.id).length
  const disabled = !session.online || (!edge && !!item.active)
  const name = edge
    ? session.components.get(item.source)?.label +
      " → " +
      session.components.get(item.target)?.label +
      (item.label ? " (" + item.label + ")" : "")
    : item.label
  return (
    <div className="link-tools" role={session.confirming ? "dialog" : "group"}>
      {session.confirming ? (
        <>
          <span>
            Delete “{name}”? {!edge && `This removes ${count} connection${count === 1 ? "" : "s"}.`}
          </span>
          <button onClick={cancel}>Cancel</button>
          <button
            disabled={disabled}
            onClick={() => {
              session.send(edge ? { type: "connection.delete", id: item.id } : { type: "component.delete", node: item.id, expectedCount: count })
            }}
          >
            Confirm delete
          </button>
        </>
      ) : (
        <>
          <button disabled={!session.online} onClick={() => session.edit(item)}>
            {item.label ? "Edit label" : "Add label"}
          </button>
          <button
            disabled={disabled}
            onClick={() => {
              session.confirming = true
              render()
            }}
          >
            Delete {edge ? "connection" : "component"}
          </button>
        </>
      )}
    </div>
  )
}
const edgeTypes = { connection: ConnectionPath }
const nodeTypes = { component: ComponentBox }
function App() {
  const [copied, copy] = useState(false)
  const s = session
  const status = s.online
    ? s.people.length + " online"
    : s.status === "rejected"
      ? "Connection rejected"
      : s.status === "reconnecting"
        ? "Reconnecting…"
        : "Connecting…"
  const selected = s.selected && (s.connections.get(s.selected) ?? s.components.get(s.selected))
  const positions = new Map(
    [...s.components.values()].map((c) => [c.id, s.pending?.node === c.id ? s.pending.position : (c.active?.position ?? c.position)]),
  )
  const links = [...s.connections.values()]
  const routes = layoutConnections(links, positions, new Set(s.drafts.keys()))
  const edges = links.map((link) => {
    const active = link.id === s.selected
    const color = active ? "#0b7956" : "#526564"
    return {
      id: link.id,
      source: link.source,
      target: link.target,
      type: "connection",
      selected: active,
      data: {
        link: { ...link },
        ...routes.get(link.id)!,
      },
      style: { stroke: color, strokeWidth: active ? 3 : 2 },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
    }
  })
  const nodes = [...s.components.values()].map((c) => ({
    id: c.id,
    type: "component",
    initialWidth: cardSize.width,
    initialHeight: cardSize.height,
    measured: cardSize,
    position: positions.get(c.id)!,
    data: { ...c },
    draggable: false,
  }))
  return (
    <>
      <header>
        <b>
          <i>S</i>StackSketch
        </b>
        <span className="room">Room / {room}</span>
        <div className="right">
          <span role="status" className={s.online ? "on" : ""}>
            {status}
          </span>
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(location.href)
                copy(true)
                setTimeout(() => copy(false), 1600)
              } catch {
                prompt("Room link", location.href)
              }
            }}
          >
            {copied ? "Link copied" : "Copy link ↗"}
          </button>
        </div>
      </header>
      <main>
        <ReactFlow
          nodes={nodes}
          nodeTypes={nodeTypes}
          edges={edges}
          edgeTypes={edgeTypes}
          deleteKeyCode={null}
          nodesConnectable={false}
          onPaneClick={() => {
            if (!session.confirming) selectItem()
          }}
          onEdgeClick={(event, edge) => {
            selectItem(edge.id)
            if (event.currentTarget instanceof SVGElement) event.currentTarget.focus()
          }}
          onEdgeDoubleClick={(_, edge) => {
            const link = s.connections.get(edge.id)
            if (link && !s.connecting && !s.confirming) s.edit(link)
          }}
          elementsSelectable={false}
          defaultViewport={{ x: innerWidth / 2 - 113, y: (innerHeight - 68) / 2 - 44, zoom: 1 }}
          minZoom={0.3}
          maxZoom={2}
        >
          <CanvasCamera />
          <Background gap={22} size={1.3} color="#c3ccc9" />
          <Controls showInteractive={false} fitViewOptions={{ padding: { bottom: "190px", top: "36px", left: "36px", right: "36px" } }} />
        </ReactFlow>
        {s.connecting ? <ConnectionForm /> : selected && <ItemTools item={selected} />}
        <section>
          <small>01 / ARCHITECTURE</small>
          <h1>Shared workspace</h1>
          <p>Drag a component to move it for everyone.</p>
          <div className="people">
            {s.people.map((p) => (
              <span key={p.id}>
                {p.name}
                {p.id === s.self ? " (you)" : ""}
              </span>
            ))}
          </div>
        </section>
        {s.deletionNotice && (
          <div className="notice" role="status">
            {s.deletedKind === "endpoint"
              ? "A selected component was deleted. Connection cancelled."
              : `The ${s.deletedKind} you were editing was deleted.`}
          </div>
        )}
        <footer>In memory · Empty rooms expire after 30 min</footer>
      </main>
    </>
  )
}
function render() {
  root.render(<App />)
}
render()
