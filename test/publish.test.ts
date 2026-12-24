/** Publishing (PROTOCOL.md "Publishing"): what a link holds, the share host's API, and the publisher keeping a page up to date. */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DaemonFrame, type CanvasBoard, type ShareManifest } from "@grenade/protocol";
import { listCanvas, readBoard } from "../src/canvas/canvasFolder.js";
import { boardsInScope, isAssetName, linkOf, newSecrets, referencedAssets, titleOf, tokenForLog, withExpiry, type PublishRecord } from "../src/publish/publishPlan.js";
import { assetFiles, readAsset } from "../src/publish/publishFolder.js";
import { modelFilesOf, readModelFile } from "../src/publish/publishModel.js";
import { columnsAfter, publishedTableBytes, tableTitleOf } from "../src/publish/publishTable.js";
import { readFilePart, tableFileOf } from "../src/table/tableFile.js";
import { PublishError, Publisher, PUBLISH_RETRY_MS, PUBLISH_SETTLE_MS } from "../src/publish/publisher.js";
import { ShareClient, ShareHostError, type Fetch } from "../src/publish/shareClient.js";
import { loadPublished } from "../src/publish/publishStore.js";
import { publishedLines, tokenOf } from "../src/cli/publishCommand.js";
import { createLogger } from "../src/log.js";

const board = (file: string, revision?: number, letter?: string): CanvasBoard => ({
  file,
  name: file,
  ...(revision !== undefined ? { revision } : {}),
  ...(letter ? { letter } : {}),
  width: 1280,
  height: 800,
  modified: "2026-10-05T10:00:00.000Z",
  bytes: 10,
});

describe("what a link holds", () => {
  it("newest is the highest revision's boards; all is every board; no revisions is every board", () => {
    const boards = [board("x.html"), board("R7A.html", 7, "A"), board("R8A.html", 8, "A"), board("R8B.html", 8, "B")];
    expect(boardsInScope(boards, "newest").map((b) => b.file)).toEqual(["R8A.html", "R8B.html"]);
    expect(boardsInScope(boards, "all")).toHaveLength(4);
    expect(boardsInScope([board("a.html"), board("b.html")], "newest")).toHaveLength(2);
  });

  it("only files a board names go along, never a page or a hidden file", () => {
    const html = ['<img src="grenade-mark.svg"><img src="my%20logo.png">', "url('fonts/x.woff')"];
    expect(referencedAssets(html, ["grenade-mark.svg", "my logo.png", "secret.txt", ".env", "other.html"])).toEqual(["grenade-mark.svg", "my logo.png"]);
    expect(isAssetName("R1A · Hello.html")).toBe(false);
    expect(isAssetName(".DS_Store")).toBe(false);
    expect(isAssetName("current.png")).toBe(true);
    expect(isAssetName("fonts/icons.woff2")).toBe(true);
    expect(isAssetName("../icons.woff2")).toBe(false);
    expect(isAssetName(".cache/icons.woff2")).toBe(false);
    expect(referencedAssets(["@font-face{src:url(fonts/icons.woff2)}"], ["fonts/icons.woff2", "fonts/other.woff2"])).toEqual(["fonts/icons.woff2"]);
  });

  it("title, secrets, expiry, and the link a client sees", () => {
    expect(titleOf("/Users/adam/code/grenade-mac/")).toBe("grenade-mac");
    const { token, key } = newSecrets((n) => Buffer.alloc(n, 7));
    expect(token).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const record: PublishRecord = { token, key, kind: "canvas", cwd: "/a", folder: "/a/.grenade/canvas", title: "a", scope: "newest", expiry: "never", created: "2026-10-05T00:00:00.000Z", updated: "2026-10-05T00:00:00.000Z", boards: 2, state: "live" };
    const week = withExpiry(record, "7d", new Date("2026-10-05T00:00:00.000Z"));
    expect(week.expires).toBe("2026-10-12T00:00:00.000Z");
    expect(withExpiry(week, "never", new Date()).expires).toBeUndefined();
    const link = linkOf(record, "https://share.test");
    expect(link.url).toBe(`https://share.test/c/${token}`);
    expect(JSON.stringify(link)).not.toContain(key);
    expect(tokenForLog(token)).toHaveLength(5);
  });
});

