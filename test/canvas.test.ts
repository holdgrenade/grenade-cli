/** The design canvas (PROTOCOL.md "Canvas"): which folders are served, what a folder lists, one board, and the watch. */
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computerWord } from "../src/platform/computer.js";
import { CANVAS_BOARD_MAX_BYTES, CANVAS_BOARD_PART_BYTES, CANVAS_BOARD_WHOLE_MAX_BYTES, CANVAS_BOARDS_MAX, CANVAS_FILE_MAX_BYTES, type Session } from "@grenade/protocol";
import { allowedCanvasCwd, canvasCwds, canvasFolderOf, firstCanvasCwdOf, groupCanvasFolderOf, groupCwdOf, groupFolderOf, isListedGroup, normalizeCwd, projectOf, sharedFolder } from "../src/canvas/canvasAccess.js";
import { boardPartsOf, boardsFrom, boardTooLarge, boardTooLargeWhole, isBoardFile, listingKey } from "../src/canvas/boardListing.js";
import { CanvasError, listCanvas, listCanvases, readBoard, readBoardPart, readCanvasFile } from "../src/canvas/canvasFolder.js";
import { CanvasWatcher, type Every } from "../src/canvas/canvasWatcher.js";
import { CanvasService } from "../src/canvas/canvasService.js";

const session = (id: string, cwd: string, group?: string): Session => ({
  id,
  name: id,
  agent: "claude",
  cwd,
  status: "idle",
  statusSince: "2026-10-04T10:00:00.000Z",
  lastLine: "",
  createdAt: "2026-10-04T10:00:00.000Z",
  ...(group ? { group } : {}),
});

