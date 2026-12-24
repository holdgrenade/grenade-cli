/**
 * `grenade table`: where an agent in a Grenade session saves a table for the person to look at, its group's table
 * folders (`<folder>/.grenade/table/<group>/table-<n>`, PROTOCOL.md "Tables"). Grenade shows the `.csv` or `.tsv`
 * saved in one as a table, and shows it again whenever it is saved. Reads only.
 *
 * `grenade table show <path>` shows a `.csv` or `.tsv` kept elsewhere in the project, in place: it makes a new table
 * folder holding `.source`, one line naming the file. The file itself is not copied and not changed.
 */
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, resolve } from "node:path";
import { isTableFile, isTableSourcePath, TABLE_SOURCE_FILE, type Session } from "@grenade/protocol";
import type { Command } from "commander";
import { groupCwdOf } from "../canvas/canvasAccess.js";
import { listTables, sourceFileIn, type TableInfo } from "../table/tableFile.js";
import { sourceFileText, tableGroupFolderOf, tableNumberOf } from "../table/tableFolder.js";
import type { Control } from "./controlClient.js";

export interface TableCommandDeps {
  control: Control;
  /** The session this runs in (`GRENADE_SESSION`). */
  session?: string;
}

/** The name of a group's next table folder: one past the highest number. */
export function nextTableOf(tables: readonly TableInfo[]): string {
  return `table-${Math.max(0, ...tables.map((t) => tableNumberOf(t.table) ?? 0)) + 1}`;
}

/** What `grenade table` prints: the group's table folders, each with the file it shows, then a new one's folder. */
export function tableLines(groupFolder: string, tables: readonly TableInfo[]): string[] {
  const shows = (t: TableInfo) => (!t.file ? "empty (save a .csv here)" : t.file.source ? `shows ${t.file.source}` : t.file.name);
  return [
    ...tables.map((t) => `${posix.join(groupFolder, t.table)}  ${shows(t)}`),
    `${posix.join(groupFolder, nextTableOf(tables))}  a new table (make the folder)`,
  ];
}

/**
 * The path `.source` holds for a file, both as real paths (`realpath`): the file's path in the project folder. Throws
 * with the reason for a file that is not a table's, lies outside the project, or has a name `.source` may not hold.
 */
export function sourcePathFor(cwd: string, file: string): string {
  if (!isTableFile(posix.basename(file))) throw new Error(`${file} is not a .csv or .tsv file`);
  if (!file.startsWith(`${cwd}/`)) throw new Error(`${file} is not in this session's project (${cwd}): a table is shown from inside it`);
  const path = file.slice(cwd.length + 1);
  if (!isTableSourcePath(path)) throw new Error(`${path} cannot be shown in place: no folder on its way may be hidden, and it may be at most 12 folders deep. Save a copy in a table folder instead (\`grenade table\`).`);
  return path;
}

export function registerTableCommand(program: Command, d: TableCommandDeps): void {
  const place = async (named: string | undefined): Promise<{ cwd: string; groupFolder: string }> => {
    const id = named ?? d.session;
    if (!id) throw new Error("run this inside a Grenade session, or name one with --session");
    const sessions = await d.control<Session[]>("GET", "/sessions");
    const session = sessions.find((s) => s.id === id || s.id === `gr-${id}`);
    if (!session) throw new Error(`no session ${id}`);
    const cwd = groupCwdOf(session, sessions, homedir());
    if (!cwd) throw new Error(`${id} works in no folder to keep a table in`);
    return { cwd, groupFolder: tableGroupFolderOf(cwd, session.group ?? session.id) };
  };

  const table = program
    .command("table")
    .description("the folders a Grenade session saves a table (.csv, .tsv) in, for Grenade to show")
    .option("--session <name>", "the session (default: $GRENADE_SESSION)")
    .addHelpText(
      "after",
      [
        "",
        "Each line is a table folder of the session's group, then the folder for a new one. Save one .csv (or .tsv) in a",
        "folder: Grenade shows it as a table beside the session, and again each time the file is saved. To change a",
        "table the person commented on, save over the same file.",
        "",
        "How the file is read:",
        "  - The first line is the column names; every other line is a row.",
        "  - Fields are apart by a comma, a semicolon or a tab: whichever the first line has most of.",
        '  - A field in double quotes may hold the separator and line breaks; "" inside one is a quote.',
        "  - UTF-8. Give every row as many fields as there are column names, and make the first column name each row",
        "    (an id, a name) when you can: comments and changes are then told by it.",
        "",
        "A file kept elsewhere in the project: `grenade table show <path>` shows it in place, without a copy.",
      ].join("\n"),
    )
    .action(async (o: { session?: string }) => {
      const { groupFolder } = await place(o.session);
      for (const line of tableLines(groupFolder, await listTables(groupFolder))) console.log(line);
    });

  table
    .command("show <path>")
    .description("show a .csv or .tsv kept elsewhere in the project as a table, in place: nothing is copied")
    .action(async (path: string) => {
      const { cwd, groupFolder } = await place(table.opts<{ session?: string }>().session);
      const asked = resolve(path);
      if (!isTableFile(posix.basename(asked))) throw new Error(`${path} is not a .csv or .tsv file`);
      const info = await stat(asked).catch(() => null);
      if (!info) throw new Error(`there is no file ${asked}`);
      if (!info.isFile()) throw new Error(`${asked} is not a file`);
      const root = await realpath(cwd);
      const source = sourcePathFor(root, await realpath(asked));
      if (!(await sourceFileIn(root, source))) throw new Error(`${asked} cannot be read as a file of this project`);
      const tables = await listTables(groupFolder);
      const shown = tables.find((t) => t.file?.source === source);
      if (shown) {
        console.log(`${posix.join(groupFolder, shown.table)}  shows ${source} already`);
        return;
      }
      const folder = join(groupFolder, nextTableOf(tables));
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, TABLE_SOURCE_FILE), sourceFileText(source));
      console.log(`${folder}  shows ${source}`);
      console.log("Grenade shows the file where it is, and again each time it is saved. Nothing was copied.");
    });
}
