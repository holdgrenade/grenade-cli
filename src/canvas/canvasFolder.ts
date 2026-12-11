/**
 * Reads a canvas folder (PROTOCOL.md "Canvas"): the boards it holds, one board's file or another file a board names
 * (a picture beside it), and a group's canvases. Never writes, never follows a symbolic link: every folder from
 * `.grenade` down (`.grenade/canvas`, a group's folder, a canvas's, a subfolder of it) must be a real folder, a board
 * or a file a regular file opened with O_NOFOLLOW.
 */
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { CANVAS_BOARD_MAX_BYTES, CANVAS_BOARD_PART_BYTES, CANVAS_FILE_MAX_BYTES, canvasFileMimeOf, isCanvasFilePath, CANVAS_NAME_FILE, CANVAS_NAME_FILE_MAX_BYTES, CANVAS_SHARED, CANVASES_MAX, canvasNameOf, canvasNumberOf, canvasOwnNameOf, type CanvasBoard, type CanvasInfo } from "@grenade/protocol";
import { boardPartsOf, boardsFrom, boardTooLarge, boardTooLargeWhole, canvasFileTooLarge, isBoardFile, type BoardFile } from "./boardListing.js";

/** How much of a board is read for the size it asks for, as the Mac app does. */
const HEAD_BYTES = 8192;

/** Why a canvas or a board cannot be served; `message` is a sentence for the user. */
export class CanvasError extends Error {}

export interface CanvasListing {
  boards: CanvasBoard[];
  missing?: true;
  truncated?: true;
  /** The name the person gave a `canvas-<n>` (its `.name`), so a watch sees a rename. Never sent as it is. */
  ownName?: string;
}

/** What a board's first bytes said, kept while its save time and size stay the same, so a watcher reads each file once. */
export type HeadCache = Map<string, string>;

/** Is `path` a real folder? Null when it is not there; an error when it is something else (a link, a file). */
async function realFolder(path: string): Promise<boolean> {
  const st = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  });
  if (!st) return false;
  if (st.isSymbolicLink() || !st.isDirectory()) throw new CanvasError(`${path} is not a folder of its own, so it is not served as a canvas.`);
  return true;
}

/** The folder and each one above it up to `.grenade` are real folders (false: one is not there yet). */
async function canvasThere(folder: string): Promise<boolean> {
  const parts = folder.split("/");
  const at = parts.lastIndexOf(".grenade");
  // A folder with no `.grenade` in it: only it and the one above it, as for `.grenade/canvas`.
  const from = at > 0 ? at + 1 : parts.length - 1;
  for (let end = from; end <= parts.length; end++) {
    if (!(await realFolder(parts.slice(0, end).join("/") || dirname(folder)))) return false;
  }
  return true;
}

/** Reads up to `max` bytes of a regular file without following a link; null when it is not one. */
async function openBoard(path: string): Promise<{ read(max: number, from?: number): Promise<Buffer>; size: number; mtimeMs: number; close(): Promise<void> } | null> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!handle) return null;
  const st = await handle.stat();
  if (!st.isFile()) {
    await handle.close();
    return null;
  }
  return {
    size: st.size,
    mtimeMs: st.mtimeMs,
    async read(max, from = 0) {
      const buffer = Buffer.alloc(Math.max(0, Math.min(max, st.size - from)));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
      return buffer.subarray(0, bytesRead);
    },
    close: () => handle.close(),
  };
}

/**
 * The name the person gave the canvas in `folder` (PROTOCOL.md "Canvas", "A name of its own"): its `.name`, read
 * without following a link; null for `shared` (only a `canvas-<n>` has one), or when it is not there or empty.
 */
export async function readOwnName(folder: string): Promise<string | null> {
  if (canvasNumberOf(basename(folder)) === null) return null;
  const file = await openBoard(join(folder, CANVAS_NAME_FILE));
  if (!file) return null;
  try {
    return canvasOwnNameOf((await file.read(CANVAS_NAME_FILE_MAX_BYTES)).toString("utf8"));
  } finally {
    await file.close();
  }
}