describe("which canvases are served", () => {
  const home = "/Users/adam";
  const sessions = [
    session("gr-a", "/Users/adam/work/app/ios", "g-1"),
    session("gr-b", "/Users/adam/work/app/web", "g-1"),
    session("gr-c", "/Users/adam/notes"),
    session("gr-d", "/opt/tool", "g-2"),
    session("gr-e", "/var/other", "g-2"),
  ];

  it("normalizes a cwd: ~, dots and a trailing slash; nothing relative", () => {
    expect(normalizeCwd("~/work/app/", home)).toBe("/Users/adam/work/app");
    expect(normalizeCwd("/Users/adam/work/app/ios/../web/.", home)).toBe("/Users/adam/work/app/web");
    expect(normalizeCwd("work/app", home)).toBeNull();
  });

  it("finds the folder paths share by whole names", () => {
    expect(sharedFolder(["/a/bc/d", "/a/bc/e"])).toBe("/a/bc");
    expect(sharedFolder(["/a/bc", "/a/b"])).toBe("/a");
    expect(sharedFolder(["/a", "/b"])).toBeNull();
    expect(sharedFolder(["/a/b"])).toBe("/a/b");
  });

  it("serves each session's folder and the folder a group shares, never one above or beside them", () => {
    expect([...canvasCwds(sessions, home)].sort()).toEqual([
      "/Users/adam/notes",
      "/Users/adam/work/app",
      "/Users/adam/work/app/ios",
      "/Users/adam/work/app/web",
      "/opt/tool",
      "/var/other",
    ]);
    expect(allowedCanvasCwd("~/work/app", sessions, home)).toBe("/Users/adam/work/app");
    expect(allowedCanvasCwd("/Users/adam/notes/", sessions, home)).toBe("/Users/adam/notes");
    // A cwd that no session uses, the home folder, and the root that g-2 "shares".
    expect(allowedCanvasCwd("/Users/adam/secrets", sessions, home)).toBeNull();
    expect(allowedCanvasCwd("~", sessions, home)).toBeNull();
    expect(allowedCanvasCwd("/", sessions, home)).toBeNull();
    expect(allowedCanvasCwd("/Users/adam/work", sessions, home)).toBeNull();
    // Climbing out of an allowed folder lands on one that is not.
    expect(allowedCanvasCwd("/Users/adam/notes/../../..", sessions, home)).toBeNull();
    expect(allowedCanvasCwd("/Users/adam/notes/../work/app/ios", sessions, home)).toBe("/Users/adam/work/app/ios");
  });

  it("a session started inside a project's .grenade works on that project's canvas", () => {
    expect(projectOf("/Users/adam/web/.grenade/canvas")).toBe("/Users/adam/web");
    expect(projectOf("/Users/adam/web/.grenade")).toBe("/Users/adam/web");
    expect(projectOf("/Users/adam/web")).toBe("/Users/adam/web");
    expect(projectOf("/.grenade/canvas")).toBe("/.grenade/canvas");
    const inside = [session("gr-w", "/Users/adam/web/.grenade/canvas")];
    expect(allowedCanvasCwd("/Users/adam/web", inside, home)).toBe("/Users/adam/web");
    expect(allowedCanvasCwd("/Users/adam/web/.grenade/canvas", inside, home)).toBe("/Users/adam/web/.grenade/canvas");
    expect(allowedCanvasCwd("/Users/adam", inside, home)).toBeNull();
    // With a member in the project itself, the group still shares the project.
    const mixed = [session("gr-a", "/Users/adam/web/app", "g"), session("gr-b", "/Users/adam/web/.grenade/canvas", "g")];
    expect(allowedCanvasCwd("/Users/adam/web", mixed, home)).toBe("/Users/adam/web");
  });

  it("a group's fixed canvas folder wins over the folder its members share, and is served", () => {
    const fixed = (s: Session): Session => ({ ...s, canvasCwd: "/Users/adam/work/app/ios" });
    const group = [fixed(session("gr-a", "/Users/adam/work/app/ios", "g-1")), fixed(session("gr-b", "/Users/adam/elsewhere", "g-1"))];
    expect(groupCwdOf(group[1]!, group, home)).toBe("/Users/adam/work/app/ios");
    // Without it, the shared folder as before.
    expect(groupCwdOf(session("gr-b", "/Users/adam/work/app/web", "g-1"), sessions, home)).toBe("/Users/adam/work/app");
    // A fixed folder no member works in any more is still the group's, and served.
    const moved = [fixed(session("gr-a", "/Users/adam/notes", "g-1"))];
    expect(allowedCanvasCwd("/Users/adam/work/app/ios", moved, home)).toBe("/Users/adam/work/app/ios");
  });

  it("fixes a group from before in its oldest member's project that already holds its canvases", () => {
    const old = (id: string, cwd: string, at: string): Session => ({ ...session(id, cwd, "g-1"), createdAt: at });
    const group = [old("gr-new", "/Users/adam/work", "2026-10-29T10:00:00.000Z"), old("gr-mac", "/Users/adam/work/mac", "2026-10-20T10:00:00.000Z")];
    const has = (folders: string[]) => (project: string) => folders.includes(project);
    expect(firstCanvasCwdOf("g-1", group, home, has(["/Users/adam/work/mac", "/Users/adam/work"]))).toBe("/Users/adam/work/mac");
    expect(firstCanvasCwdOf("g-1", group, home, has(["/Users/adam/work"]))).toBe("/Users/adam/work");
    // None holds them: the folder they share.
    expect(firstCanvasCwdOf("g-1", group, home, has([]))).toBe("/Users/adam/work");
    expect(firstCanvasCwdOf("g-9", group, home, has([]))).toBeNull();
  });

  it("puts the canvas in .grenade/canvas", () => {
    expect(canvasFolderOf("/Users/adam/work/app")).toBe("/Users/adam/work/app/.grenade/canvas");
  });
});

