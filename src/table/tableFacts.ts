/**
 * A table's facts (PROTOCOL.md "Tables", "Facts"): its rows, columns and top left corner, read from at most the first
 * 64 MiB of its file. `factsOfText` is pure; `TableReader` reads a folder and keeps each table's facts until its file
 * changes.
 */
import { parseTable, tablePeekOf, type TableFacts } from "@grenade/protocol";
import { readFilePart, tableFileOf, type TableFile } from "./tableFile.js";

/** How much of a table's file is read for its facts. */
export const TABLE_FACTS_MAX_BYTES = 64 * 1024 * 1024;

/** The facts of a table's text (pure): `rows` and `columns` count what the text holds. */
export function factsOfText(text: string, file: { name: string; bytes: number; mtimeMs: number; path?: string; source?: string }): TableFacts {
  const table = parseTable(text);
  const peek = tablePeekOf(table);
  return {
    file: file.name,
    rows: table.rows.length,
    columns: table.head.length,
    bytes: file.bytes,
    saved: new Date(file.mtimeMs).toISOString(),
    ...(peek.head.length > 0 ? { peek } : {}),
    // A table kept elsewhere says where: a client cannot work that out from the table's folder.
    ...(file.source && file.path ? { path: file.path } : {}),
  };
}

/** A table as read from its folder. */
export interface TableRead {
  file: TableFile;
  facts: TableFacts;
}

export class TableReader {
  private readonly kept = new Map<string, { key: string; facts: TableFacts }>();

  /** The table a folder shows, with its facts; null when it shows none. */
  async read(folder: string): Promise<TableRead | null> {
    const file = await tableFileOf(folder);
    if (!file) {
      this.kept.delete(folder);
      return null;
    }
    const key = `${file.path}\n${file.mtimeMs}\n${file.bytes}`;
    const kept = this.kept.get(folder);
    if (kept?.key === key) return { file, facts: kept.facts };
    const part = await readFilePart(file.path, 0, TABLE_FACTS_MAX_BYTES);
    if (!part) return null;
    const facts = factsOfText(part.data.toString("utf8"), file);
    this.kept.set(folder, { key, facts });
    return { file, facts };
  }
}
