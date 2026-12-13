/**
 * ModelWork (PROTOCOL.md "The model card"): which session saved which 3D model in which turn, and the `model` activity
 * entries a turn ends with. Command Center's `model` tiles come from the same record (`savedModels`). The turn is
 * `CanvasWork`'s: from the session becoming `working` to its leaving `working` for anything but a question. When it
 * starts, each of the group's models is read (save time, objects' names); while it runs, the hooks name the model
 * folders the agent wrote files in; when it ends, the models are read again and `modelsOfTurn` says which were the
 * session's. Nothing here writes: a model's folder is only read.
 */
import type { ActivityEntry, Session } from "@grenade/protocol";
import { posix } from "node:path";
import type { Logger } from "../log.js";
import { groupCwdOf } from "../canvas/canvasAccess.js";
import { workedDuring, writtenPathsOf } from "../canvas/boardSaves.js";
import { readModel } from "./glbFacts.js";
import { listModels, modelGroupFolderOf, modelNumberOf } from "./modelFolder.js";
import { modelEntriesOf, modelFolderOfFile, modelsOfTurn, type ModelOnDisk } from "./modelSaves.js";

/** The most models kept in one session's record, for Command Center. */
export const MODEL_RECORD_KEEP = 100;
const SPANS_KEEP_MS = 24 * 3_600_000;

/** A model the record says a session saved. */
export interface RecordedModel {
  cwd: string;
  group: string;
  model: number;
  folder: string;
  name: string;
  objects: number;
  /** The save its picture is of, ISO 8601. */
  saved: string;
}

export interface ModelWorkDeps {
  registry: { get(id: string): Session | undefined; list(): Session[] };
  activity: { noteCanvas(id: string, entries: ActivityEntry[], turnStart: number): void };
  home: string;
  log: Logger;
  now?: () => number;
  /** Resolves once the turn's `canvas` entries are out, so the model card follows them. */
  afterCanvas?: () => Promise<void>;
  /** For tests: the models of a group. */
  scan?: (groupFolder: string) => Promise<ModelOnDisk[]>;
}

interface Turn {
  start: number;
  before: Map<string, { mtimeMs: number; names: readonly string[] }> | null;
  hooked: Set<string>;
  reading: Promise<void>;
}

/** The models in a group's folder, each read. */
export async function modelsOnDisk(groupFolder: string): Promise<ModelOnDisk[]> {
  const out: ModelOnDisk[] = [];
  for (const info of await listModels(groupFolder)) {
    const folder = posix.join(groupFolder, info.model);
    const read = info.files.length > 0 ? await readModel(folder) : null;
    if (read) out.push({ folder, model: modelNumberOf(info.model)!, ...read });
  }
  return out;
}

export class ModelWork {
  private readonly turns = new Map<string, Turn>();
  private readonly working = new Set<string>();
  private readonly spans = new Map<string, { from: number; to: number | null }[]>();
  private readonly record = new Map<string, RecordedModel[]>();
  private readonly now: () => number;
  private readonly scan: (groupFolder: string) => Promise<ModelOnDisk[]>;
  private readonly ending = new Set<Promise<void>>();

  constructor(private readonly d: ModelWorkDeps) {
    this.now = d.now ?? Date.now;
    this.scan = d.scan ?? modelsOnDisk;
    for (const s of d.registry.list()) {
      if (s.status !== "working") continue;
      this.working.add(s.id);
      this.spans.set(s.id, [{ from: this.now(), to: null }]);
      this.turns.set(s.id, { start: this.now(), before: null, hooked: new Set(), reading: Promise.resolve() });
    }
  }

  /** A session changed: a turn starts when it starts working, and ends when it stops for anything but a question. */
  statusChanged(s: Session): void {
    const now = this.now();
    if (s.status === "working") {
      if (!this.working.has(s.id)) {
        this.working.add(s.id);
        this.spans.set(s.id, [...(this.spans.get(s.id) ?? []).filter((x) => x.to === null || x.to >= now - SPANS_KEEP_MS), { from: now, to: null }]);
      }
      if (!this.turns.has(s.id)) this.openTurn(s, now);
      return;
    }
    if (this.working.delete(s.id)) {
      for (const span of this.spans.get(s.id) ?? []) if (span.to === null) span.to = now;
    }
    const asking = s.status === "waiting" && s.waitingFor === "answer";
    if (!asking && this.turns.has(s.id)) this.closeTurn(s, now);
  }