describe("a board listing", () => {
  const file = (name: string, mtimeMs = 0, bytes = 10, head = "") => ({ file: name, mtimeMs, bytes, head });

  it("takes .html and .htm files that are not hidden, in Finder's order", () => {
    expect(isBoardFile("R3A · Cards.html")).toBe(true);
    expect(isBoardFile(".R3A.html")).toBe(false);
    expect(isBoardFile("notes.md")).toBe(false);
    const { boards } = boardsFrom([file("R10A · Late.html"), file("R2A · Early.htm"), file("picture.png"), file("Moodboard.HTML")]);
    expect(boards.map((b) => b.file)).toEqual(["Moodboard.HTML", "R2A · Early.htm", "R10A · Late.html"]);
  });

  it("reads each board's name, revision, letter and size", () => {
    const { boards } = boardsFrom([file("R3A · Cards.html", Date.parse("2026-10-04T10:02:11.000Z"), 24871, `<meta name="board" content="390x844">`)]);
    expect(boards).toEqual([{ file: "R3A · Cards.html", name: "Cards", revision: 3, letter: "A", width: 390, height: 844, modified: "2026-10-04T10:02:11.000Z", bytes: 24871 }]);
  });

  it("stops at the cap and says so", () => {
    const many = Array.from({ length: CANVAS_BOARDS_MAX + 3 }, (_, i) => file(`R${i + 1}A.html`));
    const { boards, truncated } = boardsFrom(many);
    expect(boards).toHaveLength(CANVAS_BOARDS_MAX);
    expect(truncated).toBe(true);
  });

  it("keys a listing by file, save time and size", () => {
    const a = boardsFrom([file("A.html", 1, 10)]);
    expect(listingKey(a)).toBe(listingKey(boardsFrom([file("A.html", 1, 10, "other head")])));
    expect(listingKey(a)).not.toBe(listingKey(boardsFrom([file("A.html", 2, 10)])));
    expect(listingKey(a)).not.toBe(listingKey(boardsFrom([file("A.html", 1, 11)])));
    expect(listingKey({ boards: [], missing: true })).not.toBe(listingKey({ boards: [] }));
    expect(listingKey({ ...a, ownName: "Checkout" })).not.toBe(listingKey(a));
  });

  it("says why a board is too large: over 10 MiB in parts, over 2 MiB whole", () => {
    expect(boardTooLarge("R3A · Cards.html", CANVAS_BOARD_MAX_BYTES)).toBeNull();
    expect(boardTooLarge("R3A · Cards.html", 12.4 * 1024 * 1024)).toBe(`"R3A · Cards" is too large to show here (12.4 MB; at most 10 MB). Open it on the Mac.`);
    expect(boardTooLargeWhole("R3A · Cards.html", CANVAS_BOARD_WHOLE_MAX_BYTES, 100)).toBeNull();
    expect(boardTooLargeWhole("R3A · Cards.html", 3.4 * 1024 * 1024, 0)).toBe(`"R3A · Cards" is too large to show here (3.4 MB; at most 2 MB). Update Grenade here to see a board of up to 10 MB, or open it on the Mac.`);
    expect(boardTooLargeWhole("R3A · Cards.html", 1000, 3_100_000, "computer")).toBe(`"R3A · Cards" is too large to show here (3.0 MB; at most 2 MB). Update Grenade here to see a board of up to 10 MB, or open it on the computer.`);
  });

  it("counts a board's parts", () => {
    expect(boardPartsOf(0)).toBe(1);
    expect(boardPartsOf(CANVAS_BOARD_PART_BYTES)).toBe(1);
    expect(boardPartsOf(CANVAS_BOARD_PART_BYTES + 1)).toBe(2);
    expect(boardPartsOf(CANVAS_BOARD_MAX_BYTES)).toBe(5);
  });
});

