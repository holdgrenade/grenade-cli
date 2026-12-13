/**
 * Whose model it is (PROTOCOL.md "The model card", "Whose model"): which model folder a file a hook named is in, which
 * models a turn saved, and the `model` activity entries a turn ends with. Pure: `modelWork.ts` reads the folders.
 */
import { posix } from "node:path";
import { CanvasGroup, MODEL3D_FOLDER, modelCardText, modelNameOf, type ActivityEntry, type Model3DFacts } from "@grenade/protocol";
import { SAVE_SLACK_MS } from "../canvas/boardSaves.js";
import { modelNumberOf } from "./modelFolder.js";
import { namesChanged } from "./glbFacts.js";

/** The model folder a file is directly in, from an absolute path: null for any file that is not in one. */
export function modelFolderOfFile(path: string): string | null {
  if (!path.startsWith("/")) return null;
  const parts = posix.normalize(path).split("/");
  const [dot, dir] = MODEL3D_FOLDER.split("/");
  for (let i = parts.length - 5; i >= 1; i--) {
    if (parts[i] !== dot || parts[i + 1] !== dir) continue;
    const rest = parts.slice(i + 2);
    if (rest.length === 3 && CanvasGroup.safeParse(rest[0]).success && modelNumberOf(rest[1]!) !== null) return parts.slice(0, i + 4).join("/");
    return null;
  }
  return null;
}

/** A model of the session's group as it is on disk. */
export interface ModelOnDisk {
  folder: string;
  /** 2 for `model-2`. */
  model: number;
  facts: Model3DFacts;
  names: readonly string[];
  mtimeMs: number;
}

/** What the daemon noted of one turn. */
export interface ModelTurnNotes {
  start: number;
  end: number;
  /** The model folders a hook named a file in. */
  hooked: ReadonlySet<string>;
  /** The models there when the turn started, by folder; null when the daemon did not see the turn start. */
  before: ReadonlyMap<string, { mtimeMs: number; names: readonly string[] }> | null;
}

/** A model the turn saved. */
export interface SavedModel extends ModelOnDisk {
  made: boolean;
  added?: number;
  removed?: number;
}

/**
 * The models a turn saved, by number: each whose `.glb` was saved during it (not there at the start, or its save time
 * changed) that a hook named a file of, or that is the session's because no other session of the group worked then.
 * A turn the daemon did not see start keeps only those a hook named, saved since it was first seen.
 */
export function modelsOfTurn(turn: ModelTurnNotes, onDisk: readonly ModelOnDisk[], othersWorked: boolean): SavedModel[] {
  const out: SavedModel[] = [];
  for (const m of onDisk) {
    const hooked = turn.hooked.has(m.folder);
    if (!hooked && (othersWorked || !turn.before)) continue;
    const was = turn.before?.get(m.folder);
    const inTurn = m.mtimeMs >= turn.start - SAVE_SLACK_MS && m.mtimeMs <= turn.end + SAVE_SLACK_MS;
    const saved = turn.before ? !was || was.mtimeMs !== m.mtimeMs : inTurn;
    if (!saved || (!hooked && !inTurn)) continue;
    const made = turn.before ? !was : false;
    out.push({ ...m, made, ...(was ? namesChanged(was.names, m.names) : {}) });
  }
  return out.sort((a, b) => a.mtimeMs - b.mtimeMs || a.model - b.model);
}

/** The `model` entries of a turn, one a model, in the order they were last saved. */
export function modelEntriesOf(saved: readonly SavedModel[], c: { cwd: string; group: string; at: string }): ActivityEntry[] {
  return saved.map((m) => {
    const name = modelNameOf(m.facts.file);
    return {
      kind: "model" as const,
      text: modelCardText(m.made, name),
      at: c.at,
      cwd: c.cwd,
      group: c.group,
      model: m.model,
      name,
      made: m.made,
      ...m.facts,
      ...(m.added !== undefined && m.removed !== undefined ? { added: m.added, removed: m.removed } : {}),
    };
  });
}