describe("grenade publish", () => {
  it("lists links, and finds a token in an address", () => {
    expect(tokenOf("https://share.holdgrenade.com/c/k7Fq2xN9pWm4Lq0Z/R8A")).toBe("k7Fq2xN9pWm4Lq0Z");
    expect(tokenOf("k7Fq2xN9pWm4Lq0Z")).toBe("k7Fq2xN9pWm4Lq0Z");
    expect(tokenOf("https://share.holdgrenade.com/t/Tb4xK2pQ9vLs4BnE")).toBe("Tb4xK2pQ9vLs4BnE");
    expect(tokenOf("https://share.holdgrenade.com/m/Tb4xK2pQ9vLs4BnE")).toBe("Tb4xK2pQ9vLs4BnE");
    expect(publishedLines([], new Date())[0]).toMatch(/Nothing is published/);
    const lines = publishedLines([{ token: "k7Fq2xN9pWm4Lq0Z", kind: "canvas", cwd: "/a", folder: "/a/.grenade/canvas", title: "a", url: "https://s/c/k7Fq2xN9pWm4Lq0Z", scope: "all", expiry: "7d", expires: "2026-10-12T00:00:00.000Z", boards: 3, created: "2026-10-05T00:00:00.000Z", updated: "2026-10-05T00:00:00.000Z", state: "live" }], new Date("2026-10-05T00:00:00.000Z"));
    expect(lines[1]).toBe("  live · 3 boards · all revisions, expires in 7 days");
  });
});

/** A share host in memory that speaks PROTOCOL.md "Share host" closely enough to drive the publisher. */
class FakeHost {
  links = new Map<string, { keyHash: string; manifest?: ShareManifest; files: Map<string, string> }>();
  requests: string[] = [];
  down = false;
  fetch: Fetch = async (url, init) => {
    const path = decodeURIComponent(new URL(url).pathname);
    this.requests.push(`${init.method} ${path}`);
    if (this.down) throw new Error("offline");
    const key = init.headers["Authorization"]!.replace("Bearer ", "");
    const keyHash = createHash("sha256").update(key).digest("hex");
    const reply = (status: number, body: unknown = {}) => ({ status, ok: status < 300, json: async () => body, text: async () => JSON.stringify(body) });
    const m = /^\/v1\/c\/([^/]+)(?:\/f\/(.+))?$/.exec(path)!;
    const token = m[1]!;
    const link = this.links.get(token);
    if (link && link.keyHash !== keyHash) return reply(401, { error: "unauthorized", message: "This link belongs to another computer." });
    if (init.method === "DELETE") {
      if (!link) return reply(404, { error: "not_found", message: "no" });
      this.links.delete(token);
      return reply(204);
    }
    if (!m[2]) {
      const manifest = JSON.parse(init.body as string) as ShareManifest;
      const entry = link ?? { keyHash, files: new Map() };
      entry.manifest = manifest;
      this.links.set(token, entry);
      const sha = (f: string) => (entry.files.has(f) ? createHash("sha256").update(entry.files.get(f)!).digest("hex") : "");
      return reply(200, { missing: [...manifest.boards, ...manifest.assets].filter((f) => sha(f.file) !== f.sha256).map((f) => f.file) });
    }
    link!.files.set(m[2], Buffer.from(init.body as Uint8Array).toString("utf8"));
    return reply(204);
  };
}

