import { createServer } from "node:http"
import { createServer as createVite } from "vite"
import { attach } from "./rooms.ts"
const vite = await createVite({ server: { middlewareMode: true, hmr: false } })
const server = createServer(vite.middlewares)
attach(server)
server.listen(5173, "127.0.0.1", () => console.log("StackSketch  http://127.0.0.1:5173"))
