/**
 * Pure: the furniture of a floor-plan model, one function per type of the plan file, drawn in metres. Each piece is
 * one object of its room, except a table's chairs and a counter's sink and wall cabinet, which are their own.
 */
import type { FloorMesh, Material } from "./mesh.js";
import type { FurniturePlan, Side } from "./planFile.js";
import type { Box, PlanScale } from "./planScale.js";

export function drawFurniture(mesh: FloorMesh, piece: FurniturePlan, scale: PlanScale, wallHeight: number): void {
  switch (piece.type) {
    case "bench":
    case "table":
      return table(mesh, piece, scale);
    case "sofa":
      return sofa(mesh, scale.box(piece.rect), piece.back ?? "N");
    case "armchair":
      return armchair(mesh, scale.east(piece.at[0]), scale.north(piece.at[1]), piece.back ?? "S");
    case "toilet":
      return toilet(mesh, scale.east(piece.at[0]), scale.north(piece.at[1]), piece.back ?? "S");
    case "basin":
      return basin(mesh, scale.east(piece.at[0]), scale.north(piece.at[1]), piece.back ?? "N");
    case "coffeeTable": {
      const [x, y, height] = [scale.east(piece.at[0]), scale.north(piece.at[1]), piece.height ?? 0.34];
      mesh.object("coffee table");
      mesh.cylinder("oak", x, y, height - 0.04, height, piece.radius === undefined ? 0.3 : piece.radius * scale.metres);
      mesh.cylinder("black", x, y, 0, height - 0.04, 0.04, 6);
      return;
    }
    case "rug":
      mesh.object("rug");
      return mesh.cylinder("rug", scale.east(piece.at[0]), scale.north(piece.at[1]), 0, 0.01, piece.radius * scale.metres, 28);
    case "counter":
      return counter(mesh, scale.box(piece.rect), piece.sink ?? false, piece.cabinet);
    case "fridge": {
      const b = scale.box(piece.rect);
      mesh.object("fridge");
      return mesh.box("steel", b.west, b.east, b.south, b.north, 0, 1.9);
    }
    case "stairs":
      return stairs(mesh, scale.box(piece.rect), piece.up, wallHeight);
    case "block": {
      const b = scale.box(piece.rect);
      mesh.object(piece.name);
      return mesh.box(piece.material ?? "white", b.west, b.east, b.south, b.north, 0, piece.height ?? wallHeight);
    }
    case "screen": {
      const at = placed(mesh, scale.east(piece.at[0]), scale.north(piece.at[1]), opposite(piece.faces));
      const half = (piece.width ?? 1.4) / 2;
      mesh.object("screen");
      at("black", -half, half, -0.1, -0.06, 1.1, 1.9);
      at("screen", -half + 0.05, half - 0.05, -0.105, -0.1, 1.15, 1.85);
      return;
    }
    case "plant": {
      const [x, y] = [scale.east(piece.at[0]), scale.north(piece.at[1])];
      mesh.object("plant");
      mesh.cylinder("white", x, y, 0, 0.4, 0.17);
      mesh.cylinder("plant", x, y, 0.4, 1.3, 0.3, 8);
      return;
    }
  }
}

/** One step toward a side, east and north. */
const TOWARD: Record<Side, readonly [number, number]> = { N: [0, 1], S: [0, -1], E: [1, 0], W: [-1, 0] };
const opposite = (side: Side): Side => ({ N: "S", S: "N", E: "W", W: "E" })[side] as Side;

/** A chair at (x, y) whose sitter looks toward `looks`. */
function chair(mesh: FloorMesh, x: number, y: number, looks: Side, material: Material): void {
  mesh.object("chair");
  mesh.box(material, x - 0.22, x + 0.22, y - 0.22, y + 0.22, 0.42, 0.48);
  mesh.cylinder("black", x, y, 0, 0.42, 0.03, 6);
  mesh.cylinder("black", x, y, 0, 0.03, 0.22, 10);
  const [dx, dy] = TOWARD[opposite(looks)];
  const [bx, by] = [x + dx * 0.21, y + dy * 0.21];
  if (dx !== 0) mesh.box(material, bx - 0.025, bx + 0.025, y - 0.21, y + 0.21, 0.48, 0.88);
  else mesh.box(material, x - 0.21, x + 0.21, by - 0.025, by + 0.025, 0.48, 0.88);
}

