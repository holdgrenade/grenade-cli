/**
 * Publishes canvases to secret links and keeps each page up to date (PROTOCOL.md "Publishing"). Each link watches its
 * canvas folder (the canvas's own `CanvasWatcher`, every 400 ms) and, once a change has held for 1.5 s, sends the host
 * a new manifest and the files it lacks. A link that failed tries again a minute later; one that ran out stops.
 * Links outlive the daemon: published.json holds them, and `start` picks every one up again.
 */
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { basename, dirname, join } from "node:path";
import { PUBLISHED_LINKS_MAX, SHARE_MODEL_FILE, SHARE_MODEL_NAMES_FILE, SHARE_PLAN_FILE, SHARE_TABLE_FILE, SHARE_TABLE_MAX_BYTES, type CanvasBoard, type PublishedLink, type PublishExpiry, type PublishScope, type ShareManifest } from "@grenade/protocol";
import type { CanvasListing } from "../canvas/canvasFolder.js";
import type { CanvasPick } from "../canvas/canvasService.js";
import type { Logger } from "../log.js";
import { boardsInScope, isExpired, linksOf, newSecrets, planTitleOf, referencedAssets, titleOf, tokenForLog, withExpiry, type PublishRecord } from "./publishPlan.js";
import type { AssetFile } from "./publishFolder.js";
import { MODEL_GLB_MAX_BYTES, MODEL_NAMES_MAX_BYTES, type ModelFile } from "./publishModel.js";
import { loadPublished, savePublished } from "./publishStore.js";
import { columnsAfter, publishedTableBytes, TABLE_PUBLISH_READ_MAX_BYTES, tableTitleOf, tableTooLarge } from "./publishTable.js";
import type { TableFile } from "../table/tableFile.js";
import type { ShareClient } from "./shareClient.js";

/** Why a link could not be made, changed or taken down; `message` is a sentence for the user. */
export class PublishError extends Error {}

/** How long a canvas must stay put before it goes up, so a board being written goes up once. */
export const PUBLISH_SETTLE_MS = 1500;
/** How long a failed link waits before it tries again. */
export const PUBLISH_RETRY_MS = 60_000;

export interface PublisherDeps {
  /** published.json. */
  path: string;
  client: ShareClient;
  /** The canvas folder a pick names; throws (a `CanvasError`) for one that is not served. */
  folderOf(pick: CanvasPick): string;
  /** What a group's canvas is called now (`canvasNameOf`), for a link's title. */
  nameOf(folder: string, canvas: string): Promise<string>;
  listCanvas(folder: string): Promise<CanvasListing>;
  watchCanvas(folder: string, current: CanvasListing, onChange: () => void): () => void;
  readBoard(folder: string, file: string): Promise<{ html: string }>;
  assetFiles(folder: string): Promise<AssetFile[]>;
  readAsset(folder: string, name: string): Promise<Buffer | null>;
  /** A session's plan file and its folder (PROTOCOL.md "Plans"), or undefined when it has none or its agent has no plans. */
  planOf?(sessionId: string): { path: string; cwd: string } | undefined;
  /** A plan file's text, or null when it is not a regular file. */
  readPlan?(path: string): Promise<Buffer | null>;
  /** Tells `onChange` whenever the file at `path` is saved. Returns how to stop. */
  watchPlan?(path: string, onChange: () => void): () => void;
  /** A group's model folder (PROTOCOL.md "Publishing", Models); throws (a `CanvasError`) for one that is not served. */
  modelFolderOf?(cwd: string, group: string, model: number): { cwd: string; folder: string };
  /** A model folder's `.glb` and names file, or null with no `.glb`. */
  modelFiles?(folder: string): Promise<{ glb: ModelFile; names?: ModelFile } | null>;
  /** One of them, at most `max` bytes, or null. */
  readModelFile?(folder: string, name: string, max: number): Promise<Buffer | null>;
  /** Tells `onChange` whenever a model folder's files change. Returns how to stop. */
  watchModel?(folder: string, onChange: () => void): () => void;
  /** A group's table folder (PROTOCOL.md "Publishing", Tables); throws (a `CanvasError`) for one that is not served. */
  tableFolderOf?(cwd: string, group: string, table: number): { cwd: string; folder: string };
  /** The file a table folder shows (its own, or the one `.source` names), or null with none. */
  tableFile?(folder: string): Promise<TableFile | null>;
  /** That file's bytes, at most `max`, or null when it is larger or not a regular file. */
  readTable?(path: string, max: number): Promise<Buffer | null>;
  /** Tells `onChange` whenever a table folder's table changes. Returns how to stop. */
  watchTable?(folder: string, onChange: () => void): () => void;
  /** The owner's name ("" for none), put in every manifest as who shared it (PROTOCOL.md "Comments"). */
  ownerName?: () => string;
  /** A link's comments, open and unread, for `PublishedLink.comments`. */
  commentsOf?: (token: string) => { open: number; unread: number } | undefined;
  log: Logger;
  now?: () => Date;
  random?: (n: number) => Buffer;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

interface Live {
  stopWatch?: () => void;
  timer?: unknown;
  /** The upload under way, if any. */
  running?: Promise<void>;
  again: boolean;
  /** Each file read, with its SHA-256, by its name, save time and size, so an unchanged file is not read again. */
  cache: Map<string, { bytes: Buffer; sha256: string }>;
  /** The bytes of every file of the last manifest, by name: what goes up when the host asks for one. */
  files: Map<string, Buffer>;
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const boardKey = (b: CanvasBoard) => `${b.file}\n${b.modified}\n${b.bytes}`;

export class Publisher extends EventEmitter {
  private records: PublishRecord[];
  private readonly live = new Map<string, Live>();
  private readonly now: () => Date;
  private readonly random: (n: number) => Buffer;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;
  private stopped = false;

