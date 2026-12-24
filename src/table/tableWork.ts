/**
 * TableWork (PROTOCOL.md "The table card"): which session saved which table in which turn, and the `table` activity
 * entries a turn ends with. The turn is `CanvasWork`'s: from the session becoming `working` to its leaving `working`
 * for anything but a question. When it starts, each of the group's tables is read (its file, save time, and its
 * bytes when they are at most `TABLE_DIFF_MAX_BYTES`); while it runs, the hooks name the table folders and the table
 * files the agent wrote; when it ends, the tables are read again, `tablesOfTurn` says which were the session's and
 * `tableChangeOf` what each save changed. Nothing here writes: a table's folder is only read.
 */
import type { ActivityEntry, Session } from "@grenade/protocol";
import { TABLE_DIFF_MAX_BYTES } from "@grenade/protocol";
import { posix } from "node:path";
import type { Logger } from "../log.js";
import { groupCwdOf } from "../canvas/canvasAccess.js";
import { workedDuring, writtenPathsOf } from "../canvas/boardSaves.js";
import { TableReader } from "./tableFacts.js";
import { listTables, readFilePart } from "./tableFile.js";
import { tableGroupFolderOf, tableNumberOf } from "./tableFolder.js";
import { tableChangeOf, tableEntriesOf, tableFilesAmong, tableFolderOfFile, tablesOfTurn, type SavedTable, type TableOnDisk } from "./tableSaves.js";

const SPANS_KEEP_MS = 24 * 3_600_000;

export interface TableWorkDeps {
  registry: { get(id: string): Session | undefined; list(): Session[] };
  activity: { noteCanvas(id: string, entries: ActivityEntry[], turnStart: number): void };
  home: string;
  log: Logger;
  now?: () => number;
  /** Resolves once the turn's `canvas` and `model` entries are out, so the table card follows them. */
  afterModels?: () => Promise<void>;
  /** For tests: the tables of a group. */
  scan?: (groupFolder: string) => Promise<TableOnDisk[]>;
  /** For tests: a table's bytes, or null when it is over `TABLE_DIFF_MAX_BYTES` or cannot be read. */
  bytesOf?: (table: TableOnDisk) => Promise<Buffer | null>;
}

interface Before {
  path: string;
  mtimeMs: number;
  bytes: Buffer | null;
}

interface Turn {
  start: number;
  before: Map<string, Before> | null;
  hooked: Set<string>;
  hookedFiles: Set<string>;
  reading: Promise<void>;
}

/** The tables in a group's folder, each read. */
export async function tablesOnDisk(groupFolder: string, reader: TableReader): Promise<TableOnDisk[]> {
  const out: TableOnDisk[] = [];
  for (const info of await listTables(groupFolder)) {
    const folder = posix.join(groupFolder, info.table);
    const read = info.file ? await reader.read(folder) : null;
    if (read) out.push({ folder, table: tableNumberOf(info.table)!, path: read.file.path, facts: read.facts, mtimeMs: read.file.mtimeMs });
  }
  return out;
}

/** A table's bytes as they are now, when it still has the size and save time that were read and is at most `TABLE_DIFF_MAX_BYTES`. */
async function bytesOnDisk(table: TableOnDisk): Promise<Buffer | null> {
  if (table.facts.bytes > TABLE_DIFF_MAX_BYTES) return null;
  const part = await readFilePart(table.path, 0, TABLE_DIFF_MAX_BYTES + 1);
  return part && part.mtimeMs === table.mtimeMs && part.data.length === part.bytes ? part.data : null;
}

export class TableWork {
  private readonly turns = new Map<string, Turn>();
  private readonly working = new Set<string>();
  private readonly spans = new Map<string, { from: number; to: number | null }[]>();
  private readonly now: () => number;
  private readonly scan: (groupFolder: string) => Promise<TableOnDisk[]>;
  private readonly bytesOf: (table: TableOnDisk) => Promise<Buffer | null>;
  private readonly ending = new Set<Promise<void>>();

  constructor(private readonly d: TableWorkDeps) {
    this.now = d.now ?? Date.now;
    const reader = new TableReader();
    this.scan = d.scan ?? ((groupFolder) => tablesOnDisk(groupFolder, reader));
    this.bytesOf = d.bytesOf ?? bytesOnDisk;
    for (const s of d.registry.list()) {
      if (s.status !== "working") continue;
      this.working.add(s.id);
      this.spans.set(s.id, [{ from: this.now(), to: null }]);
      this.turns.set(s.id, this.unseenTurn());
    }
  }

