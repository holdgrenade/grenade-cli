/**
 * A table's file in parts, as `table.read` asks for it (PROTOCOL.md "Tables", "Reading one"): `TABLE_PART_BYTES` of
 * the file a table folder shows, for a folder the daemon serves a canvas of (a listed, kept or remembered group's
 * shared folder). Reads only.
 */
import { posix } from "node:path";
import { TABLE_PART_BYTES, type Session } from "@grenade/protocol";
import { allowedCanvasCwd } from "../canvas/canvasAccess.js";
import { readFilePart, tableFileOf } from "./tableFile.js";
import { tableGroupFolderOf } from "./tableFolder.js";

export class TableError extends Error {}

export interface TableAddress {
  cwd: string;
  group: string;
  table: number;
}

export interface TablePartReply extends TableAddress {
  file: string;
  saved: string;
  bytes: number;
  part: number;
  parts: number;
  data: Buffer;
}

/** How many parts a file of `bytes` is read in (pure): at least one, so an empty file has a part. */
export function tablePartsOf(bytes: number): number {
  return Math.max(1, Math.ceil(bytes / TABLE_PART_BYTES));
}

export class TableService {
  constructor(
    private readonly sessions: () => Session[],
    private readonly home: string,
  ) {}

  /** The table's folder, for an address the daemon serves. */
  folderOf(a: TableAddress): { cwd: string; folder: string } {
    const cwd = allowedCanvasCwd(a.cwd, this.sessions(), this.home);
    if (!cwd) throw new TableError(`No session works in ${a.cwd}, so it has no table to show.`);
    return { cwd, folder: posix.join(tableGroupFolderOf(cwd, a.group), `table-${a.table}`) };
  }

  async part(a: TableAddress, part: number = 0): Promise<TablePartReply> {
    const { cwd, folder } = this.folderOf(a);
    const file = await tableFileOf(folder);
    if (!file) throw new TableError("That folder holds no table.");
    const read = await readFilePart(file.path, part * TABLE_PART_BYTES, TABLE_PART_BYTES);
    if (!read) throw new TableError("The table's file could not be read.");
    const parts = tablePartsOf(read.bytes);
    if (part >= parts) throw new TableError(`The table has ${parts} ${parts === 1 ? "part" : "parts"}.`);
    return { cwd, group: a.group, table: a.table, file: file.name, saved: new Date(read.mtimeMs).toISOString(), bytes: read.bytes, part, parts, data: read.data };
  }
}
