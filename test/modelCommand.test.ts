import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modelLines } from "../src/cli/modelCommand.js";
import { listModels, modelGroupFolderOf, modelNumberOf } from "../src/model/modelFolder.js";

describe("modelLines", () => {
  it("lists the group's models with their files, then a new one after the highest number", () => {
    const lines = modelLines("/p/.grenade/model/g-1", [
      { model: "model-1", files: ["building.glb"] },
      { model: "model-3", files: [] },
    ]);
    expect(lines).toEqual([
      "/p/.grenade/model/g-1/model-1  building.glb",
      "/p/.grenade/model/g-1/model-3  empty (save a .glb here)",
      "/p/.grenade/model/g-1/model-4  a new model (make the folder)",
    ]);
  });

  it("offers model-1 to a group with none", () => {
    expect(modelLines("/p/.grenade/model/g-1", [])).toEqual(["/p/.grenade/model/g-1/model-1  a new model (make the folder)"]);
  });
});

describe("model folders", () => {
  it("are numbered, beside the group's canvases", () => {
    expect(modelGroupFolderOf("/p", "g-1")).toBe("/p/.grenade/model/g-1");
    expect(modelNumberOf("model-12")).toBe(12);
    expect(modelNumberOf("model-0")).toBeNull();
    expect(modelNumberOf("canvas-1")).toBeNull();
  });

  it("are read by number with their .glb files, and a missing folder holds none", async () => {
    const root = await mkdtemp(join(tmpdir(), "grenade-model-"));
    try {
      expect(await listModels(join(root, "none"))).toEqual([]);
      await mkdir(join(root, "model-10"));
      await mkdir(join(root, "model-2"));
      await mkdir(join(root, "notes"));
      await writeFile(join(root, "model-2", "building.glb"), "glTF");
      await writeFile(join(root, "model-2", "building.json"), "{}");
      expect(await listModels(root)).toEqual([
        { model: "model-2", files: ["building.glb"] },
        { model: "model-10", files: [] },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