  /** A session changed: a turn starts when it starts working, and ends when it stops for anything but a question. */
  statusChanged(s: Session): void {
    const now = this.now();
    if (s.status === "working") {
      if (!this.working.has(s.id)) {
        this.working.add(s.id);
        this.spans.set(s.id, [...(this.spans.get(s.id) ?? []).filter((x) => x.to === null || x.to >= now - SPANS_KEEP_MS), { from: now, to: null }]);
      }
      if (!this.turns.has(s.id)) this.openTurn(s, now);
      return;
    }
    if (this.working.delete(s.id)) {
      for (const span of this.spans.get(s.id) ?? []) if (span.to === null) span.to = now;
    }
    const asking = s.status === "waiting" && s.waitingFor === "answer";
    if (!asking && this.turns.has(s.id)) this.closeTurn(s, now);
  }

  /** A hook of the session's agent: a file a tool wrote in a table's folder, or a table's file itself, makes that table the session's. */
  hook(sessionId: string, event: unknown, toolName: unknown, toolInput: unknown, cwd: string | undefined): void {
    const session = this.d.registry.get(sessionId);
    if (!session) return;
    const paths = writtenPathsOf(event, toolName, toolInput, cwd ?? session.cwd);
    const folders = paths.flatMap((p) => tableFolderOfFile(p) ?? []);
    const files = tableFilesAmong(paths);
    if (folders.length === 0 && files.length === 0) return;
    let turn = this.turns.get(sessionId);
    if (!turn) {
      turn = this.unseenTurn();
      this.turns.set(sessionId, turn);
    }
    for (const f of folders) turn.hooked.add(f);
    for (const f of files) turn.hookedFiles.add(f);
  }

  forget(id: string): void {
    this.turns.delete(id);
    this.working.delete(id);
    this.spans.delete(id);
  }

  /** Resolves once every open turn's start is read, and every turn that has ended is read and its entries are out. */
  async settled(): Promise<void> {
    await Promise.all([...this.turns.values()].map((t) => t.reading));
    while (this.ending.size > 0) await Promise.all([...this.ending]);
  }

  private unseenTurn(): Turn {
    return { start: this.now(), before: null, hooked: new Set(), hookedFiles: new Set(), reading: Promise.resolve() };
  }

  private openTurn(s: Session, now: number): void {
    const turn: Turn = { start: now, before: null, hooked: new Set(), hookedFiles: new Set(), reading: Promise.resolve() };
    const place = this.placeOf(s);
    turn.reading = place
      ? this.scan(place.groupFolder)
          .then(async (tables) => {
            const before = new Map<string, Before>();
            for (const t of tables) before.set(t.folder, { path: t.path, mtimeMs: t.mtimeMs, bytes: await this.bytesOf(t).catch(() => null) });
            turn.before = before;
          })
          .catch((e) => this.d.log.debug("Could not read a group's tables at a turn's start", { session: s.id, error: e }))
      : Promise.resolve();
    this.turns.set(s.id, turn);
  }

  private closeTurn(s: Session, end: number): void {
    const turn = this.turns.get(s.id);
    if (!turn) return;
    this.turns.delete(s.id);
    const done = this.endTurn(s, turn, end)
      .catch((e) => this.d.log.debug("Could not read a turn's tables", { session: s.id, error: e }))
      .finally(() => this.ending.delete(done));
    this.ending.add(done);
  }

  private async endTurn(s: Session, turn: Turn, end: number): Promise<void> {
    await turn.reading;
    const place = this.placeOf(s);
    if (!place) return;
    const onDisk = await this.scan(place.groupFolder);
    const others = this.d.registry.list().filter((o) => o.id !== s.id && (o.group ?? o.id) === place.group);
    const othersWorked = others.some((o) => workedDuring(this.spans.get(o.id) ?? [], turn.start, end));
    const saved: SavedTable[] = [];
    for (const t of tablesOfTurn({ start: turn.start, end, hooked: turn.hooked, hookedFiles: turn.hookedFiles, before: turn.before }, onDisk, othersWorked)) {
      const was = turn.before?.get(t.folder);
      const change = !t.made && was?.bytes ? tableChangeOf(was.bytes, await this.bytesOf(t).catch(() => null)) : null;
      saved.push({ ...t, ...(change ?? {}) });
    }
    if (saved.length === 0) return;
    await this.d.afterModels?.().catch(() => {});
    if (!this.d.registry.get(s.id)) return;
    this.d.activity.noteCanvas(s.id, tableEntriesOf(saved, { cwd: place.cwd, group: place.group, at: new Date(end).toISOString() }), turn.start);
    this.d.log.info("A turn saved tables", { session: s.id, tables: saved.length });
  }

  private placeOf(s: Session): { cwd: string; group: string; groupFolder: string } | null {
    const cwd = groupCwdOf(s, this.d.registry.list(), this.d.home);
    if (!cwd) return null;
    const group = s.group ?? s.id;
    return { cwd, group, groupFolder: tableGroupFolderOf(cwd, group) };
  }
}
