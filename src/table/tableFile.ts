/**
 * What a table folder shows (PROTOCOL.md "Tables"): its own `.csv` or `.tsv` (the one saved last), else the file
 * `.source` names in the project folder, read only when that file and every folder on its way are real (no symbolic
 * link). Also the group's table folders, one part of a file, and a watch on a folder's table. Reads only.
 */
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import { isTableFile, isTableSourcePath, TABLE_SOURCE_FILE, TABLE_SOURCE_MAX_BYTES } from "@grenade/protocol";
import { cwdOfTableFolder, sourcePathOf, tableNumberOf } from "./tableFolder.js";

/** The file a table folder shows. */
export interface TableFile {
  /** Where the file is. */
  path: string;
  /** Its bare name, `rooms.csv`. */
  name: string;
  bytes: number;
  mtimeMs: number;
  /** The path in the project folder that `.source` names, when the table is kept elsewhere. */
  source?: string;
}

/** At most `max` bytes of a regular file from `offset`, never through a link; null when it is not one. */
export async function readFilePart(path: string, offset: number, max: number): Promise<{ data: Buffer; bytes: number; mtimeMs: number } | null> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!handle) return null;
  try {
    const st = await handle.stat();
    if (!st.isFile()) return null;
    const buffer = Buffer.alloc(Math.max(0, Math.min(max, st.size - offset)));
    let read = 0;
    while (read < buffer.length) {
      const { bytesRead } = await handle.read(buffer, read, buffer.length - read, offset + read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    return { data: buffer.subarray(0, read), bytes: st.size, mtimeMs: st.mtimeMs };
  } finally {
    await handle.close();
  }
}

/** The file a path in the project folder names (`isTableSourcePath`), when it and every folder on its way are real. */
export async function sourceFileIn(cwd: string, path: string): Promise<TableFile | null> {
  if (!isTableSourcePath(path)) return null;
  const names = path.split("/");
  let at = cwd;
  for (const [i, name] of names.entries()) {
    at = join(at, name);
    const st = await lstat(at).catch(() => null);
    if (!st) return null;
    if (i < names.length - 1 ? !st.isDirectory() : !st.isFile()) return null;
    if (i === names.length - 1) return { path: at, name, bytes: st.size, mtimeMs: st.mtimeMs, source: path };
  }
  return null;
}

/** The table of a folder: its own file saved last (by name when two were saved together), else the one `.source` names; null with neither. */
export async function tableFileOf(folder: string): Promise<TableFile | null> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  let best: TableFile | null = null;
  for (const e of entries) {
    if (!e.isFile() || !isTableFile(e.name)) continue;
    const path = join(folder, e.name);
    const st = await lstat(path).catch(() => null);
    if (!st?.isFile()) continue;
    if (!best || st.mtimeMs > best.mtimeMs || (st.mtimeMs === best.mtimeMs && e.name > best.name)) best = { path, name: e.name, bytes: st.size, mtimeMs: st.mtimeMs };
  }
  if (best) return best;
  const pointer = await readFilePart(join(folder, TABLE_SOURCE_FILE), 0, TABLE_SOURCE_MAX_BYTES);
  if (!pointer) return null;
  return sourceFileIn(cwdOfTableFolder(folder), sourcePathOf(pointer.data.toString("utf8")));
}

/** A `table-<n>` folder of a group, with the table it shows. */
export interface TableInfo {
  /** The folder's name, `table-2`. */
  table: string;
  file: TableFile | null;
}

/** The `table-<n>` folders in a group's folder, by number, each with the table it shows. None when there is no folder. */
export async function listTables(groupFolder: string): Promise<TableInfo[]> {
  const entries = await readdir(groupFolder, { withFileTypes: true }).catch(() => []);
  const folders = entries
    .filter((e) => e.isDirectory() && tableNumberOf(e.name) !== null)
    .map((e) => e.name)
    .sort((a, b) => (tableNumberOf(a) ?? 0) - (tableNumberOf(b) ?? 0));
  return Promise.all(folders.map(async (table) => ({ table, file: await tableFileOf(posix.join(groupFolder, table)) })));
}

export const TABLE_POLL_MS = 1000;

/** Tells `onChange` whenever a folder's table changes (a save, another file, `.source`), looking every second. Returns how to stop. */
export function watchTableFolder(folder: string, onChange: () => void, every: (fn: () => void, ms: number) => () => void = realEvery): () => void {
  let last: string | undefined;
  let busy = false;
  return every(() => {
    if (busy) return;
    busy = true;
    tableFileOf(folder)
      .then((f) => (f ? `${f.path}\n${f.mtimeMs}\n${f.bytes}` : "none"))
      .catch(() => "gone")
      .then((key) => {
        if (last !== undefined && key !== last) onChange();
        last = key;
      })
      .finally(() => {
        busy = false;
      });
  }, TABLE_POLL_MS);
}

function realEvery(fn: () => void, ms: number): () => void {
  const timer = setInterval(fn, ms);
  timer.unref?.();
  return () => clearInterval(timer);
}
