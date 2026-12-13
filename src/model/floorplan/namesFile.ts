/**
 * Pure: the names file beside a floor-plan model (`<name>.json`; grenade-foundation BRIDGE.md "model"): each floor's
 * objects by their number, and its spaces, each room's name, kind and floor in metres east and north.
 */
import type { BuiltFloor } from "./buildFloor.js";

export function namesFile(floors: readonly BuiltFloor[]): string {
  const round = (v: number): number => Number(v.toFixed(2));
  const groups = Object.fromEntries(
    floors.map(({ plan, scale, mesh }) => [
      plan.label,
      {
        label: plan.label,
        objects: mesh.objects,
        spaces: plan.rooms.map((room) => ({
          name: room.name,
          kind: room.kind,
          rects: room.rects.map((rect) => {
            const b = scale.box(rect);
            return [round(b.west), round(b.south), round(b.east), round(b.north)];
          }),
          ...(room.seats !== undefined ? { seats: room.seats } : {}),
          ...(room.available !== undefined ? { available: room.available } : {}),
          ...(room.price !== undefined ? { price: room.price } : {}),
        })),
      },
    ]),
  );
  return JSON.stringify({ version: 1, groups });
}
