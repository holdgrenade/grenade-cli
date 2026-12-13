/**
 * Pure: a built floor seen from straight above, as an SVG in the pixels of its plan image, so the image can lie
 * under it: a wall traced in the right place covers the plan's own line, and one that is off shows beside it. Over
 * the image the walls and columns are drawn red.
 */
import type { BuiltFloor } from "./buildFloor.js";
import { MATERIALS } from "./mesh.js";

export interface PlanImage {
  /** "image/jpeg", "image/png". */
  mime: string;
  base64: string;
}

/** "image/png" for a file name ending .png; null for one a browser would not draw. */
export function imageMime(name: string): string | null {
  const ending = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" } as Record<string, string>)[ending] ?? null;
}

/** From this height up, a shape is a wall or a column. */
const TALL = 1.95;
const OVER_WALL = "#e5484d";

export function topView(floor: BuiltFloor, over?: PlanImage): string {
  const { scale, mesh } = floor;
  const n = (v: number): string => v.toFixed(1);
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  const shapes = [...mesh.top]
    .sort((a, b) => a.top - b.top)
    .map((s) => {
      const [color, alpha] = MATERIALS[s.material];
      const fill = `fill="${color}"${alpha < 1 ? ` fill-opacity="${Math.max(alpha, 0.5)}"` : ""}`;
      const box = s.shape === "rect" ? [scale.px(s.west), scale.py(s.north), scale.px(s.east), scale.py(s.south)] : [scale.px(s.x - s.radius), scale.py(s.y + s.radius), scale.px(s.x + s.radius), scale.py(s.y - s.radius)];
      const [l, t, r, b] = box as [number, number, number, number];
      [left, top, right, bottom] = [Math.min(left, l), Math.min(top, t), Math.max(right, r), Math.max(bottom, b)];
      const svg =
        s.shape === "rect"
          ? `<rect x="${n(l)}" y="${n(t)}" width="${n(r - l)}" height="${n(b - t)}" ${fill}/>`
          : `<circle cx="${n((l + r) / 2)}" cy="${n((t + b) / 2)}" r="${n((r - l) / 2)}" ${fill}/>`;
      return { svg, tall: s.top >= TALL };
    });
  const margin = 20;
  const [x, y, w, h] = [left - margin, top - margin, right - left + 2 * margin, bottom - top + 2 * margin];
  // With no width or height, an image is drawn at its own size: one of its pixels is one unit here.
  const image = over ? `<image x="0" y="0" href="data:${over.mime};base64,${over.base64}"/>` : "";
  const all = shapes.map((s) => s.svg).join("");
  // Over the plan, furniture and floors darken it, and what stands tall (walls, columns) is red: white on white would not show.
  const low = shapes.filter((s) => !s.tall).map((s) => s.svg).join("");
  const tall = shapes.filter((s) => s.tall).map((s) => s.svg.replace(/ fill="[^"]*"( fill-opacity="[^"]*")?/, "")).join("");
  const trace = over ? `<g opacity="0.6" style="mix-blend-mode:multiply">${low}</g><g fill="${OVER_WALL}" opacity="0.55">${tall}</g>` : all;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(x)} ${n(y)} ${n(w)} ${n(h)}" width="1200" height="${Math.round((1200 * h) / w)}"><rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="#fff"/>${image}${trace}</svg>\n`;
}