describe("a canvas folder on disk", () => {
  let root: string;
  let folder: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "grenade-canvas-"));
    folder = join(root, "project", ".grenade", "canvas");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("is missing until a session draws on it", async () => {
    await mkdir(join(root, "project"));
    expect(await listCanvas(folder)).toEqual({ boards: [], missing: true });
    await mkdir(folder, { recursive: true });
    expect(await listCanvas(folder)).toEqual({ boards: [] });
  });

  it("lists the boards and nothing else: no hidden file, no picture, no folder, no link", async () => {
    await mkdir(join(folder, "sub.html"), { recursive: true });
    await writeFile(join(folder, "R1A · Cards.html"), `<meta name="board" content="390x844"><h1>Cards</h1>`);
    await writeFile(join(folder, ".R1B · Hidden.html"), "x");
    await writeFile(join(folder, "shot.png"), "x");
    await writeFile(join(root, "secret.html"), "secret");
    await symlink(join(root, "secret.html"), join(folder, "R1C · Link.html"));
    const listing = await listCanvas(folder);
    expect(listing.boards.map((b) => [b.file, b.width, b.height, b.bytes])).toEqual([["R1A · Cards.html", 390, 844, Buffer.byteLength(`<meta name="board" content="390x844"><h1>Cards</h1>`)]]);
  });

  it("refuses a .grenade or a canvas folder that is a link", async () => {
    const elsewhere = join(root, "elsewhere");
    await mkdir(join(elsewhere, "canvas"), { recursive: true });
    await mkdir(join(root, "project"));
    await symlink(elsewhere, join(root, "project", ".grenade"));
    await expect(listCanvas(folder)).rejects.toBeInstanceOf(CanvasError);
    await rm(join(root, "project", ".grenade"));
    await mkdir(join(root, "project", ".grenade"));
    await symlink(join(elsewhere, "canvas"), folder);
    await expect(listCanvas(folder)).rejects.toBeInstanceOf(CanvasError);
    await expect(readBoard(folder, "R1A.html")).rejects.toBeInstanceOf(CanvasError);
  });

  it("reads one board, and only a board directly in the folder", async () => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "R1A · Cards.html"), "<h1>Cards · ünïcode</h1>");
    await writeFile(join(root, "project", ".grenade", "outside.html"), "outside");
    await writeFile(join(root, "secret.html"), "secret");
    await symlink(join(root, "secret.html"), join(folder, "R1B · Link.html"));
    const board = await readBoard(folder, "R1A · Cards.html");
    expect(board.html).toBe("<h1>Cards · ünïcode</h1>");
    expect(board.bytes).toBe(Buffer.byteLength(board.html));
    for (const name of ["../outside.html", "../../../secret.html", "R1B · Link.html", "missing.html", ".hidden.html", "notes.txt", "sub/x.html"]) {
      await expect(readBoard(folder, name), name).rejects.toThrow(CanvasError);
    }
  });

  it("reads a board of up to 10 MiB, whole only up to 2 MiB, and refuses a larger one with a sentence", async () => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "R1A · Large.html"), Buffer.alloc(CANVAS_BOARD_WHOLE_MAX_BYTES + 1, 0x61));
    expect((await readBoard(folder, "R1A · Large.html")).bytes).toBe(CANVAS_BOARD_WHOLE_MAX_BYTES + 1);
    await expect(readBoard(folder, "R1A · Large.html", "Mac", true)).rejects.toThrow(`"R1A · Large" is too large to show here (2.0 MB; at most 2 MB). Update Grenade here to see a board of up to 10 MB, or open it on the Mac.`);
    await writeFile(join(folder, "R1B · Full.html"), Buffer.alloc(CANVAS_BOARD_MAX_BYTES, 0x61));
    expect((await readBoard(folder, "R1B · Full.html")).bytes).toBe(CANVAS_BOARD_MAX_BYTES);
    await writeFile(join(folder, "R1C · Huge.html"), Buffer.alloc(CANVAS_BOARD_MAX_BYTES + 1, 0x61));
    await expect(readBoard(folder, "R1C · Huge.html")).rejects.toThrow(`"R1C · Huge" is too large to show here (10.0 MB; at most 10 MB). Open it on the Mac.`);
    await expect(readBoardPart(folder, "R1C · Huge.html", 0)).rejects.toThrow(`"R1C · Huge" is too large to show here (10.0 MB; at most 10 MB). Open it on the Mac.`);
  });

  it("reads a board in parts that join into the file, byte for byte", async () => {
    await mkdir(folder, { recursive: true });
    // A two-byte character sits across the first boundary: parts are bytes, joined before they are read as text.
    const bytes = Buffer.concat([Buffer.alloc(CANVAS_BOARD_PART_BYTES - 1, 0x61), Buffer.from("é".repeat(1200) + "<p>end</p>")]);
    await writeFile(join(folder, "R1A · Parts.html"), bytes);
    const first = await readBoardPart(folder, "R1A · Parts.html", 0);
    const second = await readBoardPart(folder, "R1A · Parts.html", 1);
    expect(first).toMatchObject({ parts: 2, bytes: bytes.length, modified: second.modified });
    expect(first.data).toHaveLength(CANVAS_BOARD_PART_BYTES);
    expect(Buffer.concat([first.data, second.data]).equals(bytes)).toBe(true);
    await expect(readBoardPart(folder, "R1A · Parts.html", 2)).rejects.toThrow(`"R1A · Parts" was saved again while it was read. Open it again.`);

    await writeFile(join(folder, "R1B · Empty.html"), "");
    expect(await readBoardPart(folder, "R1B · Empty.html", 0)).toMatchObject({ parts: 1, bytes: 0, data: Buffer.alloc(0) });
    for (const name of ["../outside.html", "missing.html", ".hidden.html", "notes.txt", "sub/x.html"]) {
      await expect(readBoardPart(folder, name, 0), name).rejects.toThrow(CanvasError);
    }
  });

  it("reads a file a board names, beside it or in a subfolder, and nothing outside the folder", async () => {
    await mkdir(join(folder, "shots", "deep"), { recursive: true });
    await writeFile(join(folder, "grenade-mark.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(join(folder, "shots", "deep", "home shot.jpg"), "jpeg");
    await writeFile(join(folder, "R1A · Cards.html"), "<h1>Cards</h1>");
    await writeFile(join(root, "secret.png"), "secret");
    await mkdir(join(root, "secrets"));
    await writeFile(join(root, "secrets", "x.png"), "secret");
    await symlink(join(root, "secret.png"), join(folder, "link.png"));
    await symlink(join(root, "secrets"), join(folder, "linked"));
    await mkdir(join(folder, ".git"));
    await writeFile(join(folder, ".git", "x.png"), "hidden");
    const mark = await readCanvasFile(folder, "grenade-mark.png");
    expect(mark).toMatchObject({ mime: "image/png", bytes: 4 });
    expect([...mark.data]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(await readCanvasFile(folder, "shots/deep/home shot.jpg")).toMatchObject({ mime: "image/jpeg", bytes: 4 });
    for (const name of ["../../../secret.png", "link.png", "linked/x.png", ".git/x.png", "missing.png", "R1A · Cards.html", "shots", "/etc/hosts"]) {
      await expect(readCanvasFile(folder, name), name).rejects.toThrow(CanvasError);
    }
  });

  it("refuses a file over 2 MiB with a sentence", async () => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "huge.png"), Buffer.alloc(CANVAS_FILE_MAX_BYTES + 1));
    await expect(readCanvasFile(folder, "huge.png")).rejects.toThrow(`"huge.png" is too large to show here (2.0 MB; at most 2 MB). Open its board on the Mac.`);
  });
});

