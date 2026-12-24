/**
 * What a published canvas holds (PROTOCOL.md "Publishing"): the boards of its scope, the other files of the folder
 * they name, a link's address, title and expiry, and the link as a client sees it. Pure: `publisher.ts` reads the
 * folder and talks to the host.
 */
import { basename } from "node:path";
import { expiresAt, isShareAssetPath, shareUrlFor, type CanvasBoard, type PublishedLink, type PublishExpiry, type PublishScope, type PublishState } from "@grenade/protocol";

/** One link as the daemon keeps it in published.json: the protocol's link, its key, and what the host has. */
export interface PublishRecord {
  token: string;
  key: string;
  kind: "canvas" | "plan" | "model" | "table";
  cwd: string;
  /** The canvas folder; for a plan, the plan file's folder. */
  folder: string;
  /** A plan's session, and its plan file's name (PROTOCOL.md "Plans"). */
  sessionId?: string;
  file?: string;
  /** Which group's canvas, when it was published as one. */
  group?: string;
  canvas?: string;
  /** Which of the group's models (`model-2` is 2), with `group`, for a model (PROTOCOL.md "Publishing", Models). */
  model?: number;
  /** Which of the group's tables (`table-2` is 2), with `group`, for a table (PROTOCOL.md "Publishing", Tables). */
  table?: number;
  /** A table's link: the names of the columns it shows; absent, every column. */
  columns?: string[];
  title: string;
  scope: PublishScope;
  expiry: PublishExpiry;
  expires?: string;
  created: string;
  updated: string;
  boards: number;
  state: PublishState;
  error?: string;
  /** The SHA-256 of the last manifest the host took, so an unchanged canvas sends nothing. */
  manifestSha?: string;
}

/** The boards a scope shows: every board, or those of the highest revision (all of them when none has one). */
export function boardsInScope(boards: CanvasBoard[], scope: PublishScope): CanvasBoard[] {
  if (scope === "all") return boards;
  const revisions = boards.map((b) => b.revision).filter((r): r is number => r !== undefined);
  if (revisions.length === 0) return boards;
  const newest = Math.max(...revisions);
  return boards.filter((b) => b.revision === newest);
}

/** A path in the folder that may go up beside the boards: bare names, in a subfolder or not, none hidden; not a page. */
export function isAssetName(name: string): boolean {
  return isShareAssetPath(name) && !/\.(html?|xhtml|svgz)$/i.test(name);
}

/** The files among `names` that a board's HTML names by a relative address: as written, or percent-encoded. */
export function referencedAssets(htmls: string[], names: string[]): string[] {
  return names.filter((name) => {
    if (!isAssetName(name)) return false;
    const forms = new Set([name, encodeURI(name), encodeURIComponent(name)]);
    return htmls.some((html) => [...forms].some((form) => html.includes(form)));
  });
}

/** A plan's title: its first heading without its marks (and without a leading "Plan:"), else the file's name. */
export function planTitleOf(text: string, file: string): string {
  for (const line of text.split("\n")) {
    const m = /^#{1,6} +(.+?)\s*#*\s*$/.exec(line.trim());
    if (!m) continue;
    const heading = m[1]!.replace(/^Plan(:| —| -) +/, "").trim() || m[1]!.trim();
    return heading.slice(0, 200);
  }
  return file.replace(/\.md$/i, "").slice(0, 200) || "Plan";
}

/** A page's title: the name of the folder whose canvas it is. */
export function titleOf(cwd: string): string {
  return basename(cwd.replace(/\/+$/, "")) || cwd;
}

/** The token and key of a new link, from random bytes (12 and 32), as base64url without padding. */
export function newSecrets(random: (n: number) => Buffer): { token: string; key: string } {
  return { token: random(12).toString("base64url"), key: random(32).toString("base64url") };
}

/** When a record runs out, chosen at `from`. */
export function withExpiry(record: PublishRecord, expiry: PublishExpiry, from: Date): PublishRecord {
  const expires = expiresAt(from, expiry);
  const { expires: _old, ...rest } = record;
  return { ...rest, expiry, ...(expires ? { expires } : {}) };
}

/** Whether a record has run out at `now`. */
export function isExpired(record: PublishRecord, now: Date): boolean {
  return record.expires !== undefined && Date.parse(record.expires) <= now.getTime();
}

/** The link as a client sees it: no key, no manifest hash. */
export function linkOf(record: PublishRecord, host: string): PublishedLink {
  return {
    token: record.token,
    kind: record.kind,
    cwd: record.cwd,
    folder: record.folder,
    ...(record.group !== undefined && record.canvas !== undefined ? { group: record.group, canvas: record.canvas } : {}),
    ...(record.kind === "model" && record.group !== undefined && record.model !== undefined ? { group: record.group, model: record.model } : {}),
    ...(record.kind === "table" && record.group !== undefined && record.table !== undefined ? { group: record.group, table: record.table, ...(record.columns ? { columns: record.columns } : {}) } : {}),
    ...(record.sessionId !== undefined && record.file !== undefined ? { sessionId: record.sessionId, file: record.file } : {}),
    title: record.title,
    url: shareUrlFor(host, record.token, record.kind),
    scope: record.scope,
    expiry: record.expiry,
    ...(record.expires ? { expires: record.expires } : {}),
    boards: record.boards,
    created: record.created,
    updated: record.updated,
    state: record.state,
    ...(record.error ? { error: record.error.slice(0, 500) } : {}),
  };
}

/** Every link, newest first. */
export function linksOf(records: PublishRecord[], host: string): PublishedLink[] {
  return [...records].sort((a, b) => b.created.localeCompare(a.created)).map((r) => linkOf(r, host));
}

/** A token as a log may show it: the first 4 characters. The token is the address, so it is never logged whole. */
export function tokenForLog(token: string): string {
  return `${token.slice(0, 4)}…`;
}