  constructor(private readonly d: PublisherDeps) {
    super();
    this.records = loadPublished(d.path);
    this.now = d.now ?? (() => new Date());
    this.random = d.random ?? randomBytes;
    this.setTimer = d.setTimer ?? ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    });
    this.clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  }

  get host(): string {
    return this.d.client.host;
  }

  /** Every link, newest first, as a client sees them. */
  list(): PublishedLink[] {
    const links = linksOf(this.records, this.host);
    const commentsOf = this.d.commentsOf;
    if (!commentsOf) return links;
    return links.map((l) => {
      const comments = commentsOf(l.token);
      return comments ? { ...l, comments } : l;
    });
  }

  /** Every link with its key, and whether the host still serves it (PROTOCOL.md "Comments"). */
  commentLinks(): { token: string; key: string; live: boolean }[] {
    const now = this.now();
    return this.records.map((r) => ({ token: r.token, key: r.key, live: !isExpired(r, now) }));
  }

  /** Tells clients the links changed (their comments did). */
  touch(): void {
    this.changed();
  }

  /** Sends every page again (the owner's name changed). */
  refreshAll(): void {
    for (const token of this.live.keys()) this.schedule(token, 0);
  }

  /** Starts keeping every stored link up to date. */
  async start(): Promise<void> {
    for (const r of this.records) await this.follow(r.token);
  }

