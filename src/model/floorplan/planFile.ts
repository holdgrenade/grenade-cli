/**
 * Pure: the plan file an agent traces a floor plan into (`<name>.plan.json`, beside the model it builds), and
 * `readPlan`, which checks one and says every problem with its place in the file. All positions are pixels of the
 * plan image, x to the right and y down; `scale` is metres per pixel. `grenade model guide` explains it to an agent.
 */

export const SIDES = ["N", "S", "E", "W"] as const;
export type Side = (typeof SIDES)[number];
/** The kinds of space the model tool knows (grenade-foundation BRIDGE.md "model", Spaces). */
export const KINDS = ["office", "conference", "coworking", "phone", "kitchen", "bathroom", "circulation", "other"] as const;
export type Kind = (typeof KINDS)[number];
export const FINISHES = ["carpet", "meeting", "tile", "stone", "none"] as const;
export type Finish = (typeof FINISHES)[number];
export const BLOCK_MATERIALS = ["white", "wall", "oak", "steel", "concrete"] as const;

export type Px = [number, number];
/** left, top, right, bottom. */
export type PxRect = [number, number, number, number];
export type DoorPlan = [number, number] | [number, number, "lift"];

export interface WallPlan {
  /** The side of its room the wall is on. */
  side: Side;
  from: Px;
  to: Px;
  kind?: "solid" | "glass";
  /** From and to along the wall: x for a wall that runs left to right, y for one that runs up and down. */
  doors?: DoorPlan[];
}

export interface OutsideWallPlan {
  /** The side of the building the wall is on. */
  side: Side;
  from: Px;
  to: Px;
  windows?: boolean;
}

export type FurniturePlan =
  /** A table with a chair on both long sides at each of `seats` (x for a table that runs left to right, else y). A bench is a white desk with screens; a table is oak. */
  | { type: "bench" | "table"; rect: PxRect; seats: number[]; top?: "white" | "oak"; monitors?: boolean; chairs?: "charcoal" | "fabric"; seatsAlong?: "x" | "y" }
  | { type: "sofa"; rect: PxRect; back?: Side }
  | { type: "armchair" | "toilet" | "basin"; at: Px; back?: Side }
  | { type: "coffeeTable"; at: Px; radius?: number; height?: number }
  | { type: "rug"; at: Px; radius: number }
  | { type: "counter"; rect: PxRect; sink?: boolean; cabinet?: Side }
  | { type: "fridge"; rect: PxRect }
  /** Two flights side by side and a landing: the first rises toward `up`. */
  | { type: "stairs"; rect: PxRect; up: Side }
  /** Anything else that is a box: a cabinet, a shaft, a screen wall. `height` in metres, the walls' when left out. */
  | { type: "block"; rect: PxRect; name: string; height?: number; material?: (typeof BLOCK_MATERIALS)[number] }
  /** A screen on a wall: `at` on the wall's line, `faces` the way it looks. */
  | { type: "screen"; at: Px; faces: Side; width?: number }
  | { type: "plant"; at: Px };

export const FURNITURE_TYPES = [
  "bench", "table", "sofa", "armchair", "coffeeTable", "rug", "counter", "fridge", "toilet", "basin", "stairs", "block", "screen", "plant",
] as const;

export interface RoomPlan {
  /** As the plan writes it; the first part of its objects' names. */
  name: string;
  kind: Kind;
  /** The area printed on the plan, in m². */
  area?: number;
  rects: PxRect[];
  /** Its floor. Left out: carpet in an office, the meeting carpet in a conference room, tile in a bathroom, stone in a kitchen, else the bare floor. */
  finish?: Finish;
  walls?: WallPlan[];
  furniture?: FurniturePlan[];
  /** Only when the plan says a number other than the chairs drawn. */
  seats?: number;
  available?: boolean;
  price?: string;
}

export interface FloorPlan {
  label: string;
  /** Metres per pixel of the plan image. */
  scale: number;
  /** The building's south-west (bottom left) corner. */
  origin: Px;
  /** Metres; 2.7 when left out. */
  wallHeight?: number;
  /** How many floors above the first of the file; its place in the list when left out. */
  level?: number;
  exterior?: OutsideWallPlan[];
  columns?: PxRect[];
  rooms: RoomPlan[];
}

export interface PlanFile {
  version: 1;
  /** The model's file name, without an ending. */
  name: string;
  floors: FloorPlan[];
}

/** A plan file that cannot be built: every problem, each a place in the file and what is wrong there. */
export class PlanProblems extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join("\n"));
    this.name = "PlanProblems";
  }
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNumbers = (v: unknown, length: number): v is number[] => Array.isArray(v) && v.length === length && v.every(isNumber);
const oneOf = (v: unknown, list: readonly string[]): boolean => typeof v === "string" && list.includes(v);
const show = (v: unknown): string => JSON.stringify(v) ?? "nothing";

