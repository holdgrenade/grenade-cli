/**
 * A group's 3D model as it is published (PROTOCOL.md "Publishing", Models): which files of its folder
 * (`.grenade/model/<group>/model-<n>`) go up, read with care, and a watch on them. The `.glb` saved last is the model,
 * as the Mac app shows it, and the names file is the same name ending `.json`. Nothing else of the folder is read.
 */
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { SHARE_ASSET_MAX_BYTES, SHARE_MODEL_MAX_BYTES } from "@grenade/protocol";

export interface ModelFile {
  name: string;
  bytes: number;
  mtimeMs: number;
}

/** A model folder's `.glb` (the one saved last; by name when two were saved together) and its names file, or null with no `.glb`. */
export async function modelFilesOf(folder: string): Promise<{ glb: ModelFile; names?: ModelFile } | null> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const files: ModelFile[] = [];
  for (const e of entries) {
    if (!e.isFile() || e.name.startsWith(".")) continue;
    const st = await lstat(join(folder, e.name)).catch(() => null);
    if (st?.isFile()) files.push({ name: e.name, bytes: st.size, mtimeMs: st.mtimeMs });
  }
  const models = files.filter((f) => f.name.toLowerCase().endsWith(".glb"));
  if (models.length === 0) return null;
  const glb = models.reduce((best, f) => (f.mtimeMs > best.mtimeMs || (f.mtimeMs === best.mtimeMs && f.name > best.name) ? f : best));
  const names = files.find((f) => f.name === glb.name.replace(/\.glb$/i, "") + ".json");
  return { glb, ...(names ? { names } : {}) };
}

/** One file of a model folder, at most `max` bytes, or null when it is not a regular file there (never through a link). */
export async function readModelFile(folder: string, name: string, max: number): Promise<Buffer | null> {
  if (name.includes("/") || name.includes("\\") || name.startsWith(".")) return null;
  const handle = await open(join(folder, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!handle) return null;
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > max) return null;
    const buffer = Buffer.alloc(st.size);
    let read = 0;
    while (read < buffer.length) {
      const { bytesRead } = await handle.read(buffer, read, buffer.length - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    return buffer.subarray(0, read);
  } finally {
    await handle.close();
  }
}

export const MODEL_GLB_MAX_BYTES = SHARE_MODEL_MAX_BYTES;
export const MODEL_NAMES_MAX_BYTES = SHARE_ASSET_MAX_BYTES;
export const MODEL_POLL_MS = 1000;

/** Tells `onChange` whenever the model's files change (another `.glb`, a save, the names file), looking every second. Returns how to stop. */
export function watchModelFolder(folder: string, onChange: () => void, every: (fn: () => void, ms: number) => () => void = realEvery): () => void {
  let last: string | undefined;
  let busy = false;
  return every(() => {
    if (busy) return;
    busy = true;
    modelFilesOf(folder)
      .then((f) => (f ? [f.glb, f.names].map((x) => (x ? `${x.name}\n${x.mtimeMs}\n${x.bytes}` : "")).join("\n\n") : "none"))
      .catch(() => "gone")
      .then((key) => {
        if (last !== undefined && key !== last) onChange();
        last = key;
      })
      .finally(() => {
        busy = false;
      });
  }, MODEL_POLL_MS);
}

function realEvery(fn: () => void, ms: number): () => void {
  const timer = setInterval(fn, ms);
  timer.unref?.();
  return () => clearInterval(timer);
}
