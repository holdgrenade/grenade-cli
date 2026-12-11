/**
 * A group's 3D models, as the Grenade Mac app shows them: each a folder `<cwd>/.grenade/model/<group>/model-<n>`
 * beside the group's canvases, holding one `.glb` and optionally its names file (the same name ending `.json`).
 * The daemon keeps nothing about them: the app watches the folders. Reads only.
 */
import { readdir } from "node:fs/promises";
import { posix } from "node:path";

export const MODEL_FOLDER = ".grenade/model";

/** A group's folder of models under a (normalized) `cwd`: `<cwd>/.grenade/model/<group>`. */
export function modelGroupFolderOf(cwd: string, group: string): string {
  return posix.join(cwd, MODEL_FOLDER, group);
}

/** 2 for `model-2`; null for any other name. */
export function modelNumberOf(name: string): number | null {
  const match = /^model-([1-9]\d*)$/.exec(name);
  return match ? Number(match[1]) : null;
}

export interface ModelInfo {
  /** The folder's name, `model-2`. */
  model: string;
  /** Its `.glb` files, by name. */
  files: string[];
}

/** The `model-<n>` folders in a group's folder, by number, each with its `.glb` files. None when there is no folder. */
export async function listModels(groupFolder: string): Promise<ModelInfo[]> {
  const entries = await readdir(groupFolder, { withFileTypes: true }).catch(() => []);
  const folders = entries
    .filter((e) => e.isDirectory() && modelNumberOf(e.name) !== null)
    .map((e) => e.name)
    .sort((a, b) => (modelNumberOf(a) ?? 0) - (modelNumberOf(b) ?? 0));
  return Promise.all(
    folders.map(async (model) => {
      const names = await readdir(posix.join(groupFolder, model)).catch(() => []);
      return { model, files: names.filter((n) => n.toLowerCase().endsWith(".glb")).sort() };
    }),
  );
}
