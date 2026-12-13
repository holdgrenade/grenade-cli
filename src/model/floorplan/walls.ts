/**
 * Pure: the walls of a floor-plan model, in metres. A wall is one object: a solid partition, a glass front (black
 * frame, a pane per bay), or an outside wall with or without windows; each with its doors.
 */
import type { FloorMesh } from "./mesh.js";

/** A partition's thickness. A room's printed area is measured inside it (`planChecks.ts`). */
export const PARTITION = 0.1;
const OUTSIDE = 0.25;
const DOOR_HEAD = 2.1;

export interface Wall {
  /** What the object is called after: "wall north", "glass front west". */
  side: "north" | "south" | "east" | "west";
  kind: "solid" | "glass" | "outside" | "windows";
  /** The line runs east-west, at north `c`; else north-south, at east `c`. */
  eastWest: boolean;
  c: number;
  /** Its ends along the line, `a` under `b`. */
  a: number;
  b: number;
  /** Openings along the line, in order. */
  doors: { a: number; b: number; lift: boolean }[];
  /** For an outside wall: +1 when outside lies north or east of the line, else -1. */
  out: 1 | -1;
}

export function drawWall(mesh: FloorMesh, wall: Wall, height: number): void {
  const label = wall.kind === "glass" ? "glass front" : "wall";
  mesh.object(`${label} ${wall.side}${wall.doors.length > 0 ? " with door" : ""}`);
  if (wall.kind === "outside") outsideWall(mesh, wall, height);
  else if (wall.kind === "windows") windowWall(mesh, wall, height);
  else if (wall.kind === "glass") glassFront(mesh, wall, height);
  else solidWall(mesh, wall, height);
}

/** The stretches of a wall between its doors. */
function spans(wall: Wall): [number, number][] {
  const out: [number, number][] = [];
  let at = wall.a;
  for (const door of wall.doors) {
    out.push([at, door.a]);
    at = door.b;
  }
  out.push([at, wall.b]);
  return out.filter(([s0, s1]) => s1 - s0 > 0.01);
}

function solidWall(mesh: FloorMesh, wall: Wall, height: number): void {
  const { eastWest: ew, c } = wall;
  const h = PARTITION / 2;
  for (const [s0, s1] of spans(wall)) mesh.along("wall", ew, c, s0, s1, -h, h, 0, height);
  for (const door of wall.doors) {
    mesh.along("wall", ew, c, door.a, door.b, -h, h, DOOR_HEAD, height);
    if (door.lift) {
      const middle = (door.a + door.b) / 2;
      mesh.along("black", ew, c, door.a, door.b, -h - 0.01, h + 0.01, 2.05, DOOR_HEAD);
      mesh.along("steel", ew, c, door.a, middle - 0.005, -0.02, 0.02, 0, 2.05);
      mesh.along("steel", ew, c, middle + 0.005, door.b, -0.02, 0.02, 0, 2.05);
    } else {
      mesh.along("door", ew, c, door.a + 0.02, door.b - 0.02, -0.02, 0.02, 0, DOOR_HEAD);
      mesh.along("steel", ew, c, door.b - 0.16, door.b - 0.06, -0.06, 0.06, 1.0, 1.03);
    }
  }
}

function glassFront(mesh: FloorMesh, wall: Wall, height: number): void {
  const { eastWest: ew, c } = wall;
  for (const [s0, s1] of spans(wall)) {
    mesh.along("frame", ew, c, s0, s1, -0.025, 0.025, 0, 0.05);
    mesh.along("frame", ew, c, s0, s1, -0.025, 0.025, height - 0.05, height);
    mesh.along("glass", ew, c, s0, s1, -0.006, 0.006, 0.05, height - 0.05);
    const bays = Math.max(1, Math.round((s1 - s0) / 1.2));
    for (let k = 0; k <= bays; k++) {
      const m = s0 + ((s1 - s0) * k) / bays;
      mesh.along("frame", ew, c, Math.max(s0, m - 0.02), Math.min(s1, m + 0.02), -0.025, 0.025, 0, height);
    }
  }
  for (const door of wall.doors) {
    mesh.along("frame", ew, c, door.a, door.a + 0.04, -0.03, 0.03, 0, height);
    mesh.along("frame", ew, c, door.b - 0.04, door.b, -0.03, 0.03, 0, height);
    mesh.along("frame", ew, c, door.a, door.b, -0.03, 0.03, DOOR_HEAD, DOOR_HEAD + 0.05);
    mesh.along("frame", ew, c, door.a, door.b, -0.025, 0.025, height - 0.05, height);
    mesh.along("glass", ew, c, door.a + 0.04, door.b - 0.04, -0.006, 0.006, 0, DOOR_HEAD);
    mesh.along("glass", ew, c, door.a + 0.04, door.b - 0.04, -0.006, 0.006, DOOR_HEAD + 0.05, height - 0.05);
    mesh.along("steel", ew, c, door.b - 0.14, door.b - 0.11, -0.05, 0.05, 0.9, 1.3);
  }
}

/** Across the line: from it to the outside face. */
function depth(wall: Wall): [number, number] {
  return wall.out > 0 ? [0, OUTSIDE] : [-OUTSIDE, 0];
}

/** An east-west outside wall runs past its ends, to close the building's corners. */
function outsideWall(mesh: FloorMesh, wall: Wall, height: number): void {
  const [d0, d1] = depth(wall);
  const past = wall.eastWest ? OUTSIDE : 0;
  mesh.along("render", wall.eastWest, wall.c, wall.a - past, wall.b + past, d0, d1, 0, height);
}

function windowWall(mesh: FloorMesh, wall: Wall, height: number): void {
  const { eastWest: ew, c, a, b, out } = wall;
  const [d0, d1] = depth(wall);
  const [sill, head, pier] = [0.9, Math.min(2.4, height - 0.3), 0.25];
  const bays = Math.max(1, Math.round((b - a) / 1.9));
  const bay = (b - a) / bays;
  if (ew) {
    mesh.along("render", ew, c, a - OUTSIDE, a, d0, d1, 0, height);
    mesh.along("render", ew, c, b, b + OUTSIDE, d0, d1, 0, height);
  }
  mesh.along("render", ew, c, a, b, d0, d1, 0, sill);
  mesh.along("render", ew, c, a, b, d0, d1, head, height);
  for (let k = 0; k < bays; k++) {
    const [m0, m1] = [a + k * bay, a + (k + 1) * bay];
    const middle = (m0 + m1) / 2;
    mesh.along("render", ew, c, m0, m0 + pier, d0, d1, sill, head);
    mesh.along("render", ew, c, m1 - pier, m1, d0, d1, sill, head);
    mesh.along("glass", ew, c, m0 + pier, m1 - pier, out * 0.12, out * 0.13, sill, head);
    mesh.along("frame", ew, c, middle - 0.02, middle + 0.02, out * 0.09, out * 0.16, sill, head);
    for (const z of [sill, head - 0.05]) mesh.along("frame", ew, c, m0 + pier, m1 - pier, out * 0.09, out * 0.16, z, z + 0.05);
  }
}
