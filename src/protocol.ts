export type Point = { x: number; y: number }
export type Member = { id: string; name: string }
export type Drag = { id: string; owner: string; position: Point }
export const kinds = ["Server", "Database", "Client", "Queue"] as const
export type Kind = (typeof kinds)[number]
export type Component = { id: string; kind: Kind; label: string; labelRevision: number; position: Point; active?: Drag }
export type Link = { id: string; source: string; target: string; label: string; labelRevision: number }
export function normalizeLabel(value: unknown, optional = false) {
  if (typeof value !== "string") return undefined
  const label = value.trim()
  return (optional || label) && [...label].length <= 40 ? label : undefined
}
export type Request =
  | { type: "connection.create"; label?: string; deletionVersion: number; source: string; target: string }
  | { type: "connection.delete"; id: string }
  | { type: "connection.rename"; id: string; label: string; expectedRevision: number }
  | { type: "room.join"; room: string; name: string }
  | { type: "component.create"; kind: Kind; position: Point }
  | { type: "component.rename"; node: string; label: string; expectedRevision: number }
  | { type: "component.delete"; expectedCount: number; node: string }
  | { type: "drag.start"; node: string }
  | { type: "drag.preview" | "drag.end"; node: string; id: string; position: Point }
export type Update =
  | { type: "room.snapshot"; self: string; people: Member[]; components: Component[]; connections: Link[]; deletionVersion: number }
  | { type: "connection.created"; connection: Link }
  | { type: "connection.deleted"; deletionVersion: number; id: string }
  | { type: "connection.renamed"; id: string; label: string; labelRevision: number; author: string }
  | { type: "connection.renameRejected"; id: string; label: string; labelRevision: number; reason: "invalid" | "conflict" }
  | { type: "component.renamed"; node: string; label: string; labelRevision: number; author: string }
  | { type: "component.renameRejected"; node: string; label: string; labelRevision: number; reason: "invalid" | "conflict" }
  | { type: "component.created"; author: string; component: Component }
  | { type: "component.deleted" | "component.busy"; node: string }
  | { type: "room.people"; people: Member[] }
  | { type: "drag.granted" | "drag.denied"; node: string; active: Drag }
  | { type: "drag.preview" | "drag.committed" | "drag.cancelled"; node: string; position: Point; id: string }
