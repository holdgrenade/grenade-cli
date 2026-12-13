/**
 * Pure: what `grenade model guide` prints, for an agent asked to make a 3D model from a floor plan: the method, the
 * plan file's format, each furniture type's fields, and a whole plan file as an example. It is the one place the
 * method is written, and it is released with the builder it describes.
 */
import { EXAMPLE_PLAN } from "./examplePlan.js";
import { AREA_TOLERANCE } from "./planChecks.js";
import { FURNITURE_TYPES, KINDS, type PlanFile } from "./planFile.js";

export const GUIDE = `A 3D model from a floor plan

You trace the plan into a plan file. \`grenade model build\` draws it. Do not write geometry of your own: every
Grenade model has the same walls, glass and furniture, and the build checks your trace.

Method
1 Read the image. Note its width and height in pixels: every position you write is a pixel of it, x to the right,
  y down.
2 Find the scale, metres per pixel. From areas printed on the plan: the square root of a room's area in m² over its
  area in pixels². Do it for two rooms or more; they should agree. Or from a dimension string. Say which you used.
3 Trace in this order: the outside walls, each room's rects, its walls with their doors, then furniture where the
  plan draws it. A seat is a chair on the plan: count them, never guess a number.
4 Name each room as the plan does ("F2_PO07" is "PO07" on the floor "2nd Floor"). Give it a kind:
  ${KINDS.join(", ")}. Keep a label in another language; say what it means in your report.
5 Write \`area\` when the plan prints one. Write \`available\` and \`price\` only when the person gave them. Never
  invent either.
6 Build with --top and --over, draw the top view to a PNG with a headless browser, and look at it. A wall beside its
  line on the plan is traced wrong: fix it. Fix every area warning (a room more than ${AREA_TOLERANCE * 100}% off). Build again.
7 End with what the plan did not say and you chose: which walls are glass, where the windows are, the wall height,
  what you left out or drew as something else.

The plan file: <name>.plan.json, in a folder \`grenade model\` prints
  {"version": 1, "name": "office-floor", "floors": [{
    "label": "2nd Floor", "scale": 0.0265, "origin": [12, 745], "wallHeight": 2.7,
    "exterior": [{"side": "N", "from": [12, 42], "to": [735, 42], "windows": true}],
    "columns": [[300, 185, 328, 213]],
    "rooms": [{"name": "PO07", "kind": "office", "area": 34,
      "rects": [[12, 42, 300, 213]],
      "walls": [{"side": "E", "from": [300, 42], "to": [300, 213]},
                {"side": "S", "from": [260, 213], "to": [300, 213], "kind": "glass", "doors": [[263, 297]]}],
      "furniture": [{"type": "bench", "rect": [22, 105, 148, 150], "seats": [40, 82, 124]}]}]}]}

  origin      the building's bottom left (south-west) corner, a pixel. North is up on the image.
  rects       [left, top, right, bottom]. A room that is not a box has several. Trace to the middle of its walls.
  exterior    the outside walls. side: N, S, E, W, the side of the building. windows: true where the plan shows them.
  walls       a room's inside walls; a wall two rooms share belongs to one of them only. side: the side of that room
              it is on. kind: solid (when left out) or glass. Walls run along x or y: draw a slanted one as the
              nearest straight one and say so.
  doors       [from, to] along the wall (x for a wall drawn left to right, y for one drawn up and down), or
              [from, to, "lift"] for a lift's doors.
  finish      a room's floor: carpet, meeting, tile, stone, none. Left out, it follows the kind.
  seats       only when the plan gives a number other than the chairs drawn.
  furniture   ${FURNITURE_TYPES.join(" ")}
              \`grenade model guide furniture\` has each one's fields.
  floors      one per plan image, each with its own scale and origin; they stack in the order written.

Build
  grenade model build office-floor.plan.json --top top.svg --over plan.jpg
  writes office-floor.glb and office-floor.json (the names file) beside the plan file, and the Grenade app shows the
  model. To change a model the person commented on, change the plan file and build again.

A whole example
  grenade model guide example    the plan file of a 19 × 19 m office floor: nine offices, a meeting room, two shared
                                 tables, a living area, a pantry, bathrooms, stairs and three lifts
`;

