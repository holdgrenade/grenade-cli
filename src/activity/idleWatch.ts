/**
 * Looks at the transcript of every session nobody follows, so what Claude Code writes without a hook reaches the
 * activity: a `!` command typed in the terminal fires none (PROTOCOL.md "Commands the user ran"). One `stat` per
 * session every `everyMs`; a transcript is read only when its size changed.
 */
export const IDLE_WATCH_EVERY_MS = 2000;

export interface IdleWatchPorts {
  /** The sessions to look at, each with its transcript: the live ones that are not being followed. */
  sessions(): { id: string; path: string }[];
  /** The file's size in bytes; throws when it is gone. */
  size(path: string): Promise<number>;
  /** Reads what the transcript gained into the session's activity. */
  read(sessionId: string, path: string): Promise<unknown>;
}

export class IdleWatch {
  /** The size of each session's transcript at the last look, by session and path. */
  private readonly sizes = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private looking = false;

  constructor(
    private readonly ports: IdleWatchPorts,
    private readonly everyMs = IDLE_WATCH_EVERY_MS,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.look(), this.everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One look at every session. A look still running when the next is due is not started again. */
  async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      const seen = new Set<string>();
      for (const { id, path } of this.ports.sessions()) {
        const key = `${id}\n${path}`;
        seen.add(key);
        try {
          const size = await this.ports.size(path);
          const was = this.sizes.get(key);
          this.sizes.set(key, size);
          // The first look only takes the size: the daemon read the transcript when it learned of it.
          if (was !== undefined && was !== size) await this.ports.read(id, path);
        } catch {
          // Gone or unreadable for now: the next look tries again.
        }
      }
      for (const key of [...this.sizes.keys()]) if (!seen.has(key)) this.sizes.delete(key);
    } finally {
      this.looking = false;
    }
  }
}
