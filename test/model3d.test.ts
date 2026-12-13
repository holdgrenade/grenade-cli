import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActivityEntry, Session } from "@grenade/protocol";
import { glbJsonSpan, meshNodeNames, namesChanged, namesFileFacts, readModel } from "../src/model/glbFacts.js";
import { modelEntriesOf, modelFolderOfFile, modelsOfTurn, type ModelOnDisk } from "../src/model/modelSaves.js";
import { ModelPictureStore, pictureFileName, pictureFileParts, pictureMimeOf } from "../src/model/modelPictures.js";
import { ModelError, ModelService } from "../src/model/modelService.js";
import { ModelWork } from "../src/model/modelWork.js";
import { silentLogger } from "../src/log.js";

/** A `.glb` whose JSON chunk is `gltf`, with no binary chunk. */
function glb(gltf: unknown): Buffer {
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + json.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([head, json]);
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "gr-model-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("a model's facts", () => {
  it("finds the JSON chunk of a binary glTF 2 and nothing else", () => {
    expect(glbJsonSpan(glb({ nodes: [] }).subarray(0, 20))).toMatchObject({ offset: 20 });
    expect(glbJsonSpan(Buffer.from("not a glb, only twenty+ bytes"))).toBeNull();
    expect(glbJsonSpan(Buffer.alloc(4))).toBeNull();
  });
  it("counts the nodes that have a mesh, and reads a names file", () => {
    expect(meshNodeNames({ nodes: [{ name: "Floor", children: [1] }, { name: "desk", mesh: 0 }, { mesh: 1 }] })).toEqual(["desk", ""]);
    expect(meshNodeNames(null)).toEqual([]);
    expect(namesFileFacts({ version: 1, groups: { "2nd": { objects: ["a", "b"], spaces: [{ name: "PO1" }] }, "3rd": { objects: ["a"] } } })).toEqual({ names: ["2nd/a", "2nd/b", "3rd/a"], spaces: 1 });
    expect(namesFileFacts({ nope: 1 })).toBeNull();
  });
  it("says how many names were added and removed, counting repeats", () => {
    expect(namesChanged(["a", "b", "b"], ["b", "c", "c"])).toEqual({ added: 2, removed: 2 });
    expect(namesChanged([], ["a"])).toEqual({ added: 1, removed: 0 });
  });
  it("reads a folder: the .glb saved last, its names file over its nodes", async () => {
    const folder = temp();
    writeFileSync(join(folder, "old.glb"), glb({ nodes: [{ mesh: 0, name: "x" }] }));
    utimesSync(join(folder, "old.glb"), 1_000, 1_000);
    writeFileSync(join(folder, "office.glb"), glb({ nodes: [{ mesh: 0, name: "merged" }] }));
    writeFileSync(join(folder, "office.json"), JSON.stringify({ version: 1, groups: { F2: { objects: ["a", "b", "c"], spaces: [{}, {}] } } }));
    const read = await readModel(folder);
    expect(read?.facts).toMatchObject({ file: "office.glb", objects: 3, spaces: 2, bytes: statSync(join(folder, "office.glb")).size });
    expect(read?.names).toEqual(["F2/a", "F2/b", "F2/c"]);
    expect(await readModel(temp())).toBeNull();
  });
});

describe("whose model", () => {
  it("finds the model folder a file is directly in", () => {
    expect(modelFolderOfFile("/a/web/.grenade/model/g-1/model-2/build.py")).toBe("/a/web/.grenade/model/g-1/model-2");
    expect(modelFolderOfFile("/a/web/.grenade/model/g-1/model-2/sub/x.py")).toBeNull();
    expect(modelFolderOfFile("/a/web/.grenade/model/g-1/notes.md")).toBeNull();
    expect(modelFolderOfFile("/a/web/.grenade/canvas/g-1/canvas-1/A.html")).toBeNull();
    expect(modelFolderOfFile("rel/.grenade/model/g-1/model-2/x")).toBeNull();
  });

  const disk = (model: number, mtimeMs: number, names: string[]): ModelOnDisk => ({ folder: `/m/model-${model}`, model, mtimeMs, names, facts: { file: `m${model}.glb`, objects: names.length, bytes: 1000, saved: new Date(mtimeMs).toISOString() } });
  const before = new Map([["/m/model-1", { mtimeMs: 900_000, names: ["a", "b"] }], ["/m/model-3", { mtimeMs: 900_000, names: [] }]]);
  const turn = { start: 1_000_000, end: 1_100_000, hooked: new Set<string>(), before };
  const onDisk = [disk(1, 1_050_000, ["a", "c", "d"]), disk(2, 1_020_000, ["x"]), disk(3, 900_000, [])];

  it("takes each model saved in the turn, made or updated, with what changed", () => {
    expect(modelsOfTurn(turn, onDisk, false).map((m) => [m.model, m.made, m.added, m.removed])).toEqual([[2, true, undefined, undefined], [1, false, 2, 1]]);
  });
  it("leaves a model to nobody when another session of the group worked, unless a hook named its folder", () => {
    expect(modelsOfTurn(turn, onDisk, true)).toEqual([]);
    expect(modelsOfTurn({ ...turn, hooked: new Set(["/m/model-1"]) }, onDisk, true).map((m) => m.model)).toEqual([1]);
  });
  it("without the turn's start, takes only a hooked model saved since", () => {
    expect(modelsOfTurn({ ...turn, before: null, hooked: new Set(["/m/model-1", "/m/model-3"]) }, onDisk, false).map((m) => [m.model, m.made, m.added])).toEqual([[1, false, undefined]]);
  });
  it("writes the entries", () => {
    const entries = modelEntriesOf(modelsOfTurn(turn, onDisk, false), { cwd: "/a", group: "g-1", at: "2026-12-13T10:00:00.000Z" });
    expect(entries[0]).toMatchObject({ kind: "model", text: "Made a model m2", model: 2, name: "m2", made: true, objects: 1, cwd: "/a", group: "g-1" });
    expect(entries[0]).not.toHaveProperty("added");
    expect(entries[1]).toMatchObject({ text: "Updated a model m1", made: false, added: 2, removed: 1 });
    expect(entries[1]).not.toHaveProperty("names");
    expect(entries[1]).not.toHaveProperty("folder");
    expect(entries[1]).not.toHaveProperty("mtimeMs");
  });
});

