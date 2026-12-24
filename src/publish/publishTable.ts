/**
 * A group's table as it is published (PROTOCOL.md "Publishing", Tables): the one file that goes up, `table.csv`. With
 * every column it is the file as it is on disk; with a list of columns it is the file read, the columns not named
 * left out, and written again with commas, so a column left out never leaves the computer. Pure.
 */
import { parseTable, SHARE_TABLE_MAX_BYTES, tableNameOf, tableToCsv, tableWithColumns } from "@grenade/protocol";

/** How much of a table's file is read to publish it with some columns left out; with every column, `SHARE_TABLE_MAX_BYTES`. */
export const TABLE_PUBLISH_READ_MAX_BYTES = 64 * 1024 * 1024;

/** The bytes a table's link holds: the file as it is, or only the columns named in `columns`. */
export function publishedTableBytes(file: Buffer, columns: readonly string[] | undefined): Buffer {
  if (!columns) return file;
  return Buffer.from(tableToCsv(tableWithColumns(parseTable(file.toString("utf8")), [...columns])), "utf8");
}

/** A table link's title: its file's name without `.csv` or `.tsv`. */
export function tableTitleOf(name: string): string {
  return tableNameOf(name).slice(0, 200) || "Table";
}

/** The sentence for a table too large to publish. */
export function tableTooLarge(bytes: number): string {
  return `The table is ${(bytes / 1024 / 1024).toFixed(1)} MB. A published table is at most ${SHARE_TABLE_MAX_BYTES / 1024 / 1024} MB.`;
}

/** The columns a link shows after a `publish.table`: `allColumns` shows every one, `columns` names them, neither keeps what the link has. */
export function columnsAfter(had: readonly string[] | undefined, columns: readonly string[] | undefined, allColumns: boolean): string[] | undefined {
  if (allColumns) return undefined;
  if (columns) return [...columns];
  return had ? [...had] : undefined;
}
