/**
 * Pure: what `grenade model build` says about a built floor: each room's traced area against the area its plan
 * prints, and its seats. A plan's area is measured inside the walls, so the traced one is the room's rects less half
 * a partition on each side. A room more than a tenth off is a wrong rect; every room off the same way is a wrong scale.
 */
import { seatsOf, outline, type BuiltFloor } from "./buildFloor.js";
import type { PxRect, RoomPlan } from "./planFile.js";
import { PARTITION } from "./walls.js";

export const AREA_TOLERANCE = 0.1;

export function tracedArea(room: RoomPlan, metresPerPixel: number): number {
  const inside = (rect: PxRect): number =>
    Math.max(0, (rect[2] - rect[0]) * metresPerPixel - PARTITION) * Math.max(0, (rect[3] - rect[1]) * metresPerPixel - PARTITION);
  return room.rects.reduce((sum, rect) => sum + inside(rect), 0);
}

export interface RoomCheck {
  room: RoomPlan;
  traced: number;
  seats: number;
  /** Traced over printed, less one: 0.13 is 13% over. Null with no printed area. */
  off: number | null;
}

export function checkRooms(floor: BuiltFloor): RoomCheck[] {
  return floor.plan.rooms.map((room) => {
    const traced = tracedArea(room, floor.plan.scale);
    return { room, traced, seats: seatsOf(room, floor.mesh), off: room.area ? traced / room.area - 1 : null };
  });
}

const isOff = (check: RoomCheck): boolean => check.off !== null && Math.abs(check.off) > AREA_TOLERANCE;

/** How many rooms of the floor are off by more than the tolerance. */
export function roomsOff(floor: BuiltFloor): number {
  return checkRooms(floor).filter(isOff).length;
}

/** The lines `grenade model build` prints for a floor. */
export function floorReport(floor: BuiltFloor): string[] {
  const { plan } = floor;
  const checks = checkRooms(floor);
  const [left, top, right, bottom] = outline(plan);
  const size = `${((right - left) * plan.scale).toFixed(1)} × ${((bottom - top) * plan.scale).toFixed(1)} m`;
  const lines = [`${plan.label}  scale ${plan.scale} m/px  ${size}`, ""];
  const wide = Math.max(4, ...checks.map((c) => c.room.name.length));
  const m2 = (v: number, digits: number): string => `${v.toFixed(digits)} m²`.padStart(9);
  lines.push(`${"room".padEnd(wide)}  ${"plan".padStart(9)}  ${"traced".padStart(9)}  seats`);
  for (const check of checks.filter((c) => c.off !== null)) {
    const pct = Math.round(Math.abs(check.off ?? 0) * 100);
    const verdict = isOff(check) ? `${pct}% ${(check.off ?? 0) > 0 ? "over" : "under"}` : "ok";
    lines.push(`${check.room.name.padEnd(wide)}  ${m2(check.room.area ?? 0, 0)}  ${m2(check.traced, 1)}  ${String(check.seats).padStart(5)}  ${verdict}`);
  }
  for (const check of checks.filter((c) => c.off === null)) {
    lines.push(`${check.room.name.padEnd(wide)}  ${"—".padStart(9)}  ${m2(check.traced, 1)}  ${String(check.seats).padStart(5)}`);
  }
  const off = checks.filter(isOff);
  if (off.length > 0) {
    lines.push("", `${off.length} ${off.length === 1 ? "room is" : "rooms are"} off by more than ${AREA_TOLERANCE * 100}%.`);
    for (const check of off) {
      const want = Math.round((check.room.area ?? 0) / (plan.scale * plan.scale));
      const have = Math.round(check.room.rects.reduce((sum, r) => sum + (r[2] - r[0]) * (r[3] - r[1]), 0));
      lines.push(`  ${check.room.name}: its rects cover ${have} px²; the plan's ${check.room.area} m² is about ${want} px² at this scale`);
    }
    const withArea = checks.filter((c) => c.off !== null);
    const sameWay = off.every((c) => (c.off ?? 0) > 0) || off.every((c) => (c.off ?? 0) < 0);
    if (off.length >= 3 && sameWay && off.length * 2 > withArea.length) lines.push("Most rooms are off the same way: the scale is wrong, not the rooms.");
  }
  return lines;
}
