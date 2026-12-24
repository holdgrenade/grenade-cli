/**
 * Whose table it is (PROTOCOL.md "The table card"): which table folder a file a hook named is in, which tables a turn
 * saved, what a save changed, and the `table` activity entries a turn ends with. Pure: `tableWork.ts` reads the folders.
 */
import { posix } from "node:path";
import { CanvasGroup, isTableFile, parseTable, TABLE_DIFF_MAX_BYTES, TABLE_FOLDER, tableCardText, tableDiff, tableNameOf, type ActivityEntry, type TableFacts } from "@grenade/protocol";
import { SAVE_SLACK_MS } from "../canvas/boardSaves.js";
import { tableNumberOf } from "./tableFolder.js";

/** The table folder a file is directly in, from an absolute path: null for any file that is not in one. */
export function tableFolderOfFile(path: string): string | null {
  if (!path.startsWith("/")) return null;
  const parts = posix.normalize(path).split("/");
  const [dot, dir] = TABLE_FOLDER.split("/");
  for (let i = parts.length - 5; i >= 1; i--) {
    if (parts[i] !== dot || parts[i + 1] !== dir) continue;
    const rest = parts.slice(i + 2);
    if (rest.length === 3 && CanvasGroup.safeParse(rest[0]).success && tableNumberOf(rest[1]!) !== null) return parts.slice(0, i + 4).join("/");
    return null;
  }
  return null;
}

/** The paths among those a tool wrote that a table may be: absolute, ending `.csv` or `.tsv`. */
export function tableFilesAmong(paths: readonly string[]): string[] {
  return paths.filter((p) => p.startsWith("/") && isTableFile(posix.basename(p)));
}

/** A table of the session's group as it is on disk. */
export interface TableOnDisk {
  folder: string;
  /** 2 for `table-2`. */
  table: number;
  /** Where its file is: in the folder, or where `.source` names. */
  path: string;
  facts: TableFacts;
  mtimeMs: number;
}

/** What the daemon noted of one turn. */
export interface TableTurnNotes {
  start: number;
  end: number;
  /** The table folders a hook named a file in. */
  hooked: ReadonlySet<string>;
  /** The `.csv` and `.tsv` files a hook named, wherever they are: a table kept elsewhere is named by its own path. */
  hookedFiles: ReadonlySet<string>;
  /** The tables there when the turn started, by folder; null when the daemon did not see the turn start. */
  before: ReadonlyMap<string, { path: string; mtimeMs: number }> | null;
}

/** A table the turn saved. */
export interface SavedTable extends TableOnDisk {
  made: boolean;
  changed?: number;
  added?: number;
  removed?: number;
}

/**
 * The tables a turn saved, by number: each whose file was saved during it (not there at the start, another file, or
 * its save time changed) that a hook named (a file in its folder, or the file itself), or that is the session's
 * because no other session of the group worked then. A turn the daemon did not see start keeps only those a hook
 * named, saved since it was first seen.
 */
export function tablesOfTurn(turn: TableTurnNotes, onDisk: readonly TableOnDisk[], othersWorked: boolean): SavedTable[] {
  const out: SavedTable[] = [];
  for (const t of onDisk) {
    const hooked = turn.hooked.has(t.folder) || turn.hookedFiles.has(t.path);
    if (!hooked && (othersWorked || !turn.before)) continue;
    const was = turn.before?.get(t.folder);
    const inTurn = t.mtimeMs >= turn.start - SAVE_SLACK_MS && t.mtimeMs <= turn.end + SAVE_SLACK_MS;
    // A table kept elsewhere is saved when the file `.source` names was, not when the folder came to name it.
    const elsewhere = posix.dirname(t.path) !== t.folder;
    const saved = !turn.before ? inTurn : was && was.path === t.path ? was.mtimeMs !== t.mtimeMs : elsewhere ? inTurn : true;
    if (!saved || (!hooked && !inTurn)) continue;
    out.push({ ...t, made: turn.before ? !was : false });
  }
  return out.sort((a, b) => a.mtimeMs - b.mtimeMs || a.table - b.table);
}

/** What a save changed (`tableDiff`), from the file's bytes before and after; null when either is not known or over `TABLE_DIFF_MAX_BYTES`. */
export function tableChangeOf(before: Buffer | null | undefined, after: Buffer | null | undefined): { changed: number; added: number; removed: number } | null {
  if (!before || !after || before.length > TABLE_DIFF_MAX_BYTES || after.length > TABLE_DIFF_MAX_BYTES) return null;
  return tableDiff(parseTable(before.toString("utf8")), parseTable(after.toString("utf8")));
}

/** The `table` entries of a turn, one a table, in the order they were last saved. */
export function tableEntriesOf(saved: readonly SavedTable[], c: { cwd: string; group: string; at: string }): ActivityEntry[] {
  return saved.map((t) => {
    const name = tableNameOf(t.facts.file);
    return {
      kind: "table" as const,
      text: tableCardText(t.made, name),
      at: c.at,
      cwd: c.cwd,
      group: c.group,
      table: t.table,
      name,
      made: t.made,
      ...t.facts,
      ...(!t.made && t.changed !== undefined && t.added !== undefined && t.removed !== undefined ? { changed: t.changed, added: t.added, removed: t.removed } : {}),
    };
  });
}
