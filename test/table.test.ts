import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ActivityEntry, DaemonFrame, TABLE_PART_BYTES, activityFor, type Session } from "@grenade/protocol";
import { factsOfText, TableReader } from "../src/table/tableFacts.js";
import { readFilePart } from "../src/table/tableFile.js";
import { tableChangeOf, tableEntriesOf, tableFilesAmong, tableFolderOfFile, tablesOfTurn, type TableOnDisk } from "../src/table/tableSaves.js";
import { TableError, TableService, tablePartsOf } from "../src/table/tableService.js";
import { TableWork, tablesOnDisk } from "../src/table/tableWork.js";
import { silentLogger } from "../src/log.js";

const fixtures = join(import.meta.dirname, "../../grenade-protocol/fixtures");
const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "gr-table-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ROOMS = "room,floor,seats\nOffice 201,2,4\nConference 209,2,8\n";

describe("a table's facts", () => {
  it("count its rows and columns and keep its top left corner", () => {
    expect(factsOfText(ROOMS, { name: "rooms.csv", bytes: 58, mtimeMs: Date.parse("2026-12-24T10:02:11.000Z") })).toEqual({
      file: "rooms.csv",
      rows: 2,
      columns: 3,
      bytes: 58,
      saved: "2026-12-24T10:02:11.000Z",
      peek: { head: ["room", "floor", "seats"], rows: [["Office 201", "2", "4"], ["Conference 209", "2", "8"]] },
    });
    expect(factsOfText("", { name: "empty.csv", bytes: 0, mtimeMs: 0 })).toEqual({ file: "empty.csv", rows: 0, columns: 0, bytes: 0, saved: "1970-01-01T00:00:00.000Z" });
  });
  it("are read from a folder, and again only when the file changed", async () => {
    const folder = temp();
    const reader = new TableReader();
    expect(await reader.read(folder)).toBeNull();
    writeFileSync(join(folder, "rooms.csv"), ROOMS);
    const first = await reader.read(folder);
    expect(first?.facts).toMatchObject({ file: "rooms.csv", rows: 2, columns: 3, bytes: ROOMS.length });
    expect((await reader.read(folder))!.facts).toBe(first!.facts);
    writeFileSync(join(folder, "rooms.csv"), `${ROOMS}Phone 2A,2,1\n`);
    expect((await reader.read(folder))!.facts.rows).toBe(3);
  });
});