  /**
   * Publishes a canvas, or changes its link's scope or expiry; `newLink` gives it a new address; `token` points that
   * link at this canvas instead of its own (a canvas moved to another group keeps its address).
   */
  async publishCanvas(pick: CanvasPick, scope: PublishScope, expiry?: PublishExpiry, newLink?: boolean, moveToken?: string): Promise<PublishedLink[]> {
    let folder: string;
    try {
      folder = this.d.folderOf(pick);
    } catch (e) {
      throw new PublishError(e instanceof Error ? e.message : String(e));
    }
    const { cwd } = pick;
    const which = pick.group !== undefined && pick.canvas !== undefined ? { group: pick.group, canvas: pick.canvas } : {};
    const title = pick.canvas !== undefined ? await this.d.nameOf(folder, pick.canvas) : titleOf(cwd);
    const now = this.now();
    if (moveToken !== undefined) return this.repoint(moveToken, { cwd, folder, title, ...which }, scope, expiry, newLink === true, now);
    const existing = this.records.find((r) => r.folder === folder);
    if (existing && !newLink) {
      let next: PublishRecord = { ...existing, scope };
      if (expiry !== undefined && (expiry !== existing.expiry || isExpired(existing, now))) next = withExpiry(next, expiry, now);
      if (next.state === "expired" && !isExpired(next, now)) next = { ...next, state: "uploading" };
      this.replace(next);
      this.save();
      await this.follow(next.token);
      this.schedule(next.token, 0);
      this.changed();
      return this.list();
    }
    if (!existing && this.records.length >= PUBLISHED_LINKS_MAX) throw new PublishError(`A computer keeps at most ${PUBLISHED_LINKS_MAX} links. Unpublish one first.`);
    if (existing) await this.takeDown(existing);
    const { token, key } = newSecrets(this.random);
    const at = now.toISOString();
    const record = withExpiry(
      { token, key, kind: "canvas", cwd, folder, ...which, title, scope, expiry: "never", created: at, updated: at, boards: 0, state: "uploading" },
      expiry ?? existing?.expiry ?? "never",
      now,
    );
    this.records.push(record);
    this.save();
    this.d.log.info("Published a canvas", { folder, link: tokenForLog(token), scope });
    await this.follow(token);
    this.schedule(token, 0);
    this.changed();
    return this.list();
  }

  /**
   * Publishes a session's plan, always its newest version (PROTOCOL.md "Plans"), or changes its link's expiry;
   * `newLink` gives it a new address.
   */
  async publishPlan(sessionId: string, expiry?: PublishExpiry, newLink?: boolean): Promise<PublishedLink[]> {
    const plan = this.d.planOf?.(sessionId);
    if (!plan) throw new PublishError("This session has no plan to publish yet.");
    const now = this.now();
    const existing = this.records.find((r) => r.kind === "plan" && r.sessionId === sessionId);
    if (existing && !newLink) {
      let next: PublishRecord = { ...existing, folder: dirname(plan.path), file: basename(plan.path) };
      if (expiry !== undefined && (expiry !== existing.expiry || isExpired(existing, now))) next = withExpiry(next, expiry, now);
      if (next.state === "expired" && !isExpired(next, now)) next = { ...next, state: "uploading" };
      const moved = next.file !== existing.file || next.folder !== existing.folder;
      this.replace(next);
      this.save();
      if (moved) this.unfollow(next.token);
      await this.follow(next.token);
      this.schedule(next.token, 0);
      this.changed();
      return this.list();
    }
    if (!existing && this.records.length >= PUBLISHED_LINKS_MAX) throw new PublishError(`A computer keeps at most ${PUBLISHED_LINKS_MAX} links. Unpublish one first.`);
    if (existing) await this.takeDown(existing);
    const { token, key } = newSecrets(this.random);
    const at = now.toISOString();
    const text = (await this.d.readPlan?.(plan.path))?.toString("utf8") ?? "";
    const record = withExpiry(
      { token, key, kind: "plan", cwd: plan.cwd, folder: dirname(plan.path), sessionId, file: basename(plan.path),
        title: planTitleOf(text, basename(plan.path)), scope: "newest", expiry: "never", created: at, updated: at, boards: 0, state: "uploading" },
      expiry ?? existing?.expiry ?? "never",
      now,
    );
    this.records.push(record);
    this.save();
    this.d.log.info("Published a plan", { session: sessionId, link: tokenForLog(token) });
    await this.follow(token);
    this.schedule(token, 0);
    this.changed();
    return this.list();
  }

