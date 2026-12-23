import type { Point } from "./protocol.ts"

export const defaultPreviewMs = 33
export const intervals = [0, 16, 33, 50] as const

export class PreviewThrottle {
  private last?: Point
  private next = 0
  private pending?: Point
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private send: (point: Point) => void,
    private interval = defaultPreviewMs,
    private now = () => performance.now(),
  ) {}

  push(point: Point) {
    this.pending = point
    if (this.timer === undefined || this.now() >= this.next) this.flush()
  }

  private flush() {
    clearTimeout(this.timer)
    this.timer = undefined
    const point = this.pending
    if (!point) return
    const time = this.now()
    if (time < this.next) {
      this.timer = setTimeout(() => this.flush(), Math.ceil(this.next - time))
      return
    }
    this.pending = undefined
    if (this.last?.x === point.x && this.last.y === point.y) return
    this.last = point
    this.next = time + this.interval
    this.send(point)
  }

  cancel() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = undefined
    this.last = undefined
    this.next = 0
  }
}
