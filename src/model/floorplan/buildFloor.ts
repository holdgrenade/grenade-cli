/**
 * Pure: one floor of a plan file as a mesh with named objects. In order: the floor slab, the outside walls, the
 * columns, then each room's floor finish, walls and furniture. A room's name starts each of its objects' names,
 * which is how the model tool knows what is in a space.
 */
import { drawFurniture } from "./furniture.js";
import { FloorMesh, type Material } from "./mesh.js";
import type { DoorPlan, Finish, FloorPlan, Kind, OutsideWallPlan, Px, RoomPlan, Side, WallPlan } from "./planFile.js";
import { planScale, type PlanScale } from "./planScale.js";
import { drawWall, PARTITION, type Wall } from "./walls.js";

export const WALL_HEIGHT = 2.7;
/** From one floor to the next, in a file of several. */
export const FLOOR_TO_FLOOR = 3.6;

const COMPASS = { N: "north", S: "south", E: "east", W: "west" } as const;
const FINISH_OF: Record<Kind, Finish> = {
  office: "carpet", phone: "carpet", conference: "meeting", bathroom: "tile", kitchen: "stone", coworking: "none", circulation: "none", other: "none",
};
const FINISH_MATERIAL: Record<Exclude<Finish, "none">, Material> = { carpet: "carpet", meeting: "carpet_meet", tile: "tile", stone: "stone" };

export interface BuiltFloor {
  plan: FloorPlan;
  scale: PlanScale;
  mesh: FloorMesh;
  /** Metres above the file's first floor. */
  height: number;
}

export function buildFloor(plan: FloorPlan, index: number): BuiltFloor {
  const scale = planScale(plan);
  const mesh = new FloorMesh();
  const wallHeight = plan.wallHeight ?? WALL_HEIGHT;

  mesh.room = "Floor";
  mesh.object("slab");
  const edge = outline(plan);
  mesh.box("floor", scale.east(edge[0]) - 0.25, scale.east(edge[2]) + 0.25, scale.north(edge[3]) - 0.25, scale.north(edge[1]) + 0.25, -0.25, 0);

  mesh.room = "Exterior";
  for (const wall of plan.exterior ?? []) drawWall(mesh, outsideWall(wall, scale), wallHeight);

  mesh.room = "Structure";
  for (const rect of plan.columns ?? []) {
    const b = scale.box(rect);
    mesh.object("column");
    mesh.box("concrete", b.west, b.east, b.south, b.north, 0, wallHeight);
  }

  for (const room of plan.rooms) {
    mesh.room = room.name;
    const finish = room.finish ?? FINISH_OF[room.kind];
    if (finish !== "none") {
      mesh.object(finish === "carpet" || finish === "meeting" ? "carpet" : "floor");
      for (const rect of room.rects) {
        const b = scale.box(rect);
        mesh.box(FINISH_MATERIAL[finish], b.west + PARTITION / 2, b.east - PARTITION / 2, b.south + PARTITION / 2, b.north - PARTITION / 2, 0, 0.008);
      }
    }
    for (const wall of room.walls ?? []) drawWall(mesh, insideWall(wall, scale), wallHeight);
    for (const piece of room.furniture ?? []) drawFurniture(mesh, piece, scale, wallHeight);
  }
  return { plan, scale, mesh, height: (plan.level ?? index) * FLOOR_TO_FLOOR };
}

/** The pixels the floor covers [left, top, right, bottom]: its outside walls', else its rooms'. */
export function outline(plan: FloorPlan): [number, number, number, number] {
  const points: Px[] = (plan.exterior ?? []).flatMap((w) => [w.from, w.to]);
  if (points.length === 0) for (const room of plan.rooms) for (const [l, t, r, b] of room.rects) points.push([l, t], [r, b]);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** A wall's line in metres: which way it runs, where, and its two ends in order. */
function line(from: Px, to: Px, scale: PlanScale): Pick<Wall, "eastWest" | "c" | "a" | "b"> {
  const eastWest = from[1] === to[1];
  const ends = eastWest ? [scale.east(from[0]), scale.east(to[0])] : [scale.north(from[1]), scale.north(to[1])];
  return { eastWest, c: eastWest ? scale.north(from[1]) : scale.east(from[0]), a: Math.min(...ends), b: Math.max(...ends) };
}

function insideWall(wall: WallPlan, scale: PlanScale): Wall {
  const at = line(wall.from, wall.to, scale);
  const along = at.eastWest ? scale.east : scale.north;
  const doors = (wall.doors ?? [])
    .map((door: DoorPlan) => {
      const ends = [along(door[0]), along(door[1])];
      return { a: Math.min(...ends), b: Math.max(...ends), lift: door[2] === "lift" };
    })
    .sort((p, q) => p.a - q.a);
  return { ...at, side: COMPASS[wall.side], kind: wall.kind ?? "solid", doors, out: 1 };
}

function outsideWall(wall: OutsideWallPlan, scale: PlanScale): Wall {
  const out: Record<Side, 1 | -1> = { N: 1, E: 1, S: -1, W: -1 };
  return { ...line(wall.from, wall.to, scale), side: COMPASS[wall.side], kind: wall.windows ? "windows" : "outside", doors: [], out: out[wall.side] };
}

/** How many a room seats: what its plan says, else the chairs drawn in it. */
export function seatsOf(room: RoomPlan, mesh: FloorMesh): number {
  return room.seats ?? mesh.count(room.name, "chair");
}
