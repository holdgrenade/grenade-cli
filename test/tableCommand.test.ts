import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nextTableOf, sourcePathFor, tableLines } from "../src/cli/tableCommand.js";
import { listTables, sourceFileIn, tableFileOf } from "../src/table/tableFile.js";
import { cwdOfTableFolder, sourceFileText, sourcePathOf, tableGroupFolderOf, tableNumberOf } from "../src/table/tableFolder.js";

const file = (name: string, source?: string) => ({ path: `/p/${source ?? name}`, name, bytes: 1, mtimeMs: 1, ...(source ? { source } : {}) });

describe("tableLines", () => {
  it("lists the group's tables with the file each shows, then a new one after the highest number", () => {
    const lines = tableLines("/p/.grenade/table/g-1", [
      { table: "table-1", file: file("rooms.csv") },
      { table: "table-2", file: file("prices.tsv", "data/prices.tsv") },
      { table: "table-4", file: null },
    ]);
    expect(lines).toEqual([
      "/p/.grenade/table/g-1/table-1  rooms.csv",
      "/p/.grenade/table/g-1/table-2  shows data/prices.tsv",
      "/p/.grenade/table/g-1/table-4  empty (save a .csv here)",
      "/p/.grenade/table/g-1/table-5  a new table (make the folder)",
    ]);
  });

  it("offers table-1 to a group with none", () => {
    expect(tableLines("/p/.grenade/table/g-1", [])).toEqual(["/p/.grenade/table/g-1/table-1  a new table (make the folder)"]);
    expect(nextTableOf([])).toBe("table-1");
  });
});

describe("table folders", () => {
  it("are numbered, beside the group's canvases and models", () => {
    expect(tableGroupFolderOf("/p", "g-1")).toBe("/p/.grenade/table/g-1");
    expect(tableNumberOf("table-12")).toBe(12);
    expect(tableNumberOf("table-0")).toBeNull();
    expect(tableNumberOf("table-10000")).toBeNull();
    expect(tableNumberOf("model-1")).toBeNull();
    expect(cwdOfTableFolder("/p/web/.grenade/table/g-1/table-2")).toBe("/p/web");
  });

  it("write .source as one line and read it back", () => {
    expect(sourceFileText("data/rooms.csv")).toBe("data/rooms.csv\n");
    expect(sourcePathOf("  data/rooms.csv \r\nmore\n")).toBe("data/rooms.csv");
    expect(sourcePathOf("")).toBe("");
  });
});

describe("the path .source holds", () => {
  it("is the file's path in the project", () => {
    expect(sourcePathFor("/p", "/p/data/rooms.csv")).toBe("data/rooms.csv");
    expect(sourcePathFor("/p", "/p/Rooms.TSV")).toBe("Rooms.TSV");
  });
  it("refuses a file that is not a table's, lies outside the project, or is under a hidden folder", () => {
    expect(() => sourcePathFor("/p", "/p/data/rooms.json")).toThrow("not a .csv or .tsv");
    expect(() => sourcePathFor("/p", "/elsewhere/rooms.csv")).toThrow("not in this session's project");
    expect(() => sourcePathFor("/p", "/p2/rooms.csv")).toThrow("not in this session's project");
    expect(() => sourcePathFor("/p", "/p/.cache/rooms.csv")).toThrow("cannot be shown in place");
  });
});

describe("what a table folder shows", () => {
  it("is its own file saved last, else the file .source names, never through a link", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "grenade-table-")));
    try {
      const group = join(root, ".grenade", "table", "g-1");
      expect(await listTables(group)).toEqual([]);
      const own = join(group, "table-2");
      await mkdir(own, { recursive: true });
      await writeFile(join(own, "old.csv"), "a\n1\n");
      await utimes(join(own, "old.csv"), 1_000, 1_000);
      await writeFile(join(own, "rooms.tsv"), "a\tb\n");
      await writeFile(join(own, "notes.txt"), "not a table");
      await writeFile(join(own, ".hidden.csv"), "a\n");
      await writeFile(join(own, ".source"), "data/prices.csv\n");
      expect(await tableFileOf(own)).toMatchObject({ name: "rooms.tsv", path: join(own, "rooms.tsv"), bytes: 4 });
      expect((await tableFileOf(own))!.source).toBeUndefined();

      await mkdir(join(root, "data"));
      await writeFile(join(root, "data", "prices.csv"), "room,price\nA,1\n");
      const elsewhere = join(group, "table-10");
      await mkdir(elsewhere);
      await writeFile(join(elsewhere, ".source"), "data/prices.csv\n");
      expect(await tableFileOf(elsewhere)).toMatchObject({ name: "prices.csv", path: join(root, "data", "prices.csv"), source: "data/prices.csv" });

      await mkdir(join(group, "table-3"));
      await mkdir(join(group, "notes"));
      expect((await listTables(group)).map((t) => [t.table, t.file?.name ?? null])).toEqual([["table-2", "rooms.tsv"], ["table-3", null], ["table-10", "prices.csv"]]);

      // A path out of the project, a hidden name, a missing file and a link on the way are all nothing.
      await symlink(join(root, "data"), join(root, "linked"));
      await symlink(join(root, "data", "prices.csv"), join(root, "data", "alias.csv"));
      expect(await sourceFileIn(root, "../x.csv")).toBeNull();
      expect(await sourceFileIn(root, ".grenade/x.csv")).toBeNull();
      expect(await sourceFileIn(root, "data/none.csv")).toBeNull();
      expect(await sourceFileIn(root, "data")).toBeNull();
      expect(await sourceFileIn(root, "linked/prices.csv")).toBeNull();
      expect(await sourceFileIn(root, "data/alias.csv")).toBeNull();
      expect(await sourceFileIn(root, "data/prices.csv")).not.toBeNull();
      await writeFile(join(elsewhere, ".source"), "linked/prices.csv\n");
      expect(await tableFileOf(elsewhere)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
