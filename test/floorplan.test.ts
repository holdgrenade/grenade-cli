import { describe, expect, it } from "vitest";
import { buildPlan, refusalLines } from "../src/cli/modelCommand.js";
import { buildFloor, seatsOf } from "../src/model/floorplan/buildFloor.js";
import { EXAMPLE_PLAN } from "../src/model/floorplan/examplePlan.js";
import { exampleText, FURNITURE_GUIDE, GUIDE } from "../src/model/floorplan/guide.js";
import { FloorMesh } from "../src/model/floorplan/mesh.js";
import { checkRooms, floorReport, roomsOff, tracedArea } from "../src/model/floorplan/planChecks.js";
import { FURNITURE_TYPES, KINDS, PlanProblems, readPlan, type PlanFile } from "../src/model/floorplan/planFile.js";
import { planScale } from "../src/model/floorplan/planScale.js";
import { imageMime, topView } from "../src/model/floorplan/topView.js";

const copy = (): PlanFile => structuredClone(EXAMPLE_PLAN);
const problemsOf = (plan: unknown): string[] => {
  try {
    readPlan(JSON.stringify(plan));
  } catch (error) {
    if (error instanceof PlanProblems) return error.problems;
    throw error;
  }
  return [];
};

/** The JSON and the binary chunk of a `.glb`. */
function chunks(glb: Uint8Array): { gltf: any; bin: Buffer; total: number } {
  const data = Buffer.from(glb);
  expect(data.toString("latin1", 0, 4)).toBe("glTF");
  expect(data.readUInt32LE(4)).toBe(2);
  const jsonLength = data.readUInt32LE(12);
  expect(data.toString("latin1", 16, 20)).toBe("JSON");
  const gltf = JSON.parse(data.toString("utf8", 20, 20 + jsonLength));
  const binAt = 20 + jsonLength;
  expect(data.toString("latin1", binAt + 4, binAt + 8)).toBe("BIN\0");
  return { gltf, bin: data.subarray(binAt + 8, binAt + 8 + data.readUInt32LE(binAt)), total: data.readUInt32LE(8) };
}

describe("FloorMesh", () => {
  it("names a room's objects, numbering the second of a name", () => {
    const mesh = new FloorMesh();
    mesh.room = "204";
    mesh.object("desk");
    mesh.object("chair");
    mesh.object("chair");
    expect(mesh.objects).toEqual(["204 · desk", "204 · chair", "204 · chair 2"]);
    expect(mesh.count("204", "chair")).toBe(2);
  });

  it("stores a box as six faces of its object, y up and north at -z", () => {
    const mesh = new FloorMesh();
    mesh.room = "A";
    mesh.object("first");
    mesh.object("box");
    mesh.box("wall", 1, 0, 0, 2, 0, 3);
    const g = mesh.geometry.get("wall")!;
    expect(g.positions.length).toBe(24 * 3);
    expect(g.indices.length).toBe(36);
    expect(new Set(g.objects)).toEqual(new Set([1]));
    const ys = g.positions.filter((_, i) => i % 3 === 1);
    const zs = g.positions.filter((_, i) => i % 3 === 2);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([0, 3]);
    expect([Math.min(...zs), Math.max(...zs)]).toEqual([-2, -0]);
    expect(mesh.top).toEqual([{ shape: "rect", material: "wall", top: 3, west: 0, east: 1, south: 0, north: 2 }]);
  });
});

describe("planScale", () => {
  it("turns plan pixels into metres east and north of the origin, and back", () => {
    const scale = planScale({ scale: 0.02, origin: [10, 500] });
    expect(scale.east(110)).toBeCloseTo(2);
    expect(scale.north(400)).toBeCloseTo(2);
    expect(scale.box([10, 400, 110, 500])).toEqual({ west: 0, south: 0, east: 2, north: 2 });
    expect(scale.px(2)).toBeCloseTo(110);
    expect(scale.py(2)).toBeCloseTo(400);
  });
});