describe("watching a canvas", () => {
  let root: string;
  let folder: string;
  let ticks: (() => void)[];
  const every: Every = (fn) => {
    ticks.push(fn);
    return () => {
      ticks = ticks.filter((t) => t !== fn);
    };
  };
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "grenade-canvas-watch-"));
    folder = join(root, ".grenade", "canvas");
    ticks = [];
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("tells each subscriber of an added, saved or removed board, once, and stops polling when nobody watches", async () => {
    const watcher = new CanvasWatcher(every);
    const seen: string[][] = [];
    const other: string[][] = [];
    const stop = watcher.watch(folder, await listCanvas(folder), (l) => seen.push(l.missing ? ["missing"] : l.boards.map((b) => b.file)));
    const stopOther = watcher.watch(folder, await listCanvas(folder), (l) => other.push(l.boards.map((b) => b.file)));
    expect(ticks).toHaveLength(1);
    const look = () => watcher.look(folder);

    await look();
    expect(seen).toEqual([]);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "R1A · Cards.html"), "<h1>1</h1>");
    await look();
    expect(seen).toEqual([["R1A · Cards.html"]]);
    await look();
    expect(seen).toHaveLength(1);
    // Saved: a new time and size.
    await writeFile(join(folder, "R1A · Cards.html"), "<h1>one</h1>");
    await utimes(join(folder, "R1A · Cards.html"), new Date(), new Date(Date.now() + 5000));
    await look();
    expect(seen).toHaveLength(2);
    await rm(join(folder, "R1A · Cards.html"));
    await look();
    expect(seen.at(-1)).toEqual([]);
    expect(other).toEqual(seen);
    stopOther();
    expect(ticks).toHaveLength(1);
    stop();
    expect(ticks).toHaveLength(0);
    expect(watcher.size).toBe(0);
  });
});

