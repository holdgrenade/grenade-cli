/**
 * Pure: the triangles of one floor of a floor-plan model, kept by material, each vertex carrying the number of the
 * object it belongs to (`_OBJ` in the file, named by the names file). Works in metres, x east, y north, z up; the
 * file's own axes (y up, north -z) are applied here, once, as each corner is stored.
 */

/** Every material a floor-plan model is drawn in: sRGB color, opacity, metallic, roughness. One look for every model. */
export const MATERIALS = {
  wall: ["#f1f0ec", 1, 0, 0.95],
  render: ["#e4e1d9", 1, 0, 0.95],
  concrete: ["#a3a29d", 1, 0, 0.9],
  floor: ["#c9c8c3", 1, 0, 0.4],
  carpet: ["#5f6b76", 1, 0, 1],
  carpet_meet: ["#6f6a8a", 1, 0, 1],
  tile: ["#eef0ee", 1, 0, 0.3],
  stone: ["#3a3b3f", 1, 0, 0.35],
  rug: ["#b8674a", 1, 0, 1],
  frame: ["#2a2c30", 1, 0.3, 0.45],
  glass: ["#a9c4d6", 0.22, 0, 0.1],
  door: ["#dcdad4", 1, 0, 0.8],
  white: ["#fafafa", 1, 0, 0.5],
  oak: ["#c79a63", 1, 0, 0.6],
  black: ["#17181a", 1, 0, 0.6],
  charcoal: ["#3a3d42", 1, 0, 0.7],
  fabric: ["#4a6072", 1, 0, 0.9],
  sofa: ["#2b3447", 1, 0, 1],
  cushion: ["#d9c9a8", 1, 0, 1],
  steel: ["#9da2a7", 1, 0.7, 0.38],
  screen: ["#4b46ff", 1, 0, 0.4],
  plant: ["#4f7d4a", 1, 0, 1],
} as const satisfies Record<string, readonly [string, number, number, number]>;

export type Material = keyof typeof MATERIALS;
export type Point = readonly [number, number, number];

export interface Geometry {
  positions: number[];
  normals: number[];
  objects: number[];
  indices: number[];
}

/** What the top view draws for a box or a cylinder: its footprint, and how high its top is (the highest is drawn last). */
export type TopShape =
  | { shape: "rect"; material: Material; top: number; west: number; east: number; south: number; north: number }
  | { shape: "circle"; material: Material; top: number; x: number; y: number; radius: number };

export class FloorMesh {
  readonly geometry = new Map<Material, Geometry>();
  /** The floor's objects by number: "PO07 · desk 2". */
  readonly objects: string[] = [];
  readonly top: TopShape[] = [];
  /** The room whose objects are being drawn: the first part of their names. */
  room = "";
  private readonly counts = new Map<string, number>();
  private current = 0;

  /** Starts a new object of the room: every triangle until the next call is part of it. The second "desk" is "desk 2". */
  object(part: string): void {
    const base = `${this.room} · ${part}`;
    const count = (this.counts.get(base) ?? 0) + 1;
    this.counts.set(base, count);
    this.objects.push(count === 1 ? base : `${base} ${count}`);
    this.current = this.objects.length - 1;
  }

  /** How many objects of the room are called `part` ("chair"). */
  count(room: string, part: string): number {
    return this.counts.get(`${room} · ${part}`) ?? 0;
  }

  /** A four-cornered face, counter-clockwise seen from outside; `normals` rounds it (a cylinder's side). */
  quad(material: Material, corners: readonly [Point, Point, Point, Point], normals?: readonly [Point, Point, Point, Point]): void {
    const g = this.of(material);
    const base = g.positions.length / 3;
    const [p0, p1, , p3] = corners;
    const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]] as const;
    const w = [p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]] as const;
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]] as const;
    const length = Math.hypot(n[0], n[1], n[2]) || 1;
    const flat: Point = [n[0] / length, n[1] / length, n[2] / length];
    corners.forEach((p, k) => {
      const normal = normals?.[k] ?? flat;
      g.positions.push(p[0], p[2], -p[1]);
      g.normals.push(normal[0], normal[2], -normal[1]);
      g.objects.push(this.current);
    });
    g.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** A box between two corners; either order of each pair. */
  box(material: Material, xa: number, xb: number, ya: number, yb: number, z0: number, z1: number): void {
    const [x0, x1] = [Math.min(xa, xb), Math.max(xa, xb)];
    const [y0, y1] = [Math.min(ya, yb), Math.max(ya, yb)];
    this.quad(material, [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]);
    this.quad(material, [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]]);
    this.quad(material, [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]]);
    this.quad(material, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]]);
    this.quad(material, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]);
    this.quad(material, [[x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]]);
    this.top.push({ shape: "rect", material, top: z1, west: x0, east: x1, south: y0, north: y1 });
  }

  /** An upright cylinder with a lid. */
  cylinder(material: Material, x: number, y: number, z0: number, z1: number, radius: number, sides = 14): void {
    const up: Point = [0, 0, 1];
    for (let i = 0; i < sides; i++) {
      const [t0, t1] = [(2 * Math.PI * i) / sides, (2 * Math.PI * (i + 1)) / sides];
      const [c0, s0, c1, s1] = [Math.cos(t0), Math.sin(t0), Math.cos(t1), Math.sin(t1)];
      const [ax, ay, bx, by] = [x + radius * c0, y + radius * s0, x + radius * c1, y + radius * s1];
      this.quad(material, [[ax, ay, z0], [bx, by, z0], [bx, by, z1], [ax, ay, z1]], [[c0, s0, 0], [c1, s1, 0], [c1, s1, 0], [c0, s0, 0]]);
      this.quad(material, [[x, y, z1], [ax, ay, z1], [bx, by, z1], [x, y, z1]], [up, up, up, up]);
    }
    this.top.push({ shape: "circle", material, top: z1, x, y, radius });
  }

  /** A box on a wall's line: `a`..`b` along it, `d0`..`d1` across it from the line at `c`. `eastWest`: the line runs east-west. */
  along(material: Material, eastWest: boolean, c: number, a: number, b: number, d0: number, d1: number, z0: number, z1: number): void {
    if (eastWest) this.box(material, a, b, c + d0, c + d1, z0, z1);
    else this.box(material, c + d0, c + d1, a, b, z0, z1);
  }

  triangles(): number {
    let sum = 0;
    for (const g of this.geometry.values()) sum += g.indices.length / 3;
    return sum;
  }

  private of(material: Material): Geometry {
    let g = this.geometry.get(material);
    if (!g) {
      g = { positions: [], normals: [], objects: [], indices: [] };
      this.geometry.set(material, g);
    }
    return g;
  }
}