describe("the example plan, built", () => {
  const built = buildPlan(EXAMPLE_PLAN);
  const floor = built.floors[0]!;

  it("is the office floor that was approved: 179 objects, 76 chairs", () => {
    expect(floor.mesh.objects.length).toBe(179);
    expect(floor.mesh.objects.filter((name) => /· chair( \d+)?$/.test(name)).length).toBe(76);
    expect(built.report.at(-1)).toMatch(/^179 objects · 76 chairs · \d+ triangles$/);
  });

  it("seats each room by the chairs drawn in it", () => {
    const seats = Object.fromEntries(floor.plan.rooms.map((room) => [room.name, seatsOf(room, floor.mesh)]));
    expect(seats).toMatchObject({ PO08: 12, PO07: 10, PO05: 10, PO06: 6, PO04: 2, PO09: 2, "Meeting Room": 6, T1: 6, T2: 6, Bathrooms: 0 });
  });

  it("names every object, each after its room", () => {
    const rooms = new Set(["Floor", "Exterior", "Structure", ...floor.plan.rooms.map((room) => room.name)]);
    for (const name of floor.mesh.objects) expect(rooms.has(name.split(" · ")[0]!)).toBe(true);
    expect(floor.mesh.objects).toContain("PO07 · glass front south with door");
    expect(floor.mesh.objects).toContain("Elevators · wall north with door");
    expect(floor.mesh.objects).toContain("Corridor · service shaft");
  });

  it("is a .glb whose lengths and counts agree, with an object number on every vertex", () => {
    const { gltf, bin, total } = chunks(built.glb);
    expect(total).toBe(built.glb.length);
    expect(gltf.buffers[0].byteLength).toBe(bin.length);
    expect(gltf.nodes).toEqual([{ name: "2nd Floor", mesh: 0, translation: [0, 0, 0], scale: [0.002, 0.002, 0.002] }]);
    expect(gltf.extensionsRequired).toEqual(["KHR_mesh_quantization"]);
    let highest = 0;
    for (const primitive of gltf.meshes[0].primitives) {
      const [position, normal, object, index] = ["POSITION", "NORMAL", "_OBJ"].map((k) => gltf.accessors[primitive.attributes[k]]).concat(gltf.accessors[primitive.indices]);
      expect(normal.count).toBe(position.count);
      expect(object.count).toBe(position.count);
      expect(index.count % 3).toBe(0);
      for (const accessor of [position, normal, object, index]) {
        const view = gltf.bufferViews[accessor.bufferView];
        expect(view.byteOffset % 4).toBe(0);
        expect(view.byteOffset + view.byteLength).toBeLessThanOrEqual(bin.length);
      }
      const view = gltf.bufferViews[object.bufferView];
      for (let i = 0; i < object.count; i++) highest = Math.max(highest, bin.readUInt16LE(view.byteOffset + i * 4));
      const indices = gltf.bufferViews[index.bufferView];
      for (let i = 0; i < index.count; i++) expect(bin.readUInt16LE(indices.byteOffset + i * 2)).toBeLessThan(position.count);
    }
    expect(highest).toBe(floor.mesh.objects.length - 1);
    expect(gltf.materials.find((m: any) => m.name === "glass")).toMatchObject({ alphaMode: "BLEND", doubleSided: true });
  });

  it("writes a names file with each room as a space, in metres east and north", () => {
    const names = JSON.parse(built.names);
    const group = names.groups["2nd Floor"];
    expect(names.version).toBe(1);
    expect(group.objects).toEqual(floor.mesh.objects);
    expect(group.spaces.length).toBe(EXAMPLE_PLAN.floors[0]!.rooms.length);
    expect(group.spaces.find((s: any) => s.name === "PO07")).toEqual({ name: "PO07", kind: "office", rects: [[0, 14.1, 7.63, 18.63]] });
  });

  it("says a price and availability only when the plan file does", () => {
    const plan = copy();
    Object.assign(plan.floors[0]!.rooms[0]!, { available: true, price: "$1,450/mo", seats: 9 });
    const space = JSON.parse(buildPlan(plan).names).groups["2nd Floor"].spaces[0];
    expect(space).toMatchObject({ available: true, price: "$1,450/mo", seats: 9 });
  });

  it("traces every room within a tenth of the area its plan prints", () => {
    expect(roomsOff(floor)).toBe(0);
    const report = floorReport(floor);
    expect(report[0]).toBe("2nd Floor  scale 0.0265 m/px  19.2 × 18.6 m");
    expect(report.find((line) => line.startsWith("PO07"))).toMatch(/34 m²\s+33\.\d m²\s+10  ok$/);
    expect(report.find((line) => line.startsWith("T1"))).toMatch(/—\s+[\d.]+ m²\s+6$/);
    expect(report.join("\n")).not.toContain("off");
  });

  it("stacks a second floor 3.6 m up, as its own group", () => {
    const plan = copy();
    plan.floors.push({ ...structuredClone(plan.floors[0]!), label: "3rd Floor" });
    const two = buildPlan(plan);
    expect(chunks(two.glb).gltf.nodes.map((n: any) => [n.name, n.translation[1]])).toEqual([["2nd Floor", 0], ["3rd Floor", 3.6]]);
    expect(Object.keys(JSON.parse(two.names).groups)).toEqual(["2nd Floor", "3rd Floor"]);
  });
});

