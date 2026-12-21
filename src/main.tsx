import { createRoot } from "react-dom/client"
import { useState, useRef, useLayoutEffect, type PointerEvent } from "react"
import { ReactFlow, Background, Controls, useReactFlow } from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import "./style.css"
import { normalizeLabel, kinds, type Component } from "./protocol.ts"
import { Session } from "./session.ts"

const room = /^#[\w-]{1,64}$/.test(location.hash) ? location.hash.slice(1) : crypto.randomUUID().slice(0, 8)
history.replaceState(null, "", "#" + room)
window.onhashchange = () => location.reload()
const app = document.getElementById("root")!
const root = createRoot(app)
const session = new Session(room, "Guest " + Math.floor(100 + Math.random() * 900), render)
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
  return (
    <nav aria-label="Add components">
      {kinds.map((kind) => (
        <button
          key={kind}
          disabled={!session.online}
          onClick={() => {
            const rect = document.querySelector("main")!.getBoundingClientRect()
            const center = flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
            session.send({ type: "component.create", kind, position: { x: center.x - 113, y: center.y - 44 } })
          }}
        >
          + {kind}
        </button>
      ))}
    </nav>
  )
}

const categories = { Server: "COMPUTE", Database: "STORAGE", Client: "FRONTEND", Queue: "MESSAGING" }
function selectLabel(input: HTMLInputElement | null) {
  input?.select()
}
function ComponentBox({ data }: { data: Component }) {
  const { id, kind, position, active } = data
  const draft = session.drafts.get(id)
  const flow = useReactFlow()
  const offset = useRef<{ x: number; y: number; id: number } | null>(null)
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button || offset.current || !session.start(id)) return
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
      className="box nodrag nopan"
      onPointerDown={start}
      onPointerMove={(e) => move(e, false)}
      onPointerUp={(e) => move(e, true)}
      onPointerCancel={() => {
        offset.current = null
        session.move(id, position, true)
      }}
    >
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
        <div
          className="label"
          data-editor={draft ? id : undefined}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation()
            if (!draft) session.edit(data)
          }}
        >
          {draft ? (
            <>
              <input
                aria-label="Component label"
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
              {(!normalizeLabel(draft.text) || draft.conflict) && (
                <span role="alert">
                  {!normalizeLabel(draft.text) && "Use 1–40 characters. "}
                  {draft.conflict && <>Name changed to “{data.label}”. Enter replaces it. Escape keeps it.</>}
                </span>
              )}
            </>
          ) : (
            <strong title={data.label}>{data.label}</strong>
          )}
        </div>
      </div>
      <button
        className="remove"
        aria-label={"Delete " + data.label}
        disabled={!session.online || !!active}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => session.send({ type: "component.delete", node: id })}
      >
        ×
      </button>
      {owner && <aside>{owner.id === session.self ? "You" : owner.name} · moving</aside>}
    </div>
  )
}
const nodeTypes = { component: ComponentBox }
function App() {
  const [copied, copy] = useState(false)
  const s = session
  const nodes = [...s.components.values()].map((c) => ({
    id: c.id,
    type: "component",
    initialWidth: 226,
    initialHeight: 88,
    position: s.pending?.node === c.id ? s.pending.position : (c.active?.position ?? c.position),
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
          <span className={s.online ? "on" : ""}>{s.online ? s.people.length + " online" : "Connecting…"}</span>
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
          nodesConnectable={false}
          elementsSelectable={false}
          defaultViewport={{ x: innerWidth / 2 - 113, y: (innerHeight - 68) / 2 - 44, zoom: 1 }}
          minZoom={0.3}
          maxZoom={2}
        >
          <CanvasCamera />
          <Background gap={22} size={1.3} color="#c3ccc9" />
          <Controls showInteractive={false} />
        </ReactFlow>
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
            The component you were editing was deleted.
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