/** The boards in `folder`, in Finder's order. A folder that is not there is `missing`, not an error. */
export async function listCanvas(folder: string, heads: HeadCache = new Map()): Promise<CanvasListing> {
  if (!(await canvasThere(folder))) return { boards: [], missing: true };
  const entries = await readdir(folder, { withFileTypes: true });
  const files: BoardFile[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    // `isFile()` is false for a link, so a link is never a board.
    if (!e.isFile() || !isBoardFile(e.name)) continue;
    const st = await lstat(join(folder, e.name)).catch(() => null);
    if (!st?.isFile()) continue;
    const key = `${e.name}\n${st.mtimeMs}\n${st.size}`;
    seen.add(key);
    let head = heads.get(key);
    if (head === undefined) {
      const board = await openBoard(join(folder, e.name));
      if (!board) continue;
      try {
        head = (await board.read(HEAD_BYTES)).toString("utf8");
      } finally {
        await board.close();
      }
      heads.set(key, head);
    }
    files.push({ file: e.name, mtimeMs: st.mtimeMs, bytes: st.size, head });
  }
  for (const key of heads.keys()) if (!seen.has(key)) heads.delete(key);
  const { boards, truncated } = boardsFrom(files);
  const ownName = await readOwnName(folder);
  return { boards, ...(truncated ? { truncated: true as const } : {}), ...(ownName ? { ownName } : {}) };
}

/** The first 8 KiB of a board, as UTF-8 (what its `<title>` and size are read from); "" when it cannot be read. */
export async function readHead(folder: string, file: string): Promise<string> {
  if (!isBoardFile(file)) return "";
  const board = await openBoard(join(folder, file));
  if (!board) return "";
  try {
    return (await board.read(HEAD_BYTES)).toString("utf8");
  } finally {
    await board.close();
  }
}

/** What `canvases` says of one canvas: its name (`canvasNameOf`), how many boards, when the newest was saved. */
export async function canvasInfoOf(folder: string, canvas: string): Promise<CanvasInfo> {
  const { boards, ownName } = await listCanvas(folder);
  const first = boards[0];
  const head = first ? await readHead(folder, first.file) : "";
  const modified = boards.reduce<string | undefined>((latest, b) => (!latest || b.modified > latest ? b.modified : latest), undefined);
  return {
    canvas,
    name: canvasNameOf(canvas, first ? { file: first.file, head } : undefined, ownName),
    boards: boards.length,
    ...(modified ? { modified } : {}),
  };
}

/**
 * A group's canvases (PROTOCOL.md "Canvas", "Several canvases"): each real folder `canvas-<n>` directly in `groupFolder`,
 * by number, then `shared` (the boards directly in `sharedFolder`, `.grenade/canvas`) while it has a board. A group's
 * folder that is not there yet has none.
 */
export async function listCanvases(groupFolder: string, sharedFolder: string): Promise<CanvasInfo[]> {
  const canvases: CanvasInfo[] = [];
  if (await canvasThere(groupFolder)) {
    const entries = await readdir(groupFolder, { withFileTypes: true });
    // `isDirectory()` is false for a link, so a link is never a canvas.
    const ids = entries
      .filter((e) => e.isDirectory() && canvasNumberOf(e.name) !== null)
      .map((e) => e.name)
      .sort((a, b) => canvasNumberOf(a)! - canvasNumberOf(b)!)
      .slice(0, CANVASES_MAX - 1);
    for (const id of ids) canvases.push(await canvasInfoOf(join(groupFolder, id), id));
  }
  const shared = await canvasInfoOf(sharedFolder, CANVAS_SHARED).catch(() => null);
  if (shared && shared.boards > 0) canvases.push(shared);
  return canvases;
}

/**
 * One board's file as UTF-8 text, at most `CANVAS_BOARD_MAX_BYTES`; with `whole`, for one `canvas.board` frame, at
 * most `CANVAS_BOARD_WHOLE_MAX_BYTES`. `CanvasError` when it is not a board here, or too large.
 */
export async function readBoard(folder: string, file: string, computer = "Mac", whole = false): Promise<{ html: string; modified: string; bytes: number }> {
  const notHere = new CanvasError(`"${file}" is not on this canvas.`);
  if (!isBoardFile(file) || !(await canvasThere(folder))) throw notHere;
  const board = await openBoard(join(folder, file));
  if (!board) throw notHere;
  try {
    const tooLarge = whole ? boardTooLargeWhole(file, board.size, 0, computer) : boardTooLarge(file, board.size, computer);
    if (tooLarge) throw new CanvasError(tooLarge);
    // No more than the size it had when opened, so a board still being written never reads past the cap.
    const data = await board.read(CANVAS_BOARD_MAX_BYTES);
    return { html: data.toString("utf8"), modified: new Date(board.mtimeMs).toISOString(), bytes: data.length };
  } finally {
    await board.close();
  }
}