describe("the area check", () => {
  it("measures a room inside its walls", () => {
    expect(tracedArea({ name: "A", kind: "office", rects: [[0, 0, 100, 200]] }, 0.02)).toBeCloseTo(1.9 * 3.9);
  });

  it("warns on a room traced 15% large, with what its area would cover", () => {
    const plan = copy();
    const room = plan.floors[0]!.rooms.find((r) => r.name === "PO06")!;
    room.rects = [[300, 42, 490, 213]];
    const floor = buildFloor(plan.floors[0]!, 0);
    const check = checkRooms(floor).find((c) => c.room.name === "PO06")!;
    expect(check.off).toBeGreaterThan(0.1);
    expect(roomsOff(floor)).toBe(1);
    const report = floorReport(floor);
    expect(report.find((line) => line.startsWith("PO06"))).toMatch(/1[5-9]% over$/);
    expect(report).toContain("1 room is off by more than 10%.");
    expect(report.find((line) => line.startsWith("  PO06:"))).toContain("the plan's 19 m² is about 27056 px² at this scale");
  });

  it("blames the scale when most rooms are off the same way", () => {
    const plan = copy();
    plan.floors[0]!.scale = 0.03;
    expect(floorReport(buildFloor(plan.floors[0]!, 0)).at(-1)).toBe("Most rooms are off the same way: the scale is wrong, not the rooms.");
  });
});