describe("the publisher", () => {
  let dir: string;
  let cwd: string;
  let folder: string;
  /** A group's canvas, `canvas-2` (a canvas moved to that group). */
  let moved: string;
  let host: FakeHost;
  let timers: { fn: () => void; ms: number }[];
  let watchers: (() => void)[];
  const log = createLogger({ level: "error" });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "grenade-publish-"));
    cwd = join(dir, "project");
    folder = join(cwd, ".grenade", "canvas");
    moved = join(folder, "g-9f3c", "canvas-2");
    await mkdir(moved, { recursive: true });
    await writeFile(join(moved, "R1A · Welcome.html"), "<title>Onboarding flow</title><h1>Welcome</h1>");
    await writeFile(join(folder, "R1A · Hello.html"), '<meta name="board" content="800x600"><img src="logo.svg">');
    await writeFile(join(folder, "R2A · Cards.html"), "<h1>Cards</h1>");
    await writeFile(join(folder, "R2B · Table.html"), "<h1>Table</h1>");
    await writeFile(join(folder, "logo.svg"), "<svg/>");
    await writeFile(join(folder, "notes.txt"), "private");
    host = new FakeHost();
    timers = [];
    watchers = [];
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const make = (allowed = true) =>
    new Publisher({
      path: join(dir, "published.json"),
      client: new ShareClient("https://share.test", host.fetch),
      folderOf: ({ cwd: c, canvas }) => {
        if (!allowed || c !== cwd) throw new Error(`No session works in ${c}.`);
        return canvas === "canvas-2" ? moved : folder;
      },
      nameOf: async (_f, canvas) => (canvas === "canvas-2" ? "Onboarding flow" : canvas),
      listCanvas: (f) => listCanvas(f),
      watchCanvas: (_f, _current, onChange) => {
        watchers.push(onChange);
        return () => {};
      },
      readBoard: (f, file) => readBoard(f, file),
      assetFiles,
      readAsset,
      log,
      now: () => new Date("2026-10-05T12:00:00.000Z"),
      setTimer: (fn, ms) => {
        const t = { fn, ms };
        timers.push(t);
        return t;
      },
      clearTimer: (t) => {
        timers = timers.filter((x) => x !== t);
      },
    });

  /** Runs every timer due, as many rounds as they make, each sync to its end. */
  async function settle(p: Publisher, maxMs = PUBLISH_SETTLE_MS) {
    for (let round = 0; round < 10; round++) {
      const due = timers.filter((t) => t.ms <= maxMs);
      if (due.length === 0) return;
      timers = timers.filter((t) => !due.includes(t));
      for (const t of due) t.fn();
      await p.idle();
    }
  }

  it("publishes the newest revision with the files its boards name, and keeps the key to itself", async () => {
    const p = make();
    const links = await p.publishCanvas({ cwd: cwd }, "newest");
    expect(links[0]!.state).toBe("uploading");
    await settle(p);
    const link = p.list()[0]!;
    expect(link).toMatchObject({ state: "live", boards: 2, scope: "newest", title: "project" });
    const hosted = host.links.get(link.token)!;
    expect(hosted.manifest!.boards.map((b) => b.file)).toEqual(["R2A · Cards.html", "R2B · Table.html"]);
    expect(hosted.manifest!.assets).toEqual([]);
    expect([...hosted.files.keys()].sort()).toEqual(["R2A · Cards.html", "R2B · Table.html"]);
    const stored = JSON.parse(await readFile(join(dir, "published.json"), "utf8"));
    expect(stored[0].key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(((await stat(join(dir, "published.json"))).mode & 0o777).toString(8)).toBe("600");
  });

  it("all revisions carry a picture a board names, never a file none names", async () => {
    const p = make();
    await p.publishCanvas({ cwd: cwd }, "all");
    await settle(p);
    const hosted = host.links.get(p.list()[0]!.token)!;
    expect(hosted.manifest!.boards).toHaveLength(3);
    expect(hosted.manifest!.assets.map((a) => a.file)).toEqual(["logo.svg"]);
    expect(hosted.files.has("notes.txt")).toBe(false);
  });

  it("a saved board goes up alone, once the folder has held still", async () => {
    const p = make();
    await p.publishCanvas({ cwd: cwd }, "newest");
    await settle(p);
    host.requests = [];
    await writeFile(join(folder, "R2A · Cards.html"), "<h1>Cards, again</h1>");
    await utimes(join(folder, "R2A · Cards.html"), new Date(), new Date(Date.now() + 5000));
    watchers.forEach((w) => w());
    expect(timers.map((t) => t.ms)).toContain(PUBLISH_SETTLE_MS);
    await settle(p);
    expect(host.requests).toEqual([`PUT /v1/c/${p.list()[0]!.token}`, `PUT /v1/c/${p.list()[0]!.token}/f/R2A · Cards.html`]);
  });

  it("a new revision moves a newest link on to it", async () => {
    const p = make();
    await p.publishCanvas({ cwd: cwd }, "newest");
    await settle(p);
    await writeFile(join(folder, "R3A · Next.html"), "<h1>Next</h1>");
    watchers.forEach((w) => w());
    await settle(p);
    expect(host.links.get(p.list()[0]!.token)!.manifest!.boards.map((b) => b.file)).toEqual(["R3A · Next.html"]);
    expect(p.list()[0]!.boards).toBe(1);
  });

  it("an unchanged canvas sends nothing", async () => {
    const p = make();
    await p.publishCanvas({ cwd: cwd }, "newest");
    await settle(p);
    host.requests = [];
    watchers.forEach((w) => w());
    await settle(p);
    expect(host.requests).toEqual([]);
  });

  it("publishing again changes the scope of the same link; a new link changes its address", async () => {
    const p = make();
    await p.publishCanvas({ cwd: cwd }, "newest");
    await settle(p);
    const first = p.list()[0]!.token;
    await p.publishCanvas({ cwd: cwd }, "all", "7d");
    await settle(p);
    expect(p.list()).toHaveLength(1);
    expect(p.list()[0]).toMatchObject({ token: first, scope: "all", expiry: "7d", expires: "2026-10-12T12:00:00.000Z", boards: 3 });
    await p.publishCanvas({ cwd: cwd }, "all", undefined, true);
    await settle(p);
    expect(p.list()[0]!.token).not.toBe(first);
    expect(p.list()[0]!.expiry).toBe("7d");
    expect(host.links.has(first)).toBe(false);
  });

  it("publishes a group's canvas under its name, and moves a link to a canvas that moved, keeping its address", async () => {
    const p = make();
    await p.publishCanvas({ cwd }, "newest");
    await settle(p);
    const token = p.list()[0]!.token;
    await p.publishCanvas({ cwd, group: "g-9f3c", canvas: "canvas-2" }, "all", undefined, false, token);
    await settle(p);
    expect(p.list()).toHaveLength(1);
    expect(p.list()[0]).toMatchObject({ token, folder: moved, group: "g-9f3c", canvas: "canvas-2", title: "Onboarding flow", scope: "all", boards: 1 });
    expect(host.links.get(token)!.manifest!.boards.map((b) => b.file)).toEqual(["R1A · Welcome.html"]);
    expect(loadPublished(join(dir, "published.json"))[0]).toMatchObject({ group: "g-9f3c", canvas: "canvas-2" });
    await expect(p.publishCanvas({ cwd }, "all", undefined, false, "nope0000nope0000")).rejects.toThrow(/not one of this computer's/);
    await expect(p.publishCanvas({ cwd }, "all", undefined, true, token)).rejects.toThrow(PublishError);
  });

  it("refuses a folder no session works in", async () => {
    await expect(make(false).publishCanvas({ cwd: "/etc" }, "all")).rejects.toThrow(PublishError);
  });

  it("unpublishing takes the page down and forgets the link; a host that cannot be reached keeps it", async () => {
    const p = make();
    await p.publishCanvas({ cwd: cwd }, "newest");
    await settle(p);
    const token = p.list()[0]!.token;
    host.down = true;
    await expect(p.remove(token)).rejects.toThrow(/still works/);
    expect(p.list()).toHaveLength(1);
    host.down = false;
    expect(await p.remove(token)).toEqual([]);
    expect(host.links.size).toBe(0);
    expect(loadPublished(join(dir, "published.json"))).toEqual([]);
  });

  it("a host that does not answer fails the link and tries again a minute later", async () => {
    const p = make();
    host.down = true;
    await p.publishCanvas({ cwd: cwd }, "newest");
    await settle(p);
    expect(p.list()[0]).toMatchObject({ state: "failed", error: "The share host did not answer. Trying again in a minute." });
    expect(timers.map((t) => t.ms)).toContain(PUBLISH_RETRY_MS);
    host.down = false;
    await settle(p, PUBLISH_RETRY_MS);
    expect(p.list()[0]!.state).toBe("live");
    expect(p.list()[0]!.error).toBeUndefined();
  });

  it("tells listeners of every change", async () => {
    const p = make();
    const seen: string[] = [];
    p.on("changed", (links: { state: string }[]) => seen.push(links[0]?.state ?? "none"));
    await p.publishCanvas({ cwd: cwd }, "newest");
    await settle(p);
    expect(seen).toEqual(["uploading", "live"]);
  });

  it("picks its links up again after a restart", async () => {
    const p = make();
    await p.publishCanvas({ cwd: cwd }, "newest");
    await settle(p);
    p.stop();
    const again = make();
    expect(again.list()).toHaveLength(1);
    await again.start();
    expect(watchers.length).toBe(2);
  });

  it("never reads a picture through a symbolic link", async () => {
    await writeFile(join(dir, "outside.png"), "secret");
    await symlink(join(dir, "outside.png"), join(folder, "linked.png"));
    expect((await assetFiles(folder)).map((f) => f.name)).not.toContain("linked.png");
    expect(await readAsset(folder, "linked.png")).toBeNull();
  });

  it("carries a font a board names in a subfolder, but never one through a linked folder or a hidden one", async () => {
    await mkdir(join(folder, "fonts"));
    await writeFile(join(folder, "fonts", "icons.woff2"), "font");
    await mkdir(join(folder, ".cache"));
    await writeFile(join(folder, ".cache", "x.png"), "hidden");
    await mkdir(join(dir, "outside"));
    await writeFile(join(dir, "outside", "x.png"), "secret");
    await symlink(join(dir, "outside"), join(folder, "linked"));
    await writeFile(join(folder, "R2A · Cards.html"), "<style>@font-face{src:url(fonts/icons.woff2)}</style><img src=linked/x.png><img src=.cache/x.png>");
    const names = (await assetFiles(folder)).map((f) => f.name);
    expect(names).toContain("fonts/icons.woff2");
    expect(names).not.toContain("linked/x.png");
    expect(names).not.toContain(".cache/x.png");
    expect(await readAsset(folder, "linked/x.png")).toBeNull();
    const p = make();
    await p.publishCanvas({ cwd: cwd }, "newest");
    await settle(p);
    const link = [...host.links.values()][0]!;
    expect(link.manifest!.assets.map((a) => a.file)).toEqual(["fonts/icons.woff2"]);
    expect(link.files.get("fonts/icons.woff2")).toBe("font");
    expect(host.requests.some((r) => r.endsWith("/f/fonts/icons.woff2"))).toBe(true);
  });
});

