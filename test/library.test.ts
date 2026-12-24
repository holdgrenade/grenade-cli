import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LibraryFrame, type KeptGroup, type LibraryItem, type Session, type SessionPlan } from "@grenade/protocol";
import { canvasItem, cwdIn, groupStateOf, libraryList, planFilesIn, revisionsOf, tableItem } from "../src/library/libraryItems.js";
import { LibraryError, LibraryStore } from "../src/library/libraryStore.js";
import { silentLogger } from "../src/log.js";

const at = "2026-10-14T10:00:00.000Z";
const s = (id: string, group: string, cwd: string, extra: Partial<Session> = {}): Session => ({
  id,
  name: id,
  agent: "claude",
  cwd,
  status: "idle",
  statusSince: at,
  lastLine: "",
  createdAt: at,
  group,
  ...extra,
});

class FakeRegistry extends EventEmitter<{ updated: [Session] }> {
  sessions: Session[] = [];
  list(): Session[] {
    return this.sessions;
  }
  set(session: Session): void {
    this.sessions = [...this.sessions.filter((x) => x.id !== session.id), session];
    this.emit("updated", session);
  }
}

class FakePlans extends EventEmitter<{ plan: [string, SessionPlan | undefined] }> {
  paths = new Map<string, string>();
  pathOf(id: string): string | undefined {
    return this.paths.get(id);
  }
}

function setUp() {
  const root = mkdtempSync(join(tmpdir(), "grenade-library-"));
  const claudeDir = join(root, "claude");
  const project = join(root, "web");
  mkdirSync(join(claudeDir, "plans"), { recursive: true });
  const canvas = join(project, ".grenade", "canvas", "g-1", "canvas-1");
  mkdirSync(canvas, { recursive: true });
  writeFileSync(join(canvas, "R1A · Cards.html"), "<title>Pricing page</title>");
  writeFileSync(join(canvas, "R2A · Cards.html"), "<title>Later</title>");
  writeFileSync(join(canvas, "R2B · Table.html"), "x");
  const registry = new FakeRegistry();
  const plans = new FakePlans();
  const kept: KeptGroup[] = [];
  const keptListeners: (() => void)[] = [];
  const store = (path = join(root, "library.json")) =>
    new LibraryStore({ registry, kept: () => kept, onKeptChanged: (cb) => keptListeners.push(cb), plans, claudeDir, home: root, log: silentLogger, path });
  return { root, claudeDir, project, canvas, registry, plans, kept, store };
}

describe("libraryItems", () => {
  it("writes a table as the protocol's fixture has it", () => {
    const fixture = (JSON.parse(readFileSync(join(import.meta.dirname, "../../grenade-protocol/fixtures/daemon.library.tables.json"), "utf8")) as { items: LibraryItem[] }).items[0]!;
    const now = { sessions: [s("gr-a", "g-cb1048", fixture.cwd, { groupName: "Rooms export" })], kept: [], remembered: new Map() };
    const facts = { file: fixture.file!, rows: fixture.rows!, columns: fixture.columns!, bytes: fixture.bytes!, saved: fixture.modified, peek: fixture.peek! };
    expect(tableItem({ folder: fixture.id.slice("table:".length), cwd: fixture.cwd, group: "g-cb1048", table: 1, facts }, now)).toEqual(fixture);
  });

  it("counts each revision once and the boards without one as one more", () => {
    expect(revisionsOf(["R1A · a.html", "R1B · b.html", "R2A · c.html", "notes.html", "old.html"])).toBe(3);
  });

  it("says where a group stands: live, kept, or gone with the name it had", () => {
    const now = {
      sessions: [s("gr-a", "g-1", "/w", { groupName: "Web" }), s("gr-b", "g-2", "/w", { status: "gone", groupName: "Old" })],
      kept: [{ group: "g-3", cwd: "/w", name: "Kept" }],
      remembered: new Map([["g-4", { group: "g-4", cwd: "/w", name: "Gone" }]]),
    };
    expect(groupStateOf("g-1", now)).toEqual({ groupState: "live", groupName: "Web" });
    expect(groupStateOf("g-2", now)).toEqual({ groupState: "gone", groupName: "Old" });
    expect(groupStateOf("g-3", now)).toEqual({ groupState: "kept", groupName: "Kept" });
    expect(groupStateOf("g-4", now)).toEqual({ groupState: "gone", groupName: "Gone" });
    expect(groupStateOf("g-5", now)).toEqual({ groupState: "gone" });
  });

  it("lists newest first", () => {
    const now = { sessions: [], kept: [], remembered: new Map() };
    const older = canvasItem({ folder: "/w/a", cwd: "/w", canvas: "canvas-1", title: "A", files: ["a.html"], modifiedMs: 1 }, now);
    const newer = canvasItem({ folder: "/w/b", cwd: "/w", canvas: "canvas-2", title: "B", files: ["b.html"], modifiedMs: 2 }, now);
    expect(libraryList([older, newer]).items.map((i) => i.title)).toEqual(["B", "A"]);
  });

  it("finds plan files and the folder in a transcript line", () => {
    const line = JSON.stringify({ cwd: "/Users/ada/code/web", message: { content: "wrote /Users/ada/.claude/plans/velvety-knitting-shell.md and /tmp/plans/x.md" } });
    expect(planFilesIn(line, "/Users/ada/.claude/plans")).toEqual(["velvety-knitting-shell.md"]);
    expect(cwdIn(line)).toBe("/Users/ada/code/web");
  });
});