describe("readPlan", () => {
  it("reads the example as it is printed", () => {
    expect(readPlan(exampleText())).toEqual(EXAMPLE_PLAN);
  });

  it("refuses with every problem at once, each with its place", () => {
    const plan = copy() as any;
    const rooms = plan.floors[0].rooms;
    rooms[3].walls[0].to = [596, 300];
    rooms[0].walls[2].doors = [[263, 340]];
    rooms[12].kind = "lounge";
    rooms[12].furniture[1].type = "beanbag";
    rooms[1].rects = [];
    const problems = problemsOf(plan);
    expect(problems).toEqual([
      'floors[0].rooms[0] "PO07"\n    walls[2].doors[0]: [263,340]\n    ends past its wall (260 to 300)',
      'floors[0].rooms[1] "PO06"\n    has no rect: rects is a list of [left, top, right, bottom]',
      'floors[0].rooms[3] "PO04"\n    walls[0]\n    from [590,200] to [596,300] is not straight (walls run along x or y)',
      `floors[0].rooms[12] "Living"\n    kind "lounge" is not a kind: ${KINDS.join(", ")}`,
      `floors[0].rooms[12] "Living"\n    furniture[1]\n    type "beanbag" is not one the builder draws: ${FURNITURE_TYPES.join(", ")}`,
    ]);
    expect(refusalLines("a.plan.json", problems).slice(0, 3)).toEqual(["a.plan.json cannot be built:", "", `  ${problems[0]}`]);
  });

  it("refuses what is not a plan file", () => {
    expect(() => readPlan("{")).toThrow(/^not JSON/);
    expect(problemsOf([])).toHaveLength(1);
    expect(problemsOf({ version: 2, name: "../x", floors: [] })).toHaveLength(3);
    expect(problemsOf({ version: 1, name: "a", floors: [{ label: "1", scale: 0, origin: [0], rooms: [] }] })).toHaveLength(3);
  });

  it("refuses two rooms of one name, a rect with no size, and furniture missing what it needs", () => {
    const plan = copy() as any;
    const rooms = plan.floors[0].rooms;
    rooms[1].name = "PO07";
    rooms[2].rects = [[465, 200, 465, 42]];
    rooms[9].furniture = [{ type: "table", rect: [50, 665, 126, 702] }, { type: "stairs", rect: [0, 0, 10, 10] }, { type: "rug", at: [1, 1] }, { type: "block", rect: [0, 0, 5, 5] }];
    const text = problemsOf(plan).join("\n");
    expect(text).toContain("has the name of an earlier room");
    expect(text).toContain("has no size");
    expect(text).toContain("seats undefined is not a list".replace("undefined", "nothing"));
    expect(text).toContain("has no up");
    expect(text).toContain("has no radius");
    expect(text).toContain('has no name ("cabinet")');
  });
});

describe("the top view", () => {
  const floor = buildFloor(EXAMPLE_PLAN.floors[0]!, 0);

  it("is drawn in the plan image's pixels, lowest first", () => {
    const svg = topView(floor);
    const box = /viewBox="([-\d. ]+)"/.exec(svg)![1]!.split(" ").map(Number);
    expect(box[0]).toBeLessThan(12);
    expect(box[0]! + box[2]!).toBeGreaterThan(735);
    expect(box[1]).toBeLessThan(42);
    expect(box[1]! + box[3]!).toBeGreaterThan(745);
    expect(svg.indexOf('fill="#c9c8c3"')).toBeLessThan(svg.indexOf('fill="#5f6b76"'));
    expect(svg).not.toContain("<image");
  });

  it("lays the plan image under the model at its own size", () => {
    const svg = topView(floor, { mime: "image/jpeg", base64: "AAAA" });
    expect(svg).toContain('<image x="0" y="0" href="data:image/jpeg;base64,AAAA"/><g opacity="0.6" style="mix-blend-mode:multiply">');
    const walls = /<g fill="#e5484d" opacity="0.55">(.*)<\/g><\/svg>/.exec(svg)![1]!;
    expect(walls).not.toContain("fill=");
    expect(walls.match(/<rect/g)!.length).toBeGreaterThan(60);
  });

  it("knows an image by its name", () => {
    expect(imageMime("/a/Plan.JPG")).toBe("image/jpeg");
    expect(imageMime("plan.pdf")).toBeNull();
  });
});

describe("the guide", () => {
  it("names every kind, furniture type and command an agent needs", () => {
    for (const kind of KINDS) expect(GUIDE).toContain(kind);
    for (const type of FURNITURE_TYPES) {
      expect(GUIDE).toContain(type);
      expect(FURNITURE_GUIDE).toMatch(new RegExp(`^  ${type} `, "m"));
    }
    for (const command of ["grenade model build", "grenade model guide furniture", "grenade model guide example", "--top", "--over"]) expect(GUIDE).toContain(command);
  });

  it("shows a plan file that reads without a problem", () => {
    const shown = /The plan file[^\n]*\n([\s\S]*?)\n\n {2}origin/.exec(GUIDE)![1]!;
    expect(() => readPlan(shown)).not.toThrow();
  });
});