/** The plan file in `text`, or `PlanProblems` with all that is wrong with it. */
export function readPlan(text: string): PlanFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new PlanProblems([`not JSON: ${error instanceof Error ? error.message : String(error)}`]);
  }
  const problems: string[] = [];
  const say = (where: string, what: string): void => void problems.push(`${where}\n    ${what}`);
  if (!isObject(json)) throw new PlanProblems(["the file is not an object: {\"version\": 1, \"name\": …, \"floors\": […]}"]);
  if (json["version"] !== 1) say("version", `${show(json["version"])} is not a version this builder reads: 1`);
  if (typeof json["name"] !== "string" || !/^[\w][\w .-]*$/.test(json["name"])) say("name", `${show(json["name"])} is not a file name: letters, digits, spaces, "-", "_" and "."`);
  const floors = json["floors"];
  if (!Array.isArray(floors) || floors.length === 0) say("floors", "is not a list of one floor or more");
  else floors.forEach((floor, i) => checkFloor(floor, `floors[${i}]`, say));
  if (problems.length > 0) throw new PlanProblems(problems);
  return json as unknown as PlanFile;
}

type Say = (where: string, what: string) => void;

function checkFloor(floor: unknown, at: string, say: Say): void {
  if (!isObject(floor)) return say(at, "is not an object");
  if (typeof floor["label"] !== "string" || floor["label"] === "") say(at, `label ${show(floor["label"])} is not a name ("2nd Floor")`);
  if (!isNumber(floor["scale"]) || floor["scale"] <= 0) say(at, `scale ${show(floor["scale"])} is not metres per pixel (0.0265)`);
  if (!isNumbers(floor["origin"], 2)) say(at, `origin ${show(floor["origin"])} is not a pixel [x, y]: the building's bottom left corner`);
  for (const key of ["wallHeight", "level"]) if (floor[key] !== undefined && !isNumber(floor[key])) say(at, `${key} ${show(floor[key])} is not a number`);
  if (isNumber(floor["wallHeight"]) && (floor["wallHeight"] < 2.2 || floor["wallHeight"] > 8)) say(at, `wallHeight ${floor["wallHeight"]} is not a wall's height in metres (2.2 to 8)`);
  const exterior = floor["exterior"] ?? [];
  if (!Array.isArray(exterior)) say(at, "exterior is not a list of walls");
  else exterior.forEach((wall, i) => checkWall(wall, `${at}\n    exterior[${i}]`, say, false));
  const columns = floor["columns"] ?? [];
  if (!Array.isArray(columns)) say(at, "columns is not a list of rects");
  else columns.forEach((rect, i) => checkRect(rect, `${at}\n    columns[${i}]`, say));
  const rooms = floor["rooms"];
  if (!Array.isArray(rooms) || rooms.length === 0) return say(at, "rooms is not a list of one room or more");
  const names = new Set<string>();
  rooms.forEach((room, i) => {
    const name = isObject(room) && typeof room["name"] === "string" ? room["name"] : "";
    const where = `${at}.rooms[${i}]${name ? ` "${name}"` : ""}`;
    if (name && names.has(name)) say(where, "has the name of an earlier room: its objects are told apart by it");
    names.add(name);
    checkRoom(room, where, say);
  });
}

function checkRect(rect: unknown, at: string, say: Say): void {
  if (!isNumbers(rect, 4)) return say(at, `${show(rect)} is not a rect [left, top, right, bottom]`);
  const [left, top, right, bottom] = rect as PxRect;
  if (left >= right || top >= bottom) say(at, `${show(rect)} has no size: left is under right, top under bottom (y grows downward)`);
}

function checkWall(wall: unknown, at: string, say: Say, inside: boolean): void {
  if (!isObject(wall)) return say(at, "is not an object");
  if (!oneOf(wall["side"], SIDES)) say(at, `side ${show(wall["side"])} is not a side: ${SIDES.join(", ")}`);
  const { from, to } = wall;
  if (!isNumbers(from, 2) || !isNumbers(to, 2)) return say(at, `from ${show(from)} to ${show(to)} are not two pixels [x, y]`);
  const [x0, y0, x1, y1] = [from[0]!, from[1]!, to[0]!, to[1]!];
  if ((x0 === x1) === (y0 === y1)) return say(at, `from [${x0},${y0}] to [${x1},${y1}] is not straight (walls run along x or y)`);
  if (!inside) {
    if (wall["windows"] !== undefined && typeof wall["windows"] !== "boolean") say(at, `windows ${show(wall["windows"])} is not true or false`);
    return;
  }
  if (wall["kind"] !== undefined && !oneOf(wall["kind"], ["solid", "glass"])) say(at, `kind ${show(wall["kind"])} is not a wall: solid, glass`);
  const doors = wall["doors"] ?? [];
  if (!Array.isArray(doors)) return say(at, "doors is not a list");
  const [low, high] = y0 === y1 ? [Math.min(x0, x1), Math.max(x0, x1)] : [Math.min(y0, y1), Math.max(y0, y1)];
  doors.forEach((door, i) => {
    const where = `${at}.doors[${i}]: ${show(door)}`;
    const ok = Array.isArray(door) && (door.length === 2 || (door.length === 3 && door[2] === "lift")) && isNumber(door[0]) && isNumber(door[1]);
    if (!ok) return say(where, "is not a door: [from, to] along the wall, or [from, to, \"lift\"]");
    const [a, b] = [Math.min(door[0], door[1]), Math.max(door[0], door[1])];
    if (a === b) say(where, "has no width");
    else if (a < low || b > high) say(where, `ends past its wall (${low} to ${high})`);
  });
}