describe("the share client", () => {
  it("reads the host's sentence from a refusal", async () => {
    const fetcher: Fetch = async () => ({ status: 401, ok: false, json: async () => ({ error: "unauthorized", message: "This link belongs to another computer." }), text: async () => "" });
    const client = new ShareClient("https://share.test/", fetcher);
    await expect(client.putManifest("k7Fq2xN9pWm4Lq0Z", "a".repeat(43), { title: "a", scope: "all", boards: [], assets: [] })).rejects.toThrow(new ShareHostError("This link belongs to another computer.", 401));
  });

  it("a link the host no longer has is down already", async () => {
    const fetcher: Fetch = async () => ({ status: 404, ok: false, json: async () => ({}), text: async () => "" });
    await expect(new ShareClient("https://share.test", fetcher).remove("k7Fq2xN9pWm4Lq0Z", "a".repeat(43))).resolves.toBeUndefined();
  });
});

describe("publishing a plan", () => {
  it("goes up as plan.md at /p/, named by its heading, and follows each save", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grenade-publish-plan-"));
    const planPath = join(dir, "velvety-knitting-shell.md");
    await writeFile(planPath, "# Plan: Ship the plan tab\n\n- One\n");
    const host = new FakeHost();
    let timers: { fn: () => void; ms: number }[] = [];
    let saved: (() => void) | undefined;
    const p = new Publisher({
      path: join(dir, "published.json"),
      client: new ShareClient("https://share.test", host.fetch),
      folderOf: () => { throw new Error("no canvas"); },
      nameOf: async () => "",
      listCanvas: (f) => listCanvas(f),
      watchCanvas: () => () => {},
      readBoard: (f, file) => readBoard(f, file),
      assetFiles,
      readAsset,
      planOf: (id) => (id === "gr-a" ? { path: planPath, cwd: "/w" } : undefined),
      readPlan: async (path) => readFile(path).catch(() => null),
      watchPlan: (_path, onChange) => {
        saved = onChange;
        return () => {};
      },
      ownerName: () => "Mike Dick",
      commentsOf: () => ({ open: 2, unread: 1 }),
      log: createLogger({ level: "error" }),
      now: () => new Date("2026-10-08T12:00:00.000Z"),
      setTimer: (fn, ms) => {
        const t = { fn, ms };
        timers.push(t);
        return t;
      },
      clearTimer: (t) => {
        timers = timers.filter((x) => x !== t);
      },
    });
    const settle = async () => {
      for (let round = 0; round < 10; round++) {
        const due = timers.filter((t) => t.ms <= PUBLISH_SETTLE_MS);
        if (due.length === 0) return;
        timers = timers.filter((t) => !due.includes(t));
        for (const t of due) t.fn();
        await p.idle();
      }
    };
    await expect(p.publishPlan("gr-b")).rejects.toThrow("no plan to publish");
    await p.publishPlan("gr-a", "7d");
    await settle();
    const link = p.list()[0]!;
    expect(link).toMatchObject({ kind: "plan", sessionId: "gr-a", file: "velvety-knitting-shell.md", title: "Ship the plan tab", state: "live", boards: 0, expiry: "7d" });
    expect(link.url).toBe(`https://share.test/p/${link.token}`);
    const hosted = host.links.get(link.token)!;
    expect(hosted.manifest).toMatchObject({ kind: "plan", owner: "Mike Dick", boards: [], assets: [{ file: "plan.md" }] });
    expect(link.comments).toEqual({ open: 2, unread: 1 });
    expect(hosted.files.get("plan.md")).toBe("# Plan: Ship the plan tab\n\n- One\n");
    await writeFile(planPath, "# Ship the plan tab, with Publish\n\n- One\n- Two\n");
    saved!();
    await settle();
    expect(host.links.get(link.token)!.files.get("plan.md")).toContain("- Two");
    expect(p.list()[0]!.title).toBe("Ship the plan tab, with Publish");
    // Published again, it keeps its link.
    await p.publishPlan("gr-a");
    expect(p.list()).toHaveLength(1);
    await rm(dir, { recursive: true, force: true });
  });
});

