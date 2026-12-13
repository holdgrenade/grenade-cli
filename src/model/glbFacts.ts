/**
 * What the daemon reads of a 3D model without drawing it (PROTOCOL.md "3D models", "Facts"): how many objects and
 * spaces its `.glb` and names file hold, and its objects' names, to say what a turn added and removed. Reads only:
 * the `.glb`'s JSON chunk (never its geometry) and the names file.
 */
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Model3DFacts } from "@grenade/protocol";
import { MODEL_NAMES_MAX_BYTES, modelFilesOf, readModelFile } from "../publish/publishModel.js";

/** The largest JSON chunk read from a `.glb`. */
export const GLB_JSON_MAX_BYTES = 32 * 1024 * 1024;

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"

/** Where a `.glb`'s JSON chunk is, from its first 20 bytes (pure): null for a file that is not a binary glTF 2. */
export function glbJsonSpan(head: Buffer): { offset: number; length: number } | null {
  if (head.length < 20 || head.readUInt32LE(0) !== GLB_MAGIC || head.readUInt32LE(4) !== 2) return null;
  const length = head.readUInt32LE(12);
  if (head.readUInt32LE(16) !== CHUNK_JSON || length === 0 || length > GLB_JSON_MAX_BYTES) return null;
  return { offset: 20, length };
}

/** The names of a glTF's nodes that have a mesh, in order (pure): "" for one without a name. None for anything unreadable. */
export function meshNodeNames(gltf: unknown): string[] {
  const nodes = (gltf as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.flatMap((n: unknown) => {
    const node = n as { mesh?: unknown; name?: unknown } | null;
    return typeof node?.mesh === "number" ? [typeof node.name === "string" ? node.name : ""] : [];
  });
}

/** What a names file lists (pure): each object as `<group>/<name>`, and how many spaces. Null for a file that is not one. */
export function namesFileFacts(json: unknown): { names: string[]; spaces: number } | null {
  const groups = (json as { groups?: unknown } | null)?.groups;
  if (typeof groups !== "object" || groups === null) return null;
  const names: string[] = [];
  let spaces = 0;
  for (const [group, value] of Object.entries(groups as Record<string, unknown>)) {
    const g = value as { objects?: unknown; spaces?: unknown } | null;
    if (Array.isArray(g?.objects)) for (const o of g.objects) names.push(`${group}/${typeof o === "string" ? o : ""}`);
    if (Array.isArray(g?.spaces)) spaces += g.spaces.length;
  }
  return { names, spaces };
}

/** How many names `after` has that `before` lacks, and the other way, counting a name as often as it occurs (pure). */
export function namesChanged(before: readonly string[], after: readonly string[]): { added: number; removed: number } {
  const left = new Map<string, number>();
  for (const n of before) left.set(n, (left.get(n) ?? 0) + 1);
  let added = 0;
  for (const n of after) {
    const had = left.get(n) ?? 0;
    if (had > 0) left.set(n, had - 1);
    else added++;
  }
  let removed = 0;
  for (const n of left.values()) removed += n;
  return { added, removed };
}

/** A model as read from its folder: its facts, its objects' names, and the `.glb`'s save time in ms. */
export interface ModelRead {
  facts: Model3DFacts;
  names: string[];
  mtimeMs: number;
}

/** Reads a model folder: null when it holds no `.glb`. */
export async function readModel(folder: string): Promise<ModelRead | null> {
  const files = await modelFilesOf(folder);
  if (!files) return null;
  let names = meshNodeNames(await glbJson(join(folder, files.glb.name)));
  let spaces = 0;
  if (files.names) {
    const text = await readModelFile(folder, files.names.name, MODEL_NAMES_MAX_BYTES);
    const listed = text ? namesFileFacts(parse(text.toString("utf8"))) : null;
    if (listed) {
      if (listed.names.length > 0) names = listed.names;
      spaces = listed.spaces;
    }
  }
  return {
    facts: { file: files.glb.name, objects: names.length, ...(spaces > 0 ? { spaces } : {}), bytes: files.glb.bytes, saved: new Date(files.glb.mtimeMs).toISOString() },
    names,
    mtimeMs: files.glb.mtimeMs,
  };
}

async function glbJson(path: string): Promise<unknown> {
  const file = await open(path, "r").catch(() => null);
  if (!file) return null;
  try {
    const head = Buffer.alloc(20);
    await file.read(head, 0, 20, 0);
    const span = glbJsonSpan(head);
    if (!span) return null;
    const json = Buffer.alloc(span.length);
    const { bytesRead } = await file.read(json, 0, span.length, span.offset);
    return parse(json.subarray(0, bytesRead).toString("utf8"));
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
