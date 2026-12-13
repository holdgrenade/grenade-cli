/**
 * Pure: from the pixels of a floor's plan image (x right, y down) to the model's metres (east, north) and back.
 * The floor's `origin` pixel is the model's (0, 0).
 */
import type { FloorPlan, PxRect } from "./planFile.js";

/** A rect on the floor, in metres. */
export interface Box {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface PlanScale {
  /** Metres per pixel. */
  readonly metres: number;
  east(px: number): number;
  north(py: number): number;
  box(rect: PxRect): Box;
  /** Back to the plan image, for the top view. */
  px(east: number): number;
  py(north: number): number;
}

export function planScale(floor: Pick<FloorPlan, "scale" | "origin">): PlanScale {
  const [ox, oy] = floor.origin;
  const s = floor.scale;
  const east = (px: number): number => (px - ox) * s;
  const north = (py: number): number => (oy - py) * s;
  return {
    metres: s,
    east,
    north,
    box: ([left, top, right, bottom]) => ({ west: east(left), south: north(bottom), east: east(right), north: north(top) }),
    px: (e) => ox + e / s,
    py: (n) => oy - n / s,
  };
}
