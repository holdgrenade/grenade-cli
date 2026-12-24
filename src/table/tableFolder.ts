/**
 * A group's tables (PROTOCOL.md "Tables"): each a folder `<cwd>/.grenade/table/<group>/table-<n>` beside the group's
 * canvases and models, holding one `.csv` or `.tsv`, or `.source`, the path of one kept elsewhere in the project.
 * Names and numbers only: `tableFile.ts` reads what a folder holds.
 */
import { posix } from "node:path";
import { TABLE_FOLDER } from "@grenade/protocol";

/** A group's folder of tables under a (normalized) `cwd`: `<cwd>/.grenade/table/<group>`. */
export function tableGroupFolderOf(cwd: string, group: string): string {
  return posix.join(cwd, TABLE_FOLDER, group);
}

/** 2 for `table-2`; null for any other name. */
export function tableNumberOf(name: string): number | null {
  const match = /^table-([1-9]\d{0,3})$/.exec(name);
  return match ? Number(match[1]) : null;
}

/** The project folder a table folder is in: `/p` for `/p/.grenade/table/g-1/table-2`. */
export function cwdOfTableFolder(folder: string): string {
  return posix.resolve(folder, "../../../..");
}

/** `.source`'s line, as written by `grenade table show`: the path as it is, then a line break. */
export function sourceFileText(path: string): string {
  return `${path}\n`;
}

/** The path `.source` names: its first line without the spaces around it. */
export function sourcePathOf(text: string): string {
  return (text.split(/\r?\n/)[0] ?? "").trim();
}