describe("publishing a 3D model", () => {
  it("goes up as model.glb with its names file at /m/, follows a save, and refuses one too large", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grenade-publish-model-"));
    const folder = join(dir, ".grenade", "model", "g-1", "model-1");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "building.glb"), "glTF-one");
    await writeFile(join(folder, "building.json"), '{"version":1,"groups":{}}');
    await writeFile(join(folder, "notes.txt"), "not published");
    const host = new FakeHost();
    let timers: { fn: () => void; ms: number }[] = [];
    let saved: (() => void) | undefined;
    const p = new Publisher({
      path: join(dir, "published.json"),
      client: new ShareClient("https://share.test", host.fetch),
      folderOf: () => { throw new Error("no canvas"); },
      nameOf: async () => "",
      listCanvas: (f) => listCanvas(f),
      watchCanvas: () => () => {},
      readBoard: (f, file) => readBoard(f, file),
      assetFiles,
      readAsset,
      modelFolderOf: (cwd, group, model) => {
        if (group !== "g-1") throw new Error("No session is in that group.");
        return { cwd, folder: join(cwd, ".grenade", "model", group, `model-${model}`) };
      },
      modelFiles: modelFilesOf,
      readModelFile,
      watchModel: (_folder, onChange) => {
        saved = onChange;
        return () => {};
      },
      log: createLogger({ level: "error" }),
      now: () => new Date("2026-12-11T12:00:00.000Z"),
      setTimer: (fn, ms) => {
        const t = { fn, ms };
        timers.push(t);
        return t;
      },
      clearTimer: (t) => {
        timers = timers.filter((x) => x !== t);
      },
    });
    const settle = async () => {
      for (let round = 0; round < 10; round++) {
        const due = timers.filter((t) => t.ms <= PUBLISH_SETTLE_MS);
        if (due.length === 0) return;
        timers = timers.filter((t) => !due.includes(t));
        for (const t of due) t.fn();
        await p.idle();
      }
    };
    await expect(p.publishModel(dir, "g-2", 1)).rejects.toThrow("No session is in that group.");
    await expect(p.publishModel(dir, "g-1", 2)).rejects.toThrow("no .glb file");
    await p.publishModel(dir, "g-1", 1, "30d");
    await settle();
    const link = p.list()[0]!;
    expect(link).toMatchObject({ kind: "model", group: "g-1", model: 1, title: "building", state: "live", boards: 0, expiry: "30d", folder });
    expect(link.url).toBe(`https://share.test/m/${link.token}`);
    const hosted = host.links.get(link.token)!;
    expect(hosted.manifest).toMatchObject({ kind: "model", boards: [], assets: [{ file: "model.glb", bytes: 8 }, { file: "model.json" }] });
    expect([...hosted.files.keys()].sort()).toEqual(["model.glb", "model.json"]);
    expect(hosted.files.get("model.glb")).toBe("glTF-one");
    // A save goes up; the names file gone, the model stays without it.
    await writeFile(join(folder, "building.glb"), "glTF-two!");
    await rm(join(folder, "building.json"));
    saved!();
    await settle();
    expect(host.links.get(link.token)!.files.get("model.glb")).toBe("glTF-two!");
    expect(host.links.get(link.token)!.manifest.assets.map((a: { file: string }) => a.file)).toEqual(["model.glb"]);
    // Published again, it keeps its link; it is kept across a restart.
    await p.publishModel(dir, "g-1", 1);
    expect(p.list()).toHaveLength(1);
    expect(loadPublished(join(dir, "published.json"))[0]).toMatchObject({ kind: "model", group: "g-1", model: 1 });
    // The .glb saved last is the model.
    expect((await modelFilesOf(folder))!.glb.name).toBe("building.glb");
    await rm(dir, { recursive: true, force: true });
  });
});