  /**
   * Publishes a group's 3D model, always as it is saved (PROTOCOL.md "Publishing", Models), or changes its link's
   * expiry; `newLink` gives it a new address.
   */
  async publishModel(cwd: string, group: string, model: number, expiry?: PublishExpiry, newLink?: boolean): Promise<PublishedLink[]> {
    if (!this.d.modelFolderOf || !this.d.modelFiles) throw new PublishError("This computer's Grenade does not publish 3D models.");
    let place: { cwd: string; folder: string };
    try {
      place = this.d.modelFolderOf(cwd, group, model);
    } catch (e) {
      throw new PublishError(e instanceof Error ? e.message : String(e));
    }
    const files = await this.d.modelFiles(place.folder);
    if (!files) throw new PublishError("That model has no .glb file to publish yet.");
    if (files.glb.bytes > MODEL_GLB_MAX_BYTES) throw new PublishError(tooLarge(files.glb));
    const now = this.now();
    const existing = this.records.find((r) => r.kind === "model" && r.folder === place.folder);
    if (existing && !newLink) {
      let next: PublishRecord = existing;
      if (expiry !== undefined && (expiry !== existing.expiry || isExpired(existing, now))) next = withExpiry(next, expiry, now);
      if (next.state === "expired" && !isExpired(next, now)) next = { ...next, state: "uploading" };
      this.replace(next);
      this.save();
      await this.follow(next.token);
      this.schedule(next.token, 0);
      this.changed();
      return this.list();
    }
    if (!existing && this.records.length >= PUBLISHED_LINKS_MAX) throw new PublishError(`A computer keeps at most ${PUBLISHED_LINKS_MAX} links. Unpublish one first.`);
    if (existing) await this.takeDown(existing);
    const { token, key } = newSecrets(this.random);
    const at = now.toISOString();
    const record = withExpiry(
      { token, key, kind: "model", cwd: place.cwd, folder: place.folder, group, model, title: modelTitleOf(files.glb.name),
        scope: "newest", expiry: "never", created: at, updated: at, boards: 0, state: "uploading" },
      expiry ?? existing?.expiry ?? "never",
      now,
    );
    this.records.push(record);
    this.save();
    this.d.log.info("Published a 3D model", { folder: place.folder, link: tokenForLog(token) });
    await this.follow(token);
    this.schedule(token, 0);
    this.changed();
    return this.list();
  }

  /**
   * Publishes a group's table, always as it is saved (PROTOCOL.md "Publishing", Tables), or changes its link's columns
   * or expiry: `columns` names the columns the link shows, `allColumns` shows every one again, neither keeps what the
   * link has; `newLink` gives it a new address.
   */
  async publishTable(cwd: string, group: string, table: number, show: { columns?: string[] | undefined; allColumns?: boolean | undefined } = {}, expiry?: PublishExpiry, newLink?: boolean): Promise<PublishedLink[]> {
    if (!this.d.tableFolderOf || !this.d.tableFile) throw new PublishError("This computer's Grenade does not publish tables.");
    let place: { cwd: string; folder: string };
    try {
      place = this.d.tableFolderOf(cwd, group, table);
    } catch (e) {
      throw new PublishError(e instanceof Error ? e.message : String(e));
    }
    const file = await this.d.tableFile(place.folder);
    if (!file) throw new PublishError("That table has no .csv or .tsv file to publish yet.");
    const now = this.now();
    const existing = this.records.find((r) => r.kind === "table" && r.folder === place.folder);
    const columns = columnsAfter(existing?.columns, show.columns, show.allColumns === true);
    if (!columns && file.bytes > SHARE_TABLE_MAX_BYTES) throw new PublishError(tableTooLarge(file.bytes));
    if (existing && !newLink) {
      const { columns: _had, ...rest } = existing;
      let next: PublishRecord = { ...rest, ...(columns ? { columns } : {}) };
      if (expiry !== undefined && (expiry !== existing.expiry || isExpired(existing, now))) next = withExpiry(next, expiry, now);
      if (next.state === "expired" && !isExpired(next, now)) next = { ...next, state: "uploading" };
      this.replace(next);
      this.save();
      await this.follow(next.token);
      this.schedule(next.token, 0);
      this.changed();
      return this.list();
    }
    if (!existing && this.records.length >= PUBLISHED_LINKS_MAX) throw new PublishError(`A computer keeps at most ${PUBLISHED_LINKS_MAX} links. Unpublish one first.`);
    if (existing) await this.takeDown(existing);
    const { token, key } = newSecrets(this.random);
    const at = now.toISOString();
    const record = withExpiry(
      { token, key, kind: "table", cwd: place.cwd, folder: place.folder, group, table, ...(columns ? { columns } : {}), title: tableTitleOf(file.name),
        scope: "newest", expiry: "never", created: at, updated: at, boards: 0, state: "uploading" },
      expiry ?? existing?.expiry ?? "never",
      now,
    );
    this.records.push(record);
    this.save();
    this.d.log.info("Published a table", { folder: place.folder, link: tokenForLog(token) });
    await this.follow(token);
    this.schedule(token, 0);
    this.changed();
    return this.list();
  }