describe("ModelWork", () => {
  it("ends a turn that saved a model with its card, and records it for Command Center", async () => {
    const session = { id: "gr-a", name: "a", agent: "claude", cwd: "/a", status: "idle", statusSince: "2026-12-13T10:00:00.000Z" } as Session;
    let clock = 1_000_000;
    let onDisk: ModelOnDisk[] = [];
    const noted: ActivityEntry[][] = [];
    const work = new ModelWork({
      registry: { get: () => session, list: () => [session] },
      activity: { noteCanvas: (_id, entries) => void noted.push(entries) },
      home: "/home",
      log: silentLogger,
      now: () => clock,
      scan: async () => onDisk,
    });
    work.statusChanged({ ...session, status: "working" });
    clock = 1_050_000;
    onDisk = [{ folder: "/a/.grenade/model/gr-a/model-1", model: 1, mtimeMs: 1_040_000, names: ["a"], facts: { file: "b.glb", objects: 1, bytes: 10, saved: new Date(1_040_000).toISOString() } }];
    work.statusChanged({ ...session, status: "waiting", waitingFor: "done" });
    await work.settled();
    expect(noted).toHaveLength(1);
    expect(noted[0]![0]).toMatchObject({ kind: "model", text: "Made a model b", made: true });
    expect(work.savedModels("gr-a", 1_000_000, 1_100_000)).toMatchObject([{ model: 1, name: "b", objects: 1 }]);
    expect(work.savedModels("gr-a", 0, 10)).toEqual([]);
  });
});

describe("a model's pictures", () => {
  it("tells a picture by its first bytes, and names its file", () => {
    expect(pictureMimeOf(JPEG)).toBe("image/jpeg");
    expect(pictureMimeOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(pictureMimeOf(Buffer.from("<svg>"))).toBeNull();
    expect(pictureFileParts(pictureFileName(1234.4, 1280, 800, "image/jpeg"))).toEqual({ savedMs: 1234, width: 1280, height: 800, mime: "image/jpeg" });
    expect(pictureFileParts("../x.jpg")).toBeNull();
  });
  it("keeps one a save, the newest 24, private, and reads by save or the newest", async () => {
    const dir = join(temp(), "models");
    const store = new ModelPictureStore(dir);
    expect(await store.put("/m/model-1", 1000, 1280, 800, Buffer.from("<html>"))).toBe(false);
    expect(await store.put("/m/model-1", 1000, 4000, 800, JPEG)).toBe(false);
    for (let i = 1; i <= 26; i++) expect(await store.put("/m/model-1", i * 1000, 1280, 800, JPEG)).toBe(true);
    expect(await store.put("/m/model-1", 26_000, 640, 400, JPEG)).toBe(true);
    const folder = join(dir, readdirSync(dir)[0]!);
    expect(readdirSync(folder)).toHaveLength(24);
    expect(statSync(join(folder, readdirSync(folder)[0]!)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(await store.read("/m/model-1")).toMatchObject({ savedMs: 26_000, width: 640, mime: "image/jpeg" });
    expect(await store.read("/m/model-1", 25_000)).toMatchObject({ savedMs: 25_000 });
    expect(await store.read("/m/model-1", 1000)).toBeNull();
    expect(await store.read("/m/model-2")).toBeNull();
  });
  it("is kept only for a served folder, a model that is there, and the save that was drawn", async () => {
    const cwd = temp();
    const folder = join(cwd, ".grenade/model/gr-a/model-1");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "b.glb"), glb({ nodes: [] }));
    const bytes = statSync(join(folder, "b.glb")).size;
    const session = { id: "gr-a", name: "a", agent: "claude", cwd, status: "idle", statusSince: "2026-12-13T10:00:00.000Z" } as Session;
    const service = new ModelService(() => [session], new ModelPictureStore(join(temp(), "models")), "/home");
    const pictured: unknown[] = [];
    service.on("pictured", (p) => pictured.push(p));
    const address = { cwd, group: "gr-a", model: 1 };
    await expect(service.put({ ...address, cwd: "/elsewhere" }, bytes, 10, 10, JPEG)).rejects.toBeInstanceOf(ModelError);
    await expect(service.put({ ...address, model: 2 }, bytes, 10, 10, JPEG)).rejects.toBeInstanceOf(ModelError);
    await expect(service.put(address, bytes + 1, 10, 10, JPEG)).rejects.toBeInstanceOf(ModelError);
    await expect(service.put(address, bytes, 10, 10, Buffer.from("no"))).rejects.toBeInstanceOf(ModelError);
    expect(await service.picture(address)).toBeNull();
    await service.put(address, bytes, 10, 10, JPEG);
    expect(pictured).toHaveLength(1);
    const kept = await service.picture(address);
    expect(kept).toMatchObject({ group: "gr-a", model: 1, width: 10, mime: "image/jpeg" });
    expect(await service.picture(address, kept!.saved)).not.toBeNull();
    expect(await service.picture(address, "2020-01-01T00:00:00.000Z")).toBeNull();
  });
});