describe("whose table", () => {
  it("finds the table folder a file is directly in, and the table files among the paths a tool wrote", () => {
    expect(tableFolderOfFile("/a/web/.grenade/table/g-1/table-2/rooms.csv")).toBe("/a/web/.grenade/table/g-1/table-2");
    expect(tableFolderOfFile("/a/web/.grenade/table/g-1/table-2/sub/x.csv")).toBeNull();
    expect(tableFolderOfFile("/a/web/.grenade/table/g-1/notes.md")).toBeNull();
    expect(tableFolderOfFile("/a/web/.grenade/model/g-1/model-1/x.glb")).toBeNull();
    expect(tableFolderOfFile("rel/.grenade/table/g-1/table-2/x")).toBeNull();
    expect(tableFilesAmong(["/a/data/rooms.csv", "/a/x.TSV", "/a/build.py", "rel.csv", "/a/.hidden.csv"])).toEqual(["/a/data/rooms.csv", "/a/x.TSV"]);
  });

  const disk = (table: number, mtimeMs: number, path = `/p/.grenade/table/g/table-${table}/t${table}.csv`): TableOnDisk => ({ folder: `/p/.grenade/table/g/table-${table}`, table, path, mtimeMs, facts: { file: `t${table}.csv`, rows: 2, columns: 3, bytes: 100, saved: new Date(mtimeMs).toISOString() } });
  const was = (t: TableOnDisk, mtimeMs: number) => [t.folder, { path: t.path, mtimeMs }] as const;
  const onDisk = [disk(1, 1_050_000), disk(2, 1_020_000), disk(3, 900_000)];
  const before = new Map([was(onDisk[0]!, 900_000), was(onDisk[2]!, 900_000)]);
  const turn = { start: 1_000_000, end: 1_100_000, hooked: new Set<string>(), hookedFiles: new Set<string>(), before };

  it("takes each table saved in the turn, made or updated, in the order they were saved", () => {
    expect(tablesOfTurn(turn, onDisk, false).map((t) => [t.table, t.made])).toEqual([[2, true], [1, false]]);
  });
  it("leaves a table to nobody when another session of the group worked, unless a hook named its folder or its file", () => {
    expect(tablesOfTurn(turn, onDisk, true)).toEqual([]);
    expect(tablesOfTurn({ ...turn, hooked: new Set([onDisk[0]!.folder]) }, onDisk, true).map((t) => t.table)).toEqual([1]);
    expect(tablesOfTurn({ ...turn, hookedFiles: new Set([onDisk[1]!.path]) }, onDisk, true).map((t) => t.table)).toEqual([2]);
  });
  it("without the turn's start, takes only a hooked table saved since", () => {
    const hooked = new Set([onDisk[0]!.folder, onDisk[2]!.folder]);
    expect(tablesOfTurn({ ...turn, before: null, hooked }, onDisk, false).map((t) => [t.table, t.made])).toEqual([[1, false]]);
  });
  it("takes a table kept elsewhere when the file it names was saved in the turn, not when the folder came to name it", () => {
    const old = disk(4, 500_000, "/p/data/old.csv");
    const fresh = disk(5, 1_030_000, "/p/data/fresh.csv");
    expect(tablesOfTurn(turn, [old, fresh], false).map((t) => [t.table, t.made])).toEqual([[5, true]]);
    const known = new Map([was(fresh, 900_000)]);
    expect(tablesOfTurn({ ...turn, before: known }, [fresh], false).map((t) => [t.table, t.made])).toEqual([[5, false]]);
  });

  it("says what a save changed, when both saves are known and small enough", () => {
    const a = Buffer.from("room,seats\nA,4\nB,6\n");
    const b = Buffer.from("room,seats\nA,5\nC,2\nD,1\n");
    expect(tableChangeOf(a, b)).toEqual({ changed: 1, added: 2, removed: 1 });
    expect(tableChangeOf(a, a)).toEqual({ changed: 0, added: 0, removed: 0 });
    expect(tableChangeOf(null, b)).toBeNull();
    expect(tableChangeOf(a, undefined)).toBeNull();
  });

  it("writes the entries as the protocol has them", () => {
    const saved = tablesOfTurn(turn, onDisk, false).map((t) => (t.made ? t : { ...t, changed: 3, added: 2, removed: 0 }));
    const entries = tableEntriesOf(saved, { cwd: "/p", group: "g-1", at: "2026-12-24T10:00:00.000Z" });
    expect(entries[0]).toEqual({ kind: "table", text: "Made a table t2", at: "2026-12-24T10:00:00.000Z", cwd: "/p", group: "g-1", table: 2, name: "t2", made: true, file: "t2.csv", rows: 2, columns: 3, bytes: 100, saved: new Date(1_020_000).toISOString() });
    expect(entries[1]).toMatchObject({ text: "Updated a table t1", made: false, changed: 3, added: 2, removed: 0 });
    for (const e of entries) expect(ActivityEntry.parse(e)).toEqual(e);
    const fixture = JSON.parse(readFileSync(join(fixtures, "daemon.activity.table.json"), "utf8")) as { entries: Record<string, unknown>[] };
    expect(Object.keys(entries[1]!).sort()).toEqual(Object.keys(fixture.entries[1]!).filter((k) => k !== "peek").sort());
  });

  it("is sent to a client that reads the card, and not to a Chrome extension from before it", () => {
    const entries = tableEntriesOf(tablesOfTurn(turn, onDisk, false), { cwd: "/p", group: "g-1", at: "2026-12-24T10:00:00.000Z" });
    expect(activityFor({ platform: "ios", version: "1.0.0" }, entries)).toHaveLength(2);
    expect(activityFor({ platform: "chrome", version: "0.8.0" }, entries)).toEqual([]);
    expect(activityFor({ platform: "chrome", version: "0.9.0" }, entries)).toHaveLength(2);
  });
});