  /** Points the link `token` at another canvas (one that moved), keeping its address; uploads from there at once. */
  private async repoint(
    token: string,
    to: { cwd: string; folder: string; title: string; group?: string; canvas?: string },
    scope: PublishScope,
    expiry: PublishExpiry | undefined,
    newLink: boolean,
    now: Date,
  ): Promise<PublishedLink[]> {
    if (newLink) throw new PublishError("A link is either moved or made new, not both.");
    const record = this.records.find((r) => r.token === token);
    if (!record) throw new PublishError("That link is not one of this computer's.");
    if (this.records.some((r) => r.token !== token && r.folder === to.folder)) throw new PublishError("That canvas has a link of its own already.");
    const { group: _g, canvas: _c, ...rest } = record;
    let next: PublishRecord = { ...rest, ...to, scope };
    if (expiry !== undefined && (expiry !== record.expiry || isExpired(record, now))) next = withExpiry(next, expiry, now);
    if (next.state === "expired" && !isExpired(next, now)) next = { ...next, state: "uploading" };
    this.unfollow(token);
    this.replace(next);
    this.save();
    this.d.log.info("Moved a published canvas", { folder: to.folder, link: tokenForLog(token) });
    await this.follow(token);
    this.schedule(token, 0);
    this.changed();
    return this.list();
  }

  /** Takes a link down at the host, then forgets it. */
  async remove(token: string): Promise<PublishedLink[]> {
    const record = this.records.find((r) => r.token === token);
    if (!record) throw new PublishError("That link is not one of this computer's.");
    await this.takeDown(record);
    this.d.log.info("Unpublished a canvas", { folder: record.folder, link: tokenForLog(token) });
    this.changed();
    return this.list();
  }

  /** Stops watching (the daemon is stopping); the links stay up. */
  stop(): void {
    this.stopped = true;
    for (const token of [...this.live.keys()]) this.unfollow(token);
  }

