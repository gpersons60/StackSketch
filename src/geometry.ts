import type { Link, Point } from "./protocol.ts"

export const cardSize = { width: 226, height: 88 }
const halfWidth = cardSize.width / 2,
  halfHeight = cardSize.height / 2

type LabelBox = Point & { width: number }
const labelHeight = 26
const padding = 5

export function layoutConnections(links: readonly Link[], positions: ReadonlyMap<string, Point>, editing: ReadonlySet<string>) {
  const pairs = new Set(links.map((link) => link.source + ":" + link.target))
  const cards = [...positions.values()]
  const placed: LabelBox[] = []
  const result = new Map<string, ReturnType<typeof connectionGeometry>>()
  // UUID order gives every client the same priority, independent of arrival or selection order.
  for (const link of [...links].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const width = editing.has(link.id) ? 150 : link.label ? Math.min(150, link.label.length * 9 + 18) : 0
    const route = connectionGeometry(
      positions.get(link.source)!,
      positions.get(link.target)!,
      pairs.has(link.target + ":" + link.source),
      cards,
      width,
      link.source > link.target,
      placed,
    )
    result.set(link.id, route)
    if (width) placed.push({ ...route.label, width })
  }
  return result
}

// Clip a parallel lane to each card so reversing direction offsets both ends.
export function connectionGeometry(
  a: Point,
  b: Point,
  paired: boolean,
  obstacles: readonly Point[],
  labelWidth = 0,
  reverse = false,
  placed: readonly LabelBox[] = [],
) {
  const dx = b.x - a.x,
    dy = b.y - a.y
  const distance = Math.hypot(dx, dy)
  const ux = distance ? dx / distance : reverse ? -1 : 1,
    uy = distance ? dy / distance : 0
  const lane = paired ? 17 : 0
  const ox = -uy * lane,
    oy = ux * lane
  function boundary(p: Point, sign: number) {
    const x = ux * sign,
      y = uy * sign
    const t = Math.min(
      x ? (halfWidth - Math.sign(x) * ox) / Math.abs(x) : Infinity,
      y ? (halfHeight - Math.sign(y) * oy) / Math.abs(y) : Infinity,
    )
    return { x: p.x + halfWidth + ox + x * t, y: p.y + halfHeight + oy + y * t }
  }
  const overlap = Math.abs(dx) < cardSize.width + 8 && Math.abs(dy) < cardSize.height + 8
  const side = reverse ? 1 : -1
  const start = overlap ? { x: a.x + halfWidth - 30, y: a.y + halfHeight + side * halfHeight } : boundary(a, 1)
  const end = overlap ? { x: b.x + halfWidth + 30, y: b.y + halfHeight + side * halfHeight } : boundary(b, -1)
  const bend = overlap ? side * 140 : 0
  const path = overlap
    ? `M${start.x},${start.y} Q${(start.x + end.x) / 2},${(start.y + end.y) / 2 + bend} ${end.x},${end.y}`
    : `M${start.x},${start.y} L${end.x},${end.y}`
  function at(t: number) {
    return { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t + 2 * t * (1 - t) * bend }
  }
  let label = at(0.5)
  if (labelWidth) {
    const clearOfCards = (p: Point) =>
      !obstacles.some(
        (c) => Math.abs(c.x + halfWidth - p.x) < halfWidth + labelWidth / 2 + 4 && Math.abs(c.y + halfHeight - p.y) < halfHeight + 17,
      )
    const collision = (p: Point) =>
      placed.find((box) => Math.abs(box.x - p.x) < (box.width + labelWidth) / 2 + padding && Math.abs(box.y - p.y) < labelHeight + padding)
    const clear = (p: Point) => clearOfCards(p) && !collision(p)
    if (!clear(label)) {
      const alternatives = [0.35, 0.65, 0.2, 0.8].map(at)
      alternatives.push({ x: label.x, y: label.y - 66 }, { x: label.x, y: label.y + 66 })
      // Short vertical links may have no room to stagger along the path.
      const blocker = collision(label)
      if (blocker) {
        const gap = (blocker.width + labelWidth) / 2 + padding
        const offset = label.x < blocker.x ? -gap : gap
        alternatives.push({ x: blocker.x + offset, y: label.y }, { x: blocker.x - offset, y: label.y })
      }
      label = alternatives.find(clear) ?? (clearOfCards(label) ? label : (alternatives.find(clearOfCards) ?? label))
    }
  }
  return { path, label, start, end }
}