describe("publishing a table", () => {
  it("leaves out the columns not named, and with every column is the file as it is", () => {
    const file = Buffer.from("room;price;note\nA;1;\"x;y\"\nB;2\n");
    expect(publishedTableBytes(file, undefined)).toBe(file);
    expect(publishedTableBytes(file, ["note", "room", "gone"]).toString("utf8")).toBe("room,note\nA,x;y\nB,\n");
    expect(publishedTableBytes(file, []).toString("utf8")).toBe("\n\n\n");
    expect(columnsAfter(["a"], undefined, false)).toEqual(["a"]);
    expect(columnsAfter(["a"], ["b"], false)).toEqual(["b"]);
    expect(columnsAfter(["a"], ["b"], true)).toBeUndefined();
    expect(columnsAfter(undefined, undefined, false)).toBeUndefined();
    expect(tableTitleOf("rooms.CSV")).toBe("rooms");
  });

  it("goes up as table.csv alone at /t/, with only the columns the link shows, follows a save, and keeps its columns", async () => {
    const dir = await mkdtemp(join(tmpdir(), "grenade-publish-table-"));
    const folder = join(dir, ".grenade", "table", "g-1", "table-1");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "rooms.csv"), "room,price,secret\nA,1,x\n");
    await writeFile(join(folder, "notes.txt"), "not published");
    const host = new FakeHost();
    let timers: { fn: () => void; ms: number }[] = [];
    let saved: (() => void) | undefined;
    const p = new Publisher({
      path: join(dir, "published.json"),
      client: new ShareClient("https://share.test", host.fetch),
      folderOf: () => { throw new Error("no canvas"); },
      nameOf: async () => "",
      listCanvas: (f) => listCanvas(f),
      watchCanvas: () => () => {},
      readBoard: (f, file) => readBoard(f, file),
      assetFiles,
      readAsset,
      tableFolderOf: (cwd, group, table) => {
        if (group !== "g-1") throw new Error("No session is in that group.");
        return { cwd, folder: join(cwd, ".grenade", "table", group, `table-${table}`) };
      },
      tableFile: tableFileOf,
      readTable: async (path, max) => (await readFilePart(path, 0, max))?.data ?? null,
      watchTable: (_folder, onChange) => {
        saved = onChange;
        return () => {};
      },
      log: createLogger({ level: "error" }),
      now: () => new Date("2026-12-24T12:00:00.000Z"),
      setTimer: (fn, ms) => {
        const t = { fn, ms };
        timers.push(t);
        return t;
      },
      clearTimer: (t) => {
        timers = timers.filter((x) => x !== t);
      },
    });
    const settle = async () => {
      for (let round = 0; round < 10; round++) {
        const due = timers.filter((t) => t.ms <= PUBLISH_SETTLE_MS);
        if (due.length === 0) return;
        timers = timers.filter((t) => !due.includes(t));
        for (const t of due) t.fn();
        await p.idle();
      }
    };
    await expect(p.publishTable(dir, "g-2", 1)).rejects.toThrow("No session is in that group.");
    await expect(p.publishTable(dir, "g-1", 2)).rejects.toThrow("no .csv or .tsv file");
    await p.publishTable(dir, "g-1", 1, { columns: ["room", "price"] }, "30d");
    await settle();
    const link = p.list()[0]!;
    expect(link).toMatchObject({ kind: "table", group: "g-1", table: 1, columns: ["room", "price"], title: "rooms", state: "live", boards: 0, scope: "newest", expiry: "30d", folder });
    expect(link.url).toBe(`https://share.test/t/${link.token}`);
    expect(DaemonFrame.safeParse({ type: "published", links: p.list() }).success).toBe(true);
    const hosted = () => host.links.get(link.token)!;
    expect(hosted().manifest).toMatchObject({ kind: "table", boards: [], assets: [{ file: "table.csv", bytes: 15 }] });
    expect([...hosted().files.keys()]).toEqual(["table.csv"]);
    expect(hosted().files.get("table.csv")).toBe("room,price\nA,1\n");
    // A save goes up; a column added since stays out until it is named.
    await writeFile(join(folder, "rooms.csv"), "room,price,secret,phone\nA,2,x,555\n");
    saved!();
    await settle();
    expect(hosted().files.get("table.csv")).toBe("room,price\nA,2\n");
    // Published again with nothing said, it keeps its link, its columns and its expiry; all columns sends the file as it is.
    await p.publishTable(dir, "g-1", 1);
    await settle();
    expect(p.list()).toHaveLength(1);
    expect(p.list()[0]).toMatchObject({ token: link.token, columns: ["room", "price"], expiry: "30d" });
    await p.publishTable(dir, "g-1", 1, { allColumns: true });
    await settle();
    expect(p.list()[0]).not.toHaveProperty("columns");
    expect(hosted().files.get("table.csv")).toBe("room,price,secret,phone\nA,2,x,555\n");
    await p.publishTable(dir, "g-1", 1, { columns: ["room"] });
    await settle();
    expect(hosted().files.get("table.csv")).toBe("room\nA\n");
    // It is kept across a restart, and a new address keeps the columns.
    expect(loadPublished(join(dir, "published.json"))[0]).toMatchObject({ kind: "table", group: "g-1", table: 1, columns: ["room"] });
    await p.publishTable(dir, "g-1", 1, {}, undefined, true);
    await settle();
    expect(p.list()).toHaveLength(1);
    expect(p.list()[0]!.token).not.toBe(link.token);
    expect(p.list()[0]).toMatchObject({ columns: ["room"], state: "live" });
    expect(host.links.has(link.token)).toBe(false);
    // A file that is gone fails the link, saying so.
    await rm(join(folder, "rooms.csv"));
    saved!();
    await settle();
    expect(p.list()[0]).toMatchObject({ state: "failed" });
    expect(p.list()[0]!.error).toContain("not there any more");
    p.stop();
    await rm(dir, { recursive: true, force: true });
  });
});