function checkRoom(room: unknown, at: string, say: Say): void {
  if (!isObject(room)) return say(at, "is not an object");
  if (typeof room["name"] !== "string" || room["name"] === "") say(at, "has no name");
  else if (room["name"].includes(" · ")) say(at, 'name holds " · ", which parts a room\'s name from its object\'s');
  if (!oneOf(room["kind"], KINDS)) say(at, `kind ${show(room["kind"])} is not a kind: ${KINDS.join(", ")}`);
  if (room["finish"] !== undefined && !oneOf(room["finish"], FINISHES)) say(at, `finish ${show(room["finish"])} is not a floor: ${FINISHES.join(", ")}`);
  for (const key of ["area", "seats"]) if (room[key] !== undefined && (!isNumber(room[key]) || (room[key] as number) < 0)) say(at, `${key} ${show(room[key])} is not a number`);
  if (room["available"] !== undefined && typeof room["available"] !== "boolean") say(at, `available ${show(room["available"])} is not true or false`);
  if (room["price"] !== undefined && typeof room["price"] !== "string") say(at, `price ${show(room["price"])} is not words ("$1,450/mo")`);
  const rects = room["rects"];
  if (!Array.isArray(rects) || rects.length === 0) say(at, "has no rect: rects is a list of [left, top, right, bottom]");
  else rects.forEach((rect, i) => checkRect(rect, `${at}\n    rects[${i}]`, say));
  const walls = room["walls"] ?? [];
  if (!Array.isArray(walls)) say(at, "walls is not a list");
  else walls.forEach((wall, i) => checkWall(wall, `${at}\n    walls[${i}]`, say, true));
  const furniture = room["furniture"] ?? [];
  if (!Array.isArray(furniture)) say(at, "furniture is not a list");
  else furniture.forEach((piece, i) => checkFurniture(piece, `${at}\n    furniture[${i}]`, say));
}

const WITH_RECT = ["bench", "table", "sofa", "counter", "fridge", "stairs", "block"];

function checkFurniture(piece: unknown, at: string, say: Say): void {
  if (!isObject(piece)) return say(at, "is not an object");
  const type = piece["type"];
  if (!oneOf(type, FURNITURE_TYPES)) return say(at, `type ${show(type)} is not one the builder draws: ${FURNITURE_TYPES.join(", ")}`);
  const where = `${at} (${type as string})`;
  if (WITH_RECT.includes(type as string)) checkRect(piece["rect"], `${where}.rect`, say);
  else if (!isNumbers(piece["at"], 2)) say(where, `at ${show(piece["at"])} is not a pixel [x, y]`);
  for (const key of ["back", "up", "faces", "cabinet"]) if (piece[key] !== undefined && !oneOf(piece[key], SIDES)) say(where, `${key} ${show(piece[key])} is not a side: ${SIDES.join(", ")}`);
  for (const key of ["radius", "height", "width"]) if (piece[key] !== undefined && (!isNumber(piece[key]) || (piece[key] as number) <= 0)) say(where, `${key} ${show(piece[key])} is not a size`);
  if (type === "bench" || type === "table") {
    const seats = piece["seats"];
    if (!Array.isArray(seats) || !seats.every(isNumber)) say(where, `seats ${show(seats)} is not a list of pixels along the table, one per pair of chairs`);
    if (piece["seatsAlong"] !== undefined && !oneOf(piece["seatsAlong"], ["x", "y"])) say(where, `seatsAlong ${show(piece["seatsAlong"])} is not x or y`);
    if (piece["top"] !== undefined && !oneOf(piece["top"], ["white", "oak"])) say(where, `top ${show(piece["top"])} is not white or oak`);
    if (piece["chairs"] !== undefined && !oneOf(piece["chairs"], ["charcoal", "fabric"])) say(where, `chairs ${show(piece["chairs"])} is not charcoal or fabric`);
  }
  if (type === "stairs" && piece["up"] === undefined) say(where, "has no up: the side its first flight rises toward");
  if (type === "screen" && piece["faces"] === undefined) say(where, "has no faces: the side it looks toward");
  if (type === "rug" && piece["radius"] === undefined) say(where, "has no radius, in pixels");
  if (type === "block") {
    if (typeof piece["name"] !== "string" || piece["name"] === "") say(where, 'has no name ("cabinet")');
    if (piece["material"] !== undefined && !oneOf(piece["material"], BLOCK_MATERIALS)) say(where, `material ${show(piece["material"])} is not one of ${BLOCK_MATERIALS.join(", ")}`);
  }
}
