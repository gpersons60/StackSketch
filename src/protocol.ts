export type Point = { x: number; y: number }
export type Member = { id: string; name: string }
export type Drag = { id: string; owner: string; position: Point }
export type Request =
  | { type: "room.join"; room: string; name: string }
  | { type: "drag.start"; node: "server" }
  | { type: "drag.preview" | "drag.end"; id: string; position: Point }
export type Update =
  | { type: "room.snapshot"; self: string; people: Member[]; position: Point; active?: Drag }
  | { type: "room.people"; people: Member[] }
  | { type: "drag.granted" | "drag.denied"; active: Drag }
  | { type: "drag.preview" | "drag.committed" | "drag.cancelled"; position: Point; id: string }