  /** A hook of the session's agent: a file a tool wrote in a model's folder makes that model the session's. */
  hook(sessionId: string, event: unknown, toolName: unknown, toolInput: unknown, cwd: string | undefined): void {
    const session = this.d.registry.get(sessionId);
    if (!session) return;
    const folders = writtenPathsOf(event, toolName, toolInput, cwd ?? session.cwd).flatMap((p) => modelFolderOfFile(p) ?? []);
    if (folders.length === 0) return;
    let turn = this.turns.get(sessionId);
    if (!turn) {
      turn = { start: this.now(), before: null, hooked: new Set(), reading: Promise.resolve() };
      this.turns.set(sessionId, turn);
    }
    for (const f of folders) turn.hooked.add(f);
  }

  /** The models the record says a session saved between `from` and `to` (ms, by save time), oldest first. */
  savedModels(sessionId: string, from: number, to: number): RecordedModel[] {
    return (this.record.get(sessionId) ?? []).filter((m) => {
      const at = Date.parse(m.saved);
      return at >= from && at <= to;
    });
  }

  forget(id: string): void {
    this.turns.delete(id);
    this.working.delete(id);
    this.spans.delete(id);
    this.record.delete(id);
  }

  /** Resolves once every open turn's start is read, and every turn that has ended is read and its entries are out. */
  async settled(): Promise<void> {
    await Promise.all([...this.turns.values()].map((t) => t.reading));
    while (this.ending.size > 0) await Promise.all([...this.ending]);
  }

  private openTurn(s: Session, now: number): void {
    const turn: Turn = { start: now, before: null, hooked: new Set(), reading: Promise.resolve() };
    const place = this.placeOf(s);
    turn.reading = place
      ? this.scan(place.groupFolder)
          .then((models) => {
            turn.before = new Map(models.map((m) => [m.folder, { mtimeMs: m.mtimeMs, names: m.names }]));
          })
          .catch((e) => this.d.log.debug("Could not read a group's models at a turn's start", { session: s.id, error: e }))
      : Promise.resolve();
    this.turns.set(s.id, turn);
  }

  private closeTurn(s: Session, end: number): void {
    const turn = this.turns.get(s.id);
    if (!turn) return;
    this.turns.delete(s.id);
    const done = this.endTurn(s, turn, end)
      .catch((e) => this.d.log.debug("Could not read a turn's models", { session: s.id, error: e }))
      .finally(() => this.ending.delete(done));
    this.ending.add(done);
  }

  private async endTurn(s: Session, turn: Turn, end: number): Promise<void> {
    await turn.reading;
    const place = this.placeOf(s);
    if (!place) return;
    const onDisk = await this.scan(place.groupFolder);
    const others = this.d.registry.list().filter((o) => o.id !== s.id && (o.group ?? o.id) === place.group);
    const othersWorked = others.some((o) => workedDuring(this.spans.get(o.id) ?? [], turn.start, end));
    const saved = modelsOfTurn({ start: turn.start, end, hooked: turn.hooked, before: turn.before }, onDisk, othersWorked);
    if (saved.length === 0) return;
    await this.d.afterCanvas?.().catch(() => {});
    if (!this.d.registry.get(s.id)) return;
    const entries = modelEntriesOf(saved, { cwd: place.cwd, group: place.group, at: new Date(end).toISOString() });
    const recorded = saved.map((m, i): RecordedModel => ({ cwd: place.cwd, group: place.group, model: m.model, folder: m.folder, name: entries[i]!.name!, objects: m.facts.objects, saved: m.facts.saved }));
    this.record.set(s.id, [...(this.record.get(s.id) ?? []), ...recorded].slice(-MODEL_RECORD_KEEP));
    this.d.activity.noteCanvas(s.id, entries, turn.start);
    this.d.log.info("A turn saved 3D models", { session: s.id, models: saved.length });
  }

  private placeOf(s: Session): { cwd: string; group: string; groupFolder: string } | null {
    const cwd = groupCwdOf(s, this.d.registry.list(), this.d.home);
    if (!cwd) return null;
    const group = s.group ?? s.id;
    return { cwd, group, groupFolder: modelGroupFolderOf(cwd, group) };
  }
}
