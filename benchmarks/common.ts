import { mkdir, writeFile } from "node:fs/promises"
import { cpus, release } from "node:os"

export function option(name: string, fallback: number, integer = false) {
  const n = Number(process.env[name] ?? fallback)
  if (!Number.isFinite(n) || n <= 0 || (integer && !Number.isInteger(n))) throw new Error("Invalid " + name)
  return n
}
export const trials = option("TRIALS", 3, true)
export const round = (n: number) => Number(n.toFixed(3))

export async function save(name: string, data: object) {
  const date = new Date().toISOString()
  const directory = new URL("./results/", import.meta.url)
  await mkdir(directory, { recursive: true })
  const file = new URL(name + "-" + date.replaceAll(":", "-") + ".json", directory)
  const environment = { node: process.version, platform: process.platform, arch: process.arch, release: release(), cpu: cpus()[0]?.model }
  await writeFile(file, JSON.stringify({ date, environment, trials, ...data }, null, 2) + "\n")
  console.log(file.pathname)
}