describe("TableWork", () => {
  const session = { id: "gr-a", name: "a", agent: "claude", cwd: "/a", status: "idle", statusSince: "2026-12-24T10:00:00.000Z" } as Session;
  const folder = "/a/.grenade/table/gr-a/table-1";
  const at = (mtimeMs: number, rows: number): TableOnDisk => ({ folder, table: 1, path: `${folder}/rooms.csv`, mtimeMs, facts: { file: "rooms.csv", rows, columns: 2, bytes: 10, saved: new Date(mtimeMs).toISOString() } });

  it("ends a turn that made a table with its card, and the next that changed it with what changed", async () => {
    let clock = 1_000_000;
    let onDisk: TableOnDisk[] = [];
    let bytes = "";
    const noted: ActivityEntry[][] = [];
    const order: string[] = [];
    const work = new TableWork({
      registry: { get: () => session, list: () => [session] },
      activity: { noteCanvas: (_id, entries) => void (order.push("tables"), noted.push(entries)) },
      home: "/home",
      log: silentLogger,
      now: () => clock,
      afterModels: async () => void order.push("models"),
      scan: async () => onDisk,
      bytesOf: async () => Buffer.from(bytes),
    });
    work.statusChanged({ ...session, status: "working" });
    clock = 1_050_000;
    onDisk = [at(1_040_000, 2)];
    bytes = "room,seats\nA,4\nB,6\n";
    work.statusChanged({ ...session, status: "waiting", waitingFor: "done" });
    await work.settled();
    expect(noted).toHaveLength(1);
    expect(noted[0]![0]).toMatchObject({ kind: "table", text: "Made a table rooms", made: true, table: 1, rows: 2, cwd: "/a", group: "gr-a" });
    expect(noted[0]![0]).not.toHaveProperty("changed");
    expect(order).toEqual(["models", "tables"]);

    clock = 1_200_000;
    work.statusChanged({ ...session, status: "working" });
    await work.settled();
    // A question does not end the turn.
    work.statusChanged({ ...session, status: "waiting", waitingFor: "answer" });
    work.statusChanged({ ...session, status: "working" });
    clock = 1_250_000;
    onDisk = [at(1_240_000, 3)];
    bytes = "room,seats\nA,5\nB,6\nC,2\n";
    work.statusChanged({ ...session, status: "waiting", waitingFor: "done" });
    await work.settled();
    expect(noted).toHaveLength(2);
    expect(noted[1]![0]).toMatchObject({ text: "Updated a table rooms", made: false, rows: 3, changed: 1, added: 1, removed: 0 });

    // A turn that saved nothing adds nothing.
    clock = 1_300_000;
    work.statusChanged({ ...session, status: "working" });
    clock = 1_350_000;
    work.statusChanged({ ...session, status: "waiting", waitingFor: "done" });
    await work.settled();
    expect(noted).toHaveLength(2);
  });

  it("reads a group's tables from disk, a table kept elsewhere too", async () => {
    const cwd = temp();
    const group = join(cwd, ".grenade/table/gr-a");
    mkdirSync(join(group, "table-1"), { recursive: true });
    mkdirSync(join(group, "table-2"));
    mkdirSync(join(group, "table-3"));
    mkdirSync(join(cwd, "data"));
    writeFileSync(join(group, "table-1", "rooms.csv"), ROOMS);
    writeFileSync(join(cwd, "data", "prices.tsv"), "room\tprice\nA\t1\n");
    writeFileSync(join(group, "table-2", ".source"), "data/prices.tsv\n");
    const found = await tablesOnDisk(group, new TableReader());
    expect(found.map((t) => [t.table, t.facts.file, t.facts.rows, t.path])).toEqual([[1, "rooms.csv", 2, join(group, "table-1", "rooms.csv")], [2, "prices.tsv", 1, join(cwd, "data", "prices.tsv")]]);
    // Only the table kept elsewhere says where its file is.
    expect(found.map((t) => t.facts.path)).toEqual([undefined, join(cwd, "data", "prices.tsv")]);
  });
});

describe("table.read", () => {
  it("answers a served folder's table in parts of 1 MiB, and refuses the rest", async () => {
    const cwd = temp();
    const folder = join(cwd, ".grenade/table/gr-a/table-1");
    mkdirSync(folder, { recursive: true });
    const text = `id,value\n${"x".repeat(TABLE_PART_BYTES)}\nlast,1\n`;
    writeFileSync(join(folder, "big.csv"), text);
    utimesSync(join(folder, "big.csv"), 1_800_000_000, 1_800_000_000);
    const session = { id: "gr-a", name: "a", agent: "claude", cwd, status: "idle", statusSince: "2026-12-24T10:00:00.000Z" } as Session;
    const service = new TableService(() => [session], "/home");
    const address = { cwd, group: "gr-a", table: 1 };
    const first = await service.part(address);
    expect(first).toMatchObject({ cwd, group: "gr-a", table: 1, file: "big.csv", bytes: text.length, part: 0, parts: 2, saved: new Date(1_800_000_000_000).toISOString() });
    expect(first.data.length).toBe(TABLE_PART_BYTES);
    const second = await service.part(address, 1);
    expect(Buffer.concat([first.data, second.data]).toString("utf8")).toBe(text);
    const frame = { type: "table.part", id: "tb_1", ...second, data: second.data.toString("base64") };
    expect(DaemonFrame.safeParse(frame).success).toBe(true);
    await expect(service.part(address, 2)).rejects.toThrow("2 parts");
    await expect(service.part({ ...address, table: 2 })).rejects.toBeInstanceOf(TableError);
    await expect(service.part({ ...address, cwd: "/elsewhere" })).rejects.toBeInstanceOf(TableError);

    // An empty file has one empty part.
    writeFileSync(join(folder, "big.csv"), "");
    expect(await service.part(address)).toMatchObject({ bytes: 0, part: 0, parts: 1 });
    expect(tablePartsOf(0)).toBe(1);
    expect(tablePartsOf(TABLE_PART_BYTES)).toBe(1);
    expect(tablePartsOf(TABLE_PART_BYTES + 1)).toBe(2);
    expect(statSync(join(folder, "big.csv")).size).toBe(0);
  });

  it("reads the protocol's own part back", async () => {
    const part = JSON.parse(readFileSync(join(fixtures, "daemon.table.part.json"), "utf8")) as { data: string; file: string };
    const cwd = temp();
    const folder = join(cwd, ".grenade/table/g-cb1048/table-1");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, part.file), Buffer.from(part.data, "base64"));
    const session = { id: "gr-a", name: "a", agent: "claude", cwd, group: "g-cb1048", status: "idle", statusSince: "2026-12-24T10:00:00.000Z" } as Session;
    const reply = await new TableService(() => [session], "/home").part({ cwd, group: "g-cb1048", table: 1 }, 0);
    expect(reply.data.toString("base64")).toBe(part.data);
    expect(reply.bytes).toBe(Buffer.from(part.data, "base64").length);
    expect((await readFilePart(join(folder, part.file), 10, 5))!.data.length).toBe(5);
  });
});