function table(mesh: FloorMesh, piece: Extract<FurniturePlan, { type: "bench" | "table" }>, scale: PlanScale): void {
  const b = scale.box(piece.rect);
  const bench = piece.type === "bench";
  const eastWest = piece.seatsAlong ? piece.seatsAlong === "x" : b.east - b.west >= b.north - b.south;
  const chairs = piece.chairs ?? "charcoal";
  mesh.object(bench ? "desk" : "table");
  mesh.box(piece.top ?? (bench ? "white" : "oak"), b.west, b.east, b.south, b.north, 0.71, 0.74);
  for (const x of [b.west + 0.08, b.east - 0.12]) for (const y of [b.south + 0.08, b.north - 0.12]) mesh.box("black", x, x + 0.04, y, y + 0.04, 0, 0.71);
  if (piece.monitors ?? bench) {
    for (const seat of piece.seats) {
      for (const sign of [-1, 1]) {
        if (eastWest) {
          const [m, c] = [scale.east(seat), (b.south + b.north) / 2 + sign * 0.1];
          mesh.box("black", m - 0.27, m + 0.27, c - 0.01, c + 0.01, 0.84, 1.16);
          mesh.box("black", m - 0.06, m + 0.06, c - 0.05, c + 0.05, 0.74, 0.84);
        } else {
          const [m, c] = [scale.north(seat), (b.west + b.east) / 2 + sign * 0.1];
          mesh.box("black", c - 0.01, c + 0.01, m - 0.27, m + 0.27, 0.84, 1.16);
          mesh.box("black", c - 0.05, c + 0.05, m - 0.06, m + 0.06, 0.74, 0.84);
        }
      }
    }
  }
  for (const seat of piece.seats) {
    if (eastWest) {
      chair(mesh, scale.east(seat), b.north + 0.3, "S", chairs);
      chair(mesh, scale.east(seat), b.south - 0.3, "N", chairs);
    } else {
      chair(mesh, b.west - 0.3, scale.north(seat), "E", chairs);
      chair(mesh, b.east + 0.3, scale.north(seat), "W", chairs);
    }
  }
}

function counter(mesh: FloorMesh, b: Box, sink: boolean, cabinet: Side | undefined): void {
  mesh.object("counter");
  mesh.box("white", b.west, b.east, b.south, b.north, 0, 0.88);
  mesh.box("stone", b.west - 0.01, b.east + 0.01, b.south - 0.01, b.north + 0.01, 0.88, 0.91);
  const [cx, cy] = [(b.west + b.east) / 2, (b.south + b.north) / 2];
  const northSouth = b.north - b.south >= b.east - b.west;
  if (sink) {
    mesh.object("sink");
    if (northSouth) mesh.box("steel", b.west + 0.12, b.east - 0.12, cy - 0.25, cy + 0.25, 0.9, 0.915);
    else mesh.box("steel", cx - 0.25, cx + 0.25, b.south + 0.12, b.north - 0.12, 0.9, 0.915);
    mesh.cylinder("steel", northSouth ? b.west + 0.1 : cx, northSouth ? cy : b.north - 0.1, 0.91, 1.2, 0.015, 6);
  }
  if (cabinet) {
    mesh.object("wall cabinet");
    const deep = 0.35;
    if (cabinet === "W") mesh.box("white", b.west, b.west + deep, b.south, b.north, 1.5, 2.2);
    else if (cabinet === "E") mesh.box("white", b.east - deep, b.east, b.south, b.north, 1.5, 2.2);
    else if (cabinet === "S") mesh.box("white", b.west, b.east, b.south, b.south + deep, 1.5, 2.2);
    else mesh.box("white", b.west, b.east, b.north - deep, b.north, 1.5, 2.2);
  }
}