/**
 * One part of a board's bytes (PROTOCOL.md "Canvas", "A board in parts"): those from `part × CANVAS_BOARD_PART_BYTES`,
 * with how many parts the file has now and its save time and size, under `readBoard`'s checks. Nothing is kept between
 * parts. `CanvasError` when it is not a board here, is over `CANVAS_BOARD_MAX_BYTES`, or has no such part (any more).
 */
export async function readBoardPart(folder: string, file: string, part: number, computer = "Mac"): Promise<{ data: Buffer; parts: number; modified: string; bytes: number }> {
  const notHere = new CanvasError(`"${file}" is not on this canvas.`);
  if (!isBoardFile(file) || !(await canvasThere(folder))) throw notHere;
  const board = await openBoard(join(folder, file));
  if (!board) throw notHere;
  try {
    const tooLarge = boardTooLarge(file, board.size, computer);
    if (tooLarge) throw new CanvasError(tooLarge);
    const parts = boardPartsOf(board.size);
    if (part >= parts) throw new CanvasError(`"${file.replace(/\.html?$/i, "")}" was saved again while it was read. Open it again.`);
    const data = await board.read(CANVAS_BOARD_PART_BYTES, part * CANVAS_BOARD_PART_BYTES);
    return { data, parts, modified: new Date(board.mtimeMs).toISOString(), bytes: board.size };
  } finally {
    await board.close();
  }
}

/**
 * Another file of the canvas in `folder` that a board names (PROTOCOL.md "Canvas", "A board's files"): a path of bare
 * names (`isCanvasFilePath`, never a page), every folder on its way a real folder, the file a regular one opened with
 * O_NOFOLLOW, at most `CANVAS_FILE_MAX_BYTES`. `CanvasError` with a sentence otherwise.
 */
export async function readCanvasFile(folder: string, file: string, computer = "Mac"): Promise<{ data: Buffer; mime: string; modified: string; bytes: number }> {
  const notHere = new CanvasError(`"${file}" is not on this canvas.`);
  if (!isCanvasFilePath(file) || !(await canvasThere(folder))) throw notHere;
  const dirs = file.split("/").slice(0, -1);
  for (let i = 1; i <= dirs.length; i++) {
    if (!(await realFolder(join(folder, ...dirs.slice(0, i))).catch(() => false))) throw notHere;
  }
  const opened = await openBoard(join(folder, file));
  if (!opened) throw notHere;
  try {
    const tooLarge = canvasFileTooLarge(file, opened.size, 0, computer);
    if (tooLarge) throw new CanvasError(tooLarge);
    // No more than the size it had when opened, so a file still being written never reads past the cap.
    const data = await opened.read(CANVAS_FILE_MAX_BYTES);
    return { data, mime: canvasFileMimeOf(file), modified: new Date(opened.mtimeMs).toISOString(), bytes: data.length };
  } finally {
    await opened.close();
  }
}

/**
 * Every board on a group's canvases, with its save time (PROTOCOL.md "The canvas card"): each real `canvas-<n>`
 * folder of `groupFolder`, then the `shared` canvas, `sharedFolder` itself. Only names and times are read, no file
 * is opened; a folder that is not there, or is a link, has none.
 */
export async function boardsOnDisk(groupFolder: string, sharedFolder: string): Promise<{ path: string; canvas: string; file: string; mtimeMs: number; birthtimeMs: number }[]> {
  const folders: { folder: string; canvas: string }[] = [];
  if (await canvasThere(groupFolder).catch(() => false)) {
    const entries = await readdir(groupFolder, { withFileTypes: true }).catch(() => []);
    for (const e of entries) if (e.isDirectory() && canvasNumberOf(e.name) !== null) folders.push({ folder: join(groupFolder, e.name), canvas: e.name });
  }
  folders.push({ folder: sharedFolder, canvas: CANVAS_SHARED });
  const out: { path: string; canvas: string; file: string; mtimeMs: number; birthtimeMs: number }[] = [];
  for (const { folder, canvas } of folders) {
    if (!(await canvasThere(folder).catch(() => false))) continue;
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isFile() || !isBoardFile(e.name)) continue;
      const path = join(folder, e.name);
      const st = await lstat(path).catch(() => null);
      if (st?.isFile()) out.push({ path, canvas, file: e.name, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs });
    }
  }
  return out;
}