describe("LibraryStore", () => {
  it("lists a gone group's canvas with the name it had, and serves its folder", async () => {
    const { registry, project, store } = setUp();
    registry.set(s("gr-a", "g-1", project, { groupName: "Website" }));
    const library = store();
    registry.set(s("gr-a", "g-1", project, { groupName: "Website", status: "gone" }));
    registry.sessions = [];
    const { items } = await library.frame("l-1");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "canvas", title: "Pricing page", cwd: project, group: "g-1", groupName: "Website", groupState: "gone", canvas: "canvas-1", boards: 3, revisions: 2 });
    expect(library.standIns().some((x) => x.group === "g-1" && x.cwd === project)).toBe(true);
    library.stop();
  });

  it("lists a group's tables: one saved in its folder and one kept elsewhere, each with its facts", async () => {
    const { registry, project, store } = setUp();
    const tables = join(project, ".grenade", "table", "g-1");
    mkdirSync(join(tables, "table-1"), { recursive: true });
    mkdirSync(join(tables, "table-2"));
    mkdirSync(join(tables, "table-3"));
    mkdirSync(join(project, "data"));
    writeFileSync(join(tables, "table-1", "rooms.csv"), "room,seats\nOffice 201,4\nOffice 202,6\n");
    writeFileSync(join(project, "data", "prices.tsv"), "room\tprice\nOffice 201\t32\n");
    writeFileSync(join(tables, "table-2", ".source"), "data/prices.tsv\n");
    registry.set(s("gr-a", "g-1", project, { groupName: "Website" }));
    const library = store();
    const items = (await library.frame()).items.filter((i) => i.kind === "table").sort((a, b) => a.table! - b.table!);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: `table:${join(tables, "table-1")}`, title: "rooms", cwd: project, group: "g-1", groupName: "Website", groupState: "live", table: 1, file: "rooms.csv", rows: 2, columns: 2, bytes: 37, peek: { head: ["room", "seats"], rows: [["Office 201", "4"], ["Office 202", "6"]] } });
    expect(items[1]).toMatchObject({ id: `table:${join(tables, "table-2")}`, title: "prices", table: 2, file: "prices.tsv", rows: 1, columns: 2 });
    expect(LibraryFrame.safeParse({ type: "library", items }).success).toBe(true);
    library.stop();
  });

  it("keeps a session's plan, approves it when the agent leaves plan mode, and reads it", async () => {
    const { claudeDir, registry, plans, project, store } = setUp();
    const path = join(claudeDir, "plans", "velvety-knitting-shell.md");
    writeFileSync(path, "# Move the docs\n\nEvery page into a collection.\n");
    const library = store();
    registry.set(s("gr-a", "g-1", project, { title: "docs-move", plan: { file: "velvety-knitting-shell.md", planning: true, writing: false } }));
    plans.paths.set("gr-a", path);
    plans.emit("plan", "gr-a", { file: "velvety-knitting-shell.md", planning: true, writing: false });
    let plan = (await library.frame()).items.find((i) => i.kind === "plan");
    expect(plan).toMatchObject({ title: "Move the docs", preview: "Every page into a collection.", planState: "planning", session: "docs-move", group: "g-1", groupState: "live" });
    registry.set(s("gr-a", "g-1", project, { title: "docs-move", plan: { file: "velvety-knitting-shell.md", planning: false, writing: false } }));
    plans.emit("plan", "gr-a", { file: "velvety-knitting-shell.md", planning: false, writing: false });
    plan = (await library.frame()).items.find((i) => i.kind === "plan");
    expect(plan?.planState).toBe("approved");
    expect((await library.plan("velvety-knitting-shell.md", "p-1")).text).toContain("Every page");
    await expect(library.plan("other.md")).rejects.toBeInstanceOf(LibraryError);
    library.stop();
    // What it keeps outlives a restart.
    const again = store();
    expect((await again.frame()).items.find((i) => i.kind === "plan")?.planState).toBe("approved");
    again.stop();
  });

  it("finds old plans in past conversations once", async () => {
    const { claudeDir, project, root, store } = setUp();
    writeFileSync(join(claudeDir, "plans", "old-plan.md"), "## Old plan\nText");
    const conversations = join(claudeDir, "projects", "-web");
    mkdirSync(conversations, { recursive: true });
    const line = JSON.stringify({ cwd: project, message: `Plan written to ${join(claudeDir, "plans", "old-plan.md")}` });
    writeFileSync(join(conversations, "a.jsonl"), `${line}\n`);
    const library = store();
    await library.backfill();
    const plan = (await library.frame()).items.find((i) => i.kind === "plan");
    expect(plan).toMatchObject({ title: "Old plan", cwd: project });
    expect(plan?.planState).toBeUndefined();
    library.stop();
    expect(JSON.parse(readFileSync(join(root, "library.json"), "utf8")).backfilled).toBe(true);
  });
});

