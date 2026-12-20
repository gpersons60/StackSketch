import { createRoot } from "react-dom/client"
import { useState, useRef, useLayoutEffect, type PointerEvent } from "react"
import { ReactFlow, Background, Controls, useReactFlow } from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import "./style.css"
import { Session } from "./session.ts"

const room = /^#[\w-]{1,64}$/.test(location.hash) ? location.hash.slice(1) : crypto.randomUUID().slice(0, 8)
history.replaceState(null, "", "#" + room)
window.onhashchange = () => location.reload()
const root = createRoot(document.getElementById("root")!)
const session = new Session(room, "Guest " + Math.floor(100 + Math.random() * 900), render)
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
  return null
}

function ServerBox() {
  const flow = useReactFlow()
  const offset = useRef<{ x: number; y: number; id: number } | null>(null)
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button || offset.current || !session.start()) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    offset.current = { x: p.x - session.position.x, y: p.y - session.position.y, id: e.pointerId }
  }
  function move(e: PointerEvent, ended: boolean) {
    const o = offset.current
    if (!o || o.id !== e.pointerId) return
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    session.move({ x: p.x - o.x, y: p.y - o.y }, ended)
    if (ended) offset.current = null
  }
  const owner = session.people.find((p) => p.id === session.active?.owner)
  return (
    <div
      className="box nodrag nopan"
      onPointerDown={start}
      onPointerMove={(e) => move(e, false)}
      onPointerUp={(e) => move(e, true)}
      onPointerCancel={() => {
        offset.current = null
        session.move(session.position, true)
      }}
    >
      <svg width="42" height="42" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="2">
        {[8, 22].map((y) => (
          <g key={y}>
            <rect x="6" y={y} width="28" height="10" rx="3" />
            <path d={`M11 ${y + 5}h3m3 0h2`} />
          </g>
        ))}
      </svg>
      <div>
        <small>COMPUTE</small>
        <strong>Server</strong>
      </div>
      <span className="grip">⠿</span>
      {owner && <aside>{owner.id === session.self ? "You" : owner.name} · moving</aside>}
    </div>
  )
}
const nodeTypes = { server: ServerBox }
function App() {
  const [copied, copy] = useState(false)
  const s = session
  const position = s.pending?.position ?? s.active?.position ?? s.position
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
          nodes={[{ id: "server", type: "server", initialWidth: 226, initialHeight: 88, position, data: { owner: s.active?.owner }, draggable: false }]}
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
          <p>Drag the server to move it for everyone.</p>
          <div className="people">
            {s.people.map((p) => (
              <span key={p.id}>
                {p.name}
                {p.id === s.self ? " (you)" : ""}
              </span>
            ))}
          </div>
        </section>
        <footer>In memory · Empty rooms expire after 30 min</footer>
      </main>
    </>
  )
}
function render() {
  root.render(<App />)
}
render()