  private async takeDown(record: PublishRecord): Promise<void> {
    try {
      await this.d.client.remove(record.token, record.key);
    } catch (e) {
      throw new PublishError(`Could not take the link down, so it still works: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.unfollow(record.token);
    this.records = this.records.filter((r) => r.token !== record.token);
    this.save();
  }

  private replace(record: PublishRecord): void {
    this.records = this.records.map((r) => (r.token === record.token ? record : r));
  }

  private save(): void {
    try {
      savePublished(this.d.path, this.records);
    } catch (e) {
      this.d.log.error("Could not save the published links", { error: e instanceof Error ? e.message : String(e) });
    }
  }

  private changed(): void {
    this.emit("changed", this.list());
  }

  /** Watches a link's folder, once. */
  private async follow(token: string): Promise<void> {
    if (this.stopped || this.live.has(token)) return;
    const record = this.records.find((r) => r.token === token);
    if (!record) return;
    const live: Live = { again: false, cache: new Map(), files: new Map() };
    this.live.set(token, live);
    if (isExpired(record, this.now())) return;
    if (record.kind === "plan") {
      const stop = this.d.watchPlan?.(planPathOf(record), () => this.schedule(token, PUBLISH_SETTLE_MS));
      if (stop) live.stopWatch = stop;
      this.schedule(token, 0);
      return;
    }
    if (record.kind === "model") {
      const stop = this.d.watchModel?.(record.folder, () => this.schedule(token, PUBLISH_SETTLE_MS));
      if (stop) live.stopWatch = stop;
      this.schedule(token, 0);
      return;
    }
    if (record.kind === "table") {
      const stop = this.d.watchTable?.(record.folder, () => this.schedule(token, PUBLISH_SETTLE_MS));
      if (stop) live.stopWatch = stop;
      this.schedule(token, 0);
      return;
    }
    try {
      const listing = await this.d.listCanvas(record.folder);
      if (this.live.get(token) !== live) return;
      live.stopWatch = this.d.watchCanvas(record.folder, listing, () => this.schedule(token, PUBLISH_SETTLE_MS));
    } catch (e) {
      this.d.log.debug("Could not watch a published canvas", { folder: record.folder, error: e instanceof Error ? e.message : String(e) });
    }
    this.schedule(token, 0);
  }

  private unfollow(token: string): void {
    const live = this.live.get(token);
    if (!live) return;
    live.stopWatch?.();
    if (live.timer !== undefined) this.clearTimer(live.timer);
    this.live.delete(token);
  }

  private schedule(token: string, ms: number): void {
    const live = this.live.get(token);
    if (!live || this.stopped) return;
    if (live.timer !== undefined) this.clearTimer(live.timer);
    live.timer = this.setTimer(() => {
      live.timer = undefined;
      void this.sync(token);
    }, ms);
  }

  /** Brings one link's page up to date with its folder; one upload at a time per link, and once more if asked meanwhile. */
  sync(token: string): Promise<void> {
    const live = this.live.get(token);
    if (!live) return Promise.resolve();
    if (live.running) {
      live.again = true;
      return live.running;
    }
    live.running = (async () => {
      try {
        await this.upload(token, live);
      } finally {
        delete live.running;
        if (live.again && this.live.get(token) === live) {
          live.again = false;
          this.schedule(token, 0);
        }
      }
    })();
    return live.running;
  }

  /** Resolves once no upload is under way (tests). */
  async idle(): Promise<void> {
    for (;;) {
      const running = [...this.live.values()].map((l) => l.running).filter((r): r is Promise<void> => r !== undefined);
      if (running.length === 0) return;
      await Promise.all(running);
    }
  }

  private update(token: string, change: Partial<PublishRecord>, drop: (keyof PublishRecord)[] = []): PublishRecord | undefined {
    const record = this.records.find((r) => r.token === token);
    if (!record) return undefined;
    const next = { ...record, ...change };
    for (const k of drop) delete next[k];
    const moved = JSON.stringify(next) !== JSON.stringify(record);
    this.replace(next);
    if (moved) {
      this.save();
      this.changed();
    }
    return next;
  }

  private async upload(token: string, live: Live): Promise<void> {
    const record = this.records.find((r) => r.token === token);
    if (!record) return;
    const now = this.now();
    if (isExpired(record, now)) {
      live.stopWatch?.();
      delete live.stopWatch;
      this.update(token, { state: "expired" }, ["error"]);
      return;
    }
    try {
      const manifest = await this.manifestOf(record, live);
      const manifestSha = sha256(JSON.stringify(manifest));
      if (manifestSha === record.manifestSha && record.state === "live") return;
      if (record.state !== "uploading") this.update(token, { state: "uploading" }, ["error"]);
      const missing = await this.d.client.putManifest(record.token, record.key, manifest);
      for (const file of missing) {
        const bytes = live.files.get(file);
        if (!bytes) throw new PublishError(`"${file}" changed while it went up.`);
        await this.d.client.putFile(record.token, record.key, file, bytes);
      }
      if (!this.live.has(token)) return;
      this.update(token, {
        state: "live",
        boards: manifest.boards.length,
        manifestSha,
        ...(manifestSha !== record.manifestSha ? { updated: this.now().toISOString() } : {}),
      }, ["error"]);
    } catch (e) {
      if (!this.live.has(token)) return;
      const message = e instanceof Error ? e.message : String(e);
      this.d.log.info("Could not update a published canvas", { folder: record.folder, link: tokenForLog(token), error: message });
      this.update(token, { state: "failed", error: `${message} Trying again in a minute.` });
      this.schedule(token, PUBLISH_RETRY_MS);
    }
  }

  /** What a plan's page shows now: its file's text, as `plan.md`, under its first heading. */
  private async planManifestOf(record: PublishRecord, live: Live): Promise<ShareManifest> {
    const bytes = await this.d.readPlan?.(planPathOf(record));
    if (!bytes) throw new PublishError("The plan file is not there any more.");
    const title = planTitleOf(bytes.toString("utf8"), record.file ?? SHARE_PLAN_FILE);
    if (title !== record.title) this.update(record.token, { title });
    live.files = new Map([[SHARE_PLAN_FILE, bytes]]);
    const owner = this.d.ownerName?.() ?? "";
    return {
      kind: "plan",
      title,
      ...(owner ? { owner } : {}),
      scope: "newest",
      ...(record.expires ? { expires: record.expires } : {}),
      boards: [],
      assets: [{ file: SHARE_PLAN_FILE, bytes: bytes.length, sha256: sha256(bytes) }],
    };
  }

  /** What a model's page shows now: its `.glb` as `model.glb`, and its names file as `model.json`, under the file's name. */
  private async modelManifestOf(record: PublishRecord, live: Live): Promise<ShareManifest> {
    const files = await this.d.modelFiles?.(record.folder);
    if (!files) throw new PublishError("The model's .glb file is not there any more.");
    if (files.glb.bytes > MODEL_GLB_MAX_BYTES) throw new PublishError(tooLarge(files.glb));
    const cache = new Map<string, { bytes: Buffer; sha256: string }>();
    const read = async (file: ModelFile, max: number) => {
      const key = `${file.name}\n${file.mtimeMs}\n${file.bytes}`;
      let entry = live.cache.get(key);
      if (!entry) {
        const bytes = await this.d.readModelFile?.(record.folder, file.name, max);
        if (!bytes) return null;
        entry = { bytes, sha256: sha256(bytes) };
      }
      cache.set(key, entry);
      return entry;
    };
    const glb = await read(files.glb, MODEL_GLB_MAX_BYTES);
    if (!glb) throw new PublishError("The model's .glb file could not be read.");
    // A names file that is too large or gone leaves the model without names, as the app shows it then.
    const names = files.names ? await read(files.names, MODEL_NAMES_MAX_BYTES) : null;
    live.cache = cache;
    live.files = new Map([[SHARE_MODEL_FILE, glb.bytes], ...(names ? [[SHARE_MODEL_NAMES_FILE, names.bytes] as [string, Buffer]] : [])]);
    const title = modelTitleOf(files.glb.name);
    if (title !== record.title) this.update(record.token, { title });
    const owner = this.d.ownerName?.() ?? "";
    return {
      kind: "model",
      title,
      ...(owner ? { owner } : {}),
      scope: "newest",
      ...(record.expires ? { expires: record.expires } : {}),
      boards: [],
      assets: [
        { file: SHARE_MODEL_FILE, bytes: glb.bytes.length, sha256: glb.sha256 },
        ...(names ? [{ file: SHARE_MODEL_NAMES_FILE, bytes: names.bytes.length, sha256: names.sha256 }] : []),
      ],
    };
  }

  /** What a table's page shows now: its file as `table.csv`, with only the columns the link shows, under the file's name. */
  private async tableManifestOf(record: PublishRecord, live: Live): Promise<ShareManifest> {
    const file = await this.d.tableFile?.(record.folder);
    if (!file) throw new PublishError("The table's file is not there any more.");
    const max = record.columns ? TABLE_PUBLISH_READ_MAX_BYTES : SHARE_TABLE_MAX_BYTES;
    if (file.bytes > max) throw new PublishError(tableTooLarge(file.bytes));
    const key = `${file.path}\n${file.mtimeMs}\n${file.bytes}\n${record.columns ? JSON.stringify(record.columns) : "all"}`;
    let entry = live.cache.get(key);
    if (!entry) {
      const read = await this.d.readTable?.(file.path, max);
      if (!read) throw new PublishError("The table's file could not be read.");
      const bytes = publishedTableBytes(read, record.columns);
      entry = { bytes, sha256: sha256(bytes) };
    }
    if (entry.bytes.length > SHARE_TABLE_MAX_BYTES) throw new PublishError(tableTooLarge(entry.bytes.length));
    live.cache = new Map([[key, entry]]);
    live.files = new Map([[SHARE_TABLE_FILE, entry.bytes]]);
    const title = tableTitleOf(file.name);
    if (title !== record.title) this.update(record.token, { title });
    const owner = this.d.ownerName?.() ?? "";
    return {
      kind: "table",
      title,
      ...(owner ? { owner } : {}),
      scope: "newest",
      ...(record.expires ? { expires: record.expires } : {}),
      boards: [],
      assets: [{ file: SHARE_TABLE_FILE, bytes: entry.bytes.length, sha256: entry.sha256 }],
    };
  }

  /** What the page should show now: the boards of the scope, read, and the files they name. */
  private async manifestOf(record: PublishRecord, live: Live): Promise<ShareManifest> {
    if (record.kind === "plan") return this.planManifestOf(record, live);
    if (record.kind === "model") return this.modelManifestOf(record, live);
    if (record.kind === "table") return this.tableManifestOf(record, live);
    const cache = new Map<string, { bytes: Buffer; sha256: string }>();
    const files = new Map<string, Buffer>();
    const readOnce = async (key: string, read: () => Promise<Buffer | null>) => {
      let entry = live.cache.get(key) ?? cache.get(key);
      if (!entry) {
        const bytes = await read();
        if (!bytes) return null;
        entry = { bytes, sha256: sha256(bytes) };
      }
      cache.set(key, entry);
      return entry;
    };

    const listing = await this.d.listCanvas(record.folder);
    const boards: ShareManifest["boards"] = [];
    const htmls: string[] = [];
    for (const b of boardsInScope(listing.boards, record.scope)) {
      const entry = await readOnce(`b\n${boardKey(b)}`, async () => Buffer.from((await this.d.readBoard(record.folder, b.file)).html, "utf8"));
      if (!entry) continue;
      files.set(b.file, entry.bytes);
      htmls.push(entry.bytes.toString("utf8"));
      boards.push({
        file: b.file,
        name: b.name,
        ...(b.revision !== undefined ? { revision: b.revision } : {}),
        ...(b.letter !== undefined ? { letter: b.letter } : {}),
        width: b.width,
        height: b.height,
        bytes: entry.bytes.length,
        sha256: entry.sha256,
      });
    }

    const found = await this.d.assetFiles(record.folder);
    const named = new Set(referencedAssets(htmls, found.map((f) => f.name)));
    const assets: ShareManifest["assets"] = [];
    for (const f of found) {
      if (!named.has(f.name)) continue;
      const entry = await readOnce(`a\n${f.name}\n${f.mtimeMs}\n${f.bytes}`, () => this.d.readAsset(record.folder, f.name));
      if (!entry) continue;
      files.set(f.name, entry.bytes);
      assets.push({ file: f.name, bytes: entry.bytes.length, sha256: entry.sha256 });
    }

    // Only what this manifest uses stays cached.
    live.cache = cache;
    live.files = files;
    const owner = this.d.ownerName?.() ?? "";
    return { title: record.title, ...(owner ? { owner } : {}), scope: record.scope, ...(record.expires ? { expires: record.expires } : {}), boards, assets };
  }
}

/** Where a plan link's file lies. */
function planPathOf(record: PublishRecord): string {
  return join(record.folder, record.file ?? SHARE_PLAN_FILE);
}

/** A model's title: its file's name without `.glb`. */
function modelTitleOf(name: string): string {
  return name.replace(/\.glb$/i, "").slice(0, 200) || "3D model";
}

const tooLarge = (glb: ModelFile) => `The model is ${(glb.bytes / 1024 / 1024).toFixed(1)} MB. A published model is at most ${MODEL_GLB_MAX_BYTES / 1024 / 1024} MB.`;