describe("CanvasService", () => {
  it("refuses a cwd no session uses before it reads anything", async () => {
    const service = new CanvasService(() => [session("gr-a", "/Users/adam/app")], new CanvasWatcher(() => () => {}), "/Users/adam");
    await expect(service.list({ cwd: "/etc" })).rejects.toThrow(`No session on this ${computerWord()} works in /etc, so it has no canvas to show.`);
    await expect(service.board({ cwd: "/Users/adam" }, "x.html")).rejects.toBeInstanceOf(CanvasError);
    await expect(service.watch({ cwd: "/Users/adam/app/.." }, () => {})).rejects.toBeInstanceOf(CanvasError);
  });
});

describe("a group's canvases", () => {
  let root: string;
  let project: string;
  let group: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "grenade-canvases-"));
    project = join(root, "web");
    group = join(project, ".grenade", "canvas", "g-1a2b");
    await mkdir(join(group, "canvas-1"), { recursive: true });
    await mkdir(join(group, "canvas-2"), { recursive: true });
    await mkdir(join(group, "canvas-10"), { recursive: true });
    await mkdir(join(group, "drafts"), { recursive: true });
    await writeFile(join(group, "canvas-1", "R1A · Plans.html"), "<title>Pricing page</title>");
    await writeFile(join(group, "canvas-1", "R1B · Table.html"), "<title>Something else</title>");
    await writeFile(join(group, "canvas-2", "R1A · Welcome.html"), "<h1>No title</h1>");
    await writeFile(join(project, ".grenade", "canvas", "Moodboard.html"), "<title>Old boards</title>");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("names the folders a group's canvases are in", () => {
    expect(groupFolderOf("/a/web", "g-1")).toBe("/a/web/.grenade/canvas/g-1");
    expect(groupCanvasFolderOf("/a/web", "g-1", "canvas-2")).toBe("/a/web/.grenade/canvas/g-1/canvas-2");
    expect(groupCanvasFolderOf("/a/web", "g-1", "shared")).toBe("/a/web/.grenade/canvas");
    expect(isListedGroup("g-1", [session("gr-a", "/a/web", "g-1")])).toBe(true);
    expect(isListedGroup("gr-b", [session("gr-b", "/a/web")])).toBe(true);
    expect(isListedGroup("g-2", [session("gr-a", "/a/web", "g-1")])).toBe(false);
  });

  it("lists canvas-<n> folders by number, each named by its first board, then the shared one", async () => {
    const canvases = await listCanvases(group, join(project, ".grenade", "canvas"));
    expect(canvases.map((c) => [c.canvas, c.name, c.boards])).toEqual([
      ["canvas-1", "Pricing page", 2],
      ["canvas-2", "Welcome", 1],
      ["canvas-10", "Canvas 10", 0],
      ["shared", "Old boards", 1],
    ]);
    expect(canvases[2]!.modified).toBeUndefined();
    expect(canvases[0]!.modified).toMatch(/^\d{4}-/);
  });

  it("names a canvas by its .name first, never one read through a link, and keeps it off the wire", async () => {
    await writeFile(join(group, "canvas-2", ".name"), "  Checkout   flow \nsecond line");
    await writeFile(join(project, "elsewhere"), "Not this");
    await symlink(join(project, "elsewhere"), join(group, "canvas-1", ".name"));
    await writeFile(join(project, ".grenade", "canvas", ".name"), "Not for shared");
    const canvases = await listCanvases(group, join(project, ".grenade", "canvas"));
    expect(canvases.map((c) => c.name)).toEqual(["Pricing page", "Checkout flow", "Canvas 10", "Old boards"]);
    const service = new CanvasService(() => [session("gr-a", project, "g-1a2b")], new CanvasWatcher(() => () => {}), root);
    const reply = await service.list({ cwd: project, group: "g-1a2b", canvas: "canvas-2" });
    expect(reply.name).toBe("Checkout flow");
    expect(reply).not.toHaveProperty("ownName");
    expect(reply.boards.map((b) => b.file)).toEqual(["R1A · Welcome.html"]);
  });

  it("has none before the group's folder is made, and leaves a linked canvas out", async () => {
    expect(await listCanvases(join(project, ".grenade", "canvas", "g-none"), join(root, "nothing", ".grenade", "canvas"))).toEqual([]);
    await symlink(join(group, "canvas-1"), join(group, "canvas-3"));
    expect((await listCanvases(group, join(root, "nothing", ".grenade", "canvas"))).map((c) => c.canvas)).toEqual(["canvas-1", "canvas-2", "canvas-10"]);
  });

  it("serves a listed group's canvas, under its name, and refuses one half asked or of a group nobody is in", async () => {
    const service = new CanvasService(() => [session("gr-a", project, "g-1a2b")], new CanvasWatcher(() => () => {}), root);
    const reply = await service.list({ cwd: project, group: "g-1a2b", canvas: "canvas-1" });
    expect(reply).toMatchObject({ folder: join(group, "canvas-1"), name: "Pricing page" });
    expect(reply.boards.map((b) => b.file)).toEqual(["R1A · Plans.html", "R1B · Table.html"]);
    expect((await service.board({ cwd: project, group: "g-1a2b", canvas: "canvas-2" }, "R1A · Welcome.html")).html).toBe("<h1>No title</h1>");
    expect(await service.list({ cwd: project, group: "g-1a2b", canvas: "canvas-4" })).toMatchObject({ missing: true, name: "Canvas 4" });
    const { canvases } = await service.canvases(project, "g-1a2b");
    expect(canvases.map((c) => c.canvas)).toEqual(["canvas-1", "canvas-2", "canvas-10", "shared"]);
    await expect(service.list({ cwd: project, group: "g-other", canvas: "canvas-1" })).rejects.toThrow(/in that group/);
    await expect(service.list({ cwd: project, group: "g-1a2b" })).rejects.toBeInstanceOf(CanvasError);
    await expect(service.canvases("/etc", "g-1a2b")).rejects.toBeInstanceOf(CanvasError);
  });

  it("refuses a group's folder that is a link", async () => {
    const elsewhere = join(root, "elsewhere");
    await mkdir(join(elsewhere, "canvas-1"), { recursive: true });
    await symlink(elsewhere, join(project, ".grenade", "canvas", "g-link"));
    await expect(listCanvases(join(project, ".grenade", "canvas", "g-link"), join(project, ".grenade", "canvas"))).rejects.toBeInstanceOf(CanvasError);
    await expect(listCanvas(join(project, ".grenade", "canvas", "g-link", "canvas-1"))).rejects.toBeInstanceOf(CanvasError);
  });
});