export const FURNITURE_GUIDE = `Furniture of a plan file. Positions, rects and radii are pixels of the plan image; heights and widths are metres.

  bench        {"type": "bench", "rect": […], "seats": [40, 82, 124]}
               A white desk with screens and a chair on both long sides at each seat: x for a desk drawn left to
               right, y for one drawn up and down. So three seats are six chairs. "monitors": false for none;
               "seatsAlong": "x" or "y" when the desk is nearly square; "top": "oak"; "chairs": "fabric".
  table        as bench: an oak table with no screens (a meeting table, a shared table).
  sofa         {"type": "sofa", "rect": […], "back": "N"}        back: the side its back is on
  armchair     {"type": "armchair", "at": [x, y], "back": "S"}
  coffeeTable  {"type": "coffeeTable", "at": [x, y], "radius": 11, "height": 0.34}
  rug          {"type": "rug", "at": [x, y], "radius": 41}       round
  counter      {"type": "counter", "rect": […], "sink": true, "cabinet": "W"}   cabinet: the side its wall cabinet is on
  fridge       {"type": "fridge", "rect": […]}
  toilet       {"type": "toilet", "at": [x, y], "back": "S"}
  basin        {"type": "basin", "at": [x, y], "back": "N"}
  stairs       {"type": "stairs", "rect": […], "up": "W"}        two flights side by side and a landing, to the
                                                                 floor above; up: the side the first flight rises toward
  block        {"type": "block", "rect": […], "name": "cabinet", "height": 1.1, "material": "white"}
               Any other box: a cabinet, a shaft, a locker, a screen wall. It is named as you name it. Left out, its
               height is the walls'. material: white, wall, oak, steel, concrete.
  screen       {"type": "screen", "at": [x, y], "faces": "N", "width": 1.4}     at: on its wall's line
  plant        {"type": "plant", "at": [x, y]}

Something the plan draws that is none of these: the nearest one, or a block, and say so in your report.
`;

/** A plan file as text an agent can read and copy: a line per wall or piece of furniture, numbers kept together. */
export function planText(plan: PlanFile): string {
  const inline = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
    if (typeof value !== "object" || value === null) return JSON.stringify(value);
    return `{${Object.entries(value).map(([key, v]) => `${JSON.stringify(key)}: ${inline(v)}`).join(", ")}}`;
  };
  const list = (key: string, items: readonly unknown[] | undefined, indent: string): string[] =>
    items && items.length > 0 ? [`${indent}"${key}": [\n${items.map((item) => `${indent}  ${inline(item)}`).join(",\n")}\n${indent}]`] : [];
  const floors = plan.floors.map((floor) => {
    const { exterior, columns, rooms, ...head } = floor;
    const roomTexts = rooms.map((room) => {
      const { walls, furniture, ...first } = room;
      const parts = [`        ${inline(first).slice(1, -1)}`, ...list("walls", walls, "        "), ...list("furniture", furniture, "        ")];
      return `      {\n${parts.join(",\n")}\n      }`;
    });
    const parts = [`    ${inline(head).slice(1, -1)}`, ...list("exterior", exterior, "    "), ...(columns ? [`    "columns": ${inline(columns)}`] : []), `    "rooms": [\n${roomTexts.join(",\n")}\n    ]`];
    return `  {\n${parts.join(",\n")}\n  }`;
  });
  return `{"version": ${plan.version}, "name": ${JSON.stringify(plan.name)}, "floors": [\n${floors.join(",\n")}\n]}\n`;
}

export const exampleText = (): string => planText(EXAMPLE_PLAN);