describe("LibraryStore, starting again", () => {
  it("lets a session start in a remembered group that no session has, carrying its name and folder", async () => {
    const { registry, project, store } = setUp();
    registry.set(s("gr-a", "g-1", project, { groupName: "Website" }));
    const library = store();
    expect(library.rememberedGroup("g-1")).toBeUndefined();
    registry.sessions = [];
    expect(library.rememberedGroup("g-1")).toEqual({ name: "Website", cwd: project });
    expect(library.rememberedGroup("g-9")).toBeUndefined();
    library.stop();
  });
});

describe("LibraryStore, a plan in another project", () => {
  it("adds a plan to a live or kept group, says where each stands, keeps it, and takes it off", async () => {
    const { claudeDir, kept, plans, registry, project, root, store } = setUp();
    const path = join(claudeDir, "plans", "velvety-knitting-shell.md");
    writeFileSync(path, "# Move the docs\n\nEvery page.\n");
    registry.set(s("gr-a", "g-1", project, { title: "docs-move", plan: { file: "velvety-knitting-shell.md", planning: false, writing: false } }));
    registry.set(s("gr-b", "g-2", join(root, "mac"), { groupName: "Mac" }));
    kept.push({ group: "g-3", cwd: join(root, "cli"), name: "CLI" });
    plans.paths.set("gr-a", path);
    const library = store();
    plans.emit("plan", "gr-a", { file: "velvety-knitting-shell.md", planning: false, writing: false });
    library.add("velvety-knitting-shell.md", "g-2");
    library.add("velvety-knitting-shell.md", "g-3");
    // Its own group, and one it has, change nothing.
    library.add("velvety-knitting-shell.md", "g-1");
    library.add("velvety-knitting-shell.md", "g-2");
    const plan = () => library.frame().then((f) => f.items.find((i) => i.kind === "plan"));
    expect((await plan())?.addedTo).toEqual([
      { group: "g-2", groupName: "Mac", groupState: "live" },
      { group: "g-3", groupName: "CLI", groupState: "kept" },
    ]);
    expect(() => library.add("velvety-knitting-shell.md", "g-9")).toThrow(LibraryError);
    expect(() => library.add("other.md", "g-2")).toThrow(LibraryError);
    library.remove("velvety-knitting-shell.md", "g-3");
    expect((await plan())?.addedTo).toEqual([{ group: "g-2", groupName: "Mac", groupState: "live" }]);
    library.stop();
    // Kept across a restart; once the last one is taken off, the plan has none.
    const again = store();
    expect((await again.frame()).items.find((i) => i.kind === "plan")?.addedTo).toEqual([{ group: "g-2", groupName: "Mac", groupState: "live" }]);
    again.remove("velvety-knitting-shell.md", "g-2");
    expect((await again.frame()).items.find((i) => i.kind === "plan")?.addedTo).toBeUndefined();
    again.stop();
  });

  it("sends the list at once after an add, not after the usual wait", async () => {
    const { claudeDir, plans, registry, project, root, store } = setUp();
    const path = join(claudeDir, "plans", "p.md");
    writeFileSync(path, "# P\n");
    registry.set(s("gr-a", "g-1", project, { plan: { file: "p.md", planning: false, writing: false } }));
    registry.set(s("gr-b", "g-2", join(root, "mac")));
    plans.paths.set("gr-a", path);
    const timers: { fn: () => void; ms: number }[] = [];
    const library = new LibraryStore({
      registry, kept: () => [], onKeptChanged: () => {}, plans, claudeDir, home: root, log: silentLogger,
      setTimer: (fn, ms) => timers.push({ fn, ms }), clearTimer: () => {}, every: () => () => {},
    });
    plans.emit("plan", "gr-a", { file: "p.md", planning: false, writing: false });
    const sent: unknown[] = [];
    library.watch((f) => sent.push(f));
    library.changed();
    library.add("p.md", "g-2");
    expect(timers.at(-1)?.ms).toBe(0);
    timers.at(-1)!.fn();
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(1);
    library.stop();
  });
});