/** Two flights of nine steps and a half landing, to the floor above: the first rises toward `up`, the second comes back beside it. */
function stairs(mesh: FloorMesh, b: Box, up: Side, wallHeight: number): void {
  const eastWest = up === "E" || up === "W";
  const [length, width] = eastWest ? [b.east - b.west, b.north - b.south] : [b.north - b.south, b.east - b.west];
  // t: metres along the rise from the foot; s: metres across, from the first flight's outer side.
  const put = (t0: number, t1: number, s0: number, s1: number, z0: number, z1: number): void => {
    if (up === "W") mesh.box("concrete", b.east - t0, b.east - t1, b.south + s0, b.south + s1, z0, z1);
    else if (up === "E") mesh.box("concrete", b.west + t0, b.west + t1, b.south + s0, b.south + s1, z0, z1);
    else if (up === "N") mesh.box("concrete", b.east - s0, b.east - s1, b.south + t0, b.south + t1, z0, z1);
    else mesh.box("concrete", b.east - s0, b.east - s1, b.north - t0, b.north - t1, z0, z1);
  };
  const steps = 9;
  const rise = wallHeight / (steps * 2);
  const landing = Math.min(width / 2, length * 0.45);
  const flight = length - landing;
  const tread = flight / steps;
  const half = width / 2;
  mesh.object("steps");
  for (let k = 0; k < steps; k++) put(k * tread, (k + 1) * tread, 0, half - 0.05, 0, (k + 1) * rise);
  put(flight, length, 0, width, steps * rise - 0.15, steps * rise);
  for (let k = 0; k < steps; k++) {
    const top = (steps + k + 1) * rise;
    put(flight - k * tread, flight - (k + 1) * tread, half + 0.05, width, top - 0.3, top);
  }
  mesh.object("handrail");
  const rail = (t0: number, t1: number, s0: number, s1: number): void => {
    if (up === "W") mesh.box("steel", b.east - t0, b.east - t1, b.south + s0, b.south + s1, 0.9, 0.95);
    else if (up === "E") mesh.box("steel", b.west + t0, b.west + t1, b.south + s0, b.south + s1, 0.9, 0.95);
    else if (up === "N") mesh.box("steel", b.east - s0, b.east - s1, b.south + t0, b.south + t1, 0.9, 0.95);
    else mesh.box("steel", b.east - s0, b.east - s1, b.north - t0, b.north - t1, 0.9, 0.95);
  };
  rail(0, flight, half - 0.02, half + 0.02);
}

/** Draws boxes around (x, y) for a piece whose back is toward `back`: `u` across it, `v` toward its back. */
function placed(mesh: FloorMesh, x: number, y: number, back: Side) {
  const [bx, by] = TOWARD[back];
  return (material: Material, u0: number, u1: number, v0: number, v1: number, z0: number, z1: number): void =>
    mesh.box(material, x + u0 * by + v0 * bx, x + u1 * by + v1 * bx, y - u0 * bx + v0 * by, y - u1 * bx + v1 * by, z0, z1);
}

function armchair(m: FloorMesh, x: number, y: number, back: Side): void {
  const at = placed(m, x, y, back);
  m.object("armchair");
  at("fabric", -0.38, 0.38, -0.38, 0.38, 0.12, 0.42);
  at("fabric", -0.38, 0.38, 0.26, 0.38, 0.42, 0.78);
  at("fabric", -0.38, -0.28, -0.38, 0.26, 0.42, 0.6);
  at("fabric", 0.28, 0.38, -0.38, 0.26, 0.42, 0.6);
  at("cushion", -0.27, 0.27, -0.36, 0.25, 0.42, 0.48);
}

function toilet(m: FloorMesh, x: number, y: number, back: Side): void {
  const [bx, by] = TOWARD[back];
  m.object("toilet");
  placed(m, x, y, back)("white", -0.19, 0.19, 0.16, 0.34, 0, 0.8);
  m.cylinder("white", x - bx * 0.02, y - by * 0.02, 0, 0.4, 0.19, 12);
}

function basin(m: FloorMesh, x: number, y: number, back: Side): void {
  const at = placed(m, x, y, back);
  m.object("basin");
  at("white", -0.3, 0.3, -0.22, 0.2, 0.78, 0.86);
  at("white", -0.06, 0.06, -0.1, 0.2, 0, 0.78);
  at("steel", -0.02, 0.02, 0.12, 0.16, 0.86, 1.0);
}

function sofa(m: FloorMesh, b: Box, back: Side): void {
  const eastWest = back === "N" || back === "S";
  const [hw, hd] = eastWest ? [(b.east - b.west) / 2, (b.north - b.south) / 2] : [(b.north - b.south) / 2, (b.east - b.west) / 2];
  const at = placed(m, (b.west + b.east) / 2, (b.south + b.north) / 2, back);
  m.object("sofa");
  at("sofa", -hw, hw, -hd, hd, 0.1, 0.42);
  at("sofa", -hw, hw, hd - 0.2, hd, 0.42, 0.8);
  at("sofa", -hw, -hw + 0.15, -hd, hd - 0.2, 0.42, 0.6);
  at("sofa", hw - 0.15, hw, -hd, hd - 0.2, 0.42, 0.6);
  at("cushion", -hw + 0.17, hw - 0.17, -hd + 0.03, hd - 0.22, 0.42, 0.5);
}
