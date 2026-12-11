/**
 * The share host's HTTP API from the daemon's side (PROTOCOL.md "Share host"): the manifest, the files it lacks, and
 * taking a link down. Every call has a time limit and rejects with `ShareHostError`, whose message is a sentence for
 * the user.
 */
import { ShareCommentPostReply, ShareCommentsReply, ShareError, ShareManifestReply, type ShareCommentEvent, type ShareCommentPost, type ShareManifest } from "@grenade/protocol";

export class ShareHostError extends Error {
  constructor(
    message: string,
    /** The HTTP status, 0 when the host did not answer. */
    readonly status: number,
  ) {
    super(message);
  }
}

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Uint8Array; signal: AbortSignal }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown>; text(): Promise<string> }>;

const TIMEOUT_MS = 30_000;
/** A file gets this much longer per byte: a 25 MiB model has nine minutes, at 50 KB a second. */
const SLOWEST_BYTES_PER_MS = 50;

export class ShareClient {
  constructor(
    readonly host: string,
    private readonly fetcher: Fetch = fetch as unknown as Fetch,
  ) {}

  private url(path: string): string {
    return `${this.host.replace(/\/+$/, "")}${path}`;
  }

  private async call(method: string, path: string, key: string, body?: string | Uint8Array, type?: string, timeout = TIMEOUT_MS) {
    let response;
    try {
      response = await this.fetcher(this.url(path), {
        method,
        headers: { Authorization: `Bearer ${key}`, ...(type ? { "Content-Type": type } : {}) },
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new ShareHostError("The share host did not answer.", 0);
    }
    if (response.ok) return response;
    let message = `The share host answered ${response.status}.`;
    try {
      const parsed = ShareError.safeParse(await response.json());
      if (parsed.success) message = parsed.data.message;
    } catch {
      // Not JSON: keep the status.
    }
    throw new ShareHostError(message, response.status);
  }

  /** Sends what the page shows; resolves with the files the host lacks. */
  async putManifest(token: string, key: string, manifest: ShareManifest): Promise<string[]> {
    const response = await this.call("PUT", `/v1/c/${token}`, key, JSON.stringify(manifest), "application/json");
    const parsed = ShareManifestReply.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new ShareHostError("The share host answered something unexpected.", response.status);
    return parsed.data.missing;
  }

  async putFile(token: string, key: string, file: string, bytes: Uint8Array): Promise<void> {
    // An asset in a subfolder goes up at its path, each name encoded: `fonts/icons.woff2`.
    await this.call("PUT", `/v1/c/${token}/f/${file.split("/").map(encodeURIComponent).join("/")}`, key, bytes, "application/octet-stream", TIMEOUT_MS + Math.ceil(bytes.length / SLOWEST_BYTES_PER_MS));
  }

  /** A link's comment events after `after` (PROTOCOL.md "Comments"), oldest first, and the newest cursor. */
  async getComments(token: string, key: string, after?: string): Promise<{ events: ShareCommentEvent[]; cursor?: string }> {
    const response = await this.call("GET", `/c/${token}/comments${after ? `?after=${encodeURIComponent(after)}` : ""}`, key);
    const parsed = ShareCommentsReply.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new ShareHostError("The share host answered something unexpected.", response.status);
    return parsed.data.cursor !== undefined ? { events: parsed.data.events, cursor: parsed.data.cursor } : { events: parsed.data.events };
  }

  /** Posts the owner's event (a reply, a resolve, a reopen, a delete); resolves with the event as the host kept it. */
  async postComment(token: string, key: string, post: ShareCommentPost): Promise<ShareCommentEvent> {
    const response = await this.call("POST", `/v1/c/${token}/comments`, key, JSON.stringify(post), "application/json");
    const parsed = ShareCommentPostReply.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new ShareHostError("The share host answered something unexpected.", response.status);
    return parsed.data.event;
  }

  /** Takes a link down. A link the host does not have (404) is down already. */
  async remove(token: string, key: string): Promise<void> {
    try {
      await this.call("DELETE", `/v1/c/${token}`, key);
    } catch (e) {
      if (e instanceof ShareHostError && e.status === 404) return;
      throw e;
    }
  }
}
