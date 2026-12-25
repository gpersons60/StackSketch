import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { attach } from "./rooms.ts"

export function productionServer(dist = new URL("./dist/", import.meta.url)) {
  const manifest = JSON.parse(readFileSync(new URL(".vite/manifest.json", dist), "utf8"))
  const entry = manifest["index.html"]
  const html = readFileSync(new URL("index.html", dist))
  const assets = new Map<string, { body: Buffer; type: string }>()
  for (const file of [entry.file, ...entry.css]) {
    if (!/^assets\/[\w-]+-[\w-]+\.(js|css)$/.test(file)) throw new Error("Unexpected build asset")
    assets.set("/" + file, { body: readFileSync(new URL(file, dist)), type: file.endsWith(".js") ? "text/javascript" : "text/css" })
  }

  let stopping = false
  const server = createServer((req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Cache-Control", "no-store")
    if (stopping) return res.writeHead(503).end()
    if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405, { Allow: "GET, HEAD" }).end()
    const path = req.url!.split("?", 1)[0]
    if (path === "/health") return res.writeHead(200, { "Content-Type": "text/plain" }).end("ok")
    if (path === "/" || path === "/index.html")
      return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" }).end(html)
    const asset = assets.get(path)
    if (!asset) return res.writeHead(404).end()
    res
      .writeHead(200, { "Content-Type": asset.type + "; charset=utf-8", "Cache-Control": "public, max-age=31536000, immutable" })
      .end(asset.body)
  })
  const sockets = attach(server, { production: true })
  function shutdown() {
    if (stopping) return
    stopping = true
    server.close()
    sockets.close()
    for (const client of sockets.clients) client.close(1001, "Server shutting down")
    setTimeout(() => {
      for (const client of sockets.clients) client.terminate()
      server.closeAllConnections()
    }, 5000).unref()
  }
  return { server, shutdown }
}

if (import.meta.main) {
  const { server, shutdown } = productionServer()
  process.on("SIGTERM", shutdown)
  process.on("SIGINT", shutdown)
  server.listen(Number(process.env.PORT ?? 10000), "0.0.0.0", () => {
    const address = server.address()
    if (address && typeof address !== "string") console.log("StackSketch listening on port", address.port)
  })
}
