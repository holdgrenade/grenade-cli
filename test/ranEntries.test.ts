import { describe, expect, it } from "vitest";
import type { ActivityEntry, ActivityFrame } from "@grenade/protocol";
import { ActivityStore } from "../src/activity/activityStore.js";
import { IdleWatch } from "../src/activity/idleWatch.js";
import { endRunning, runningIn, takeRan } from "../src/activity/ranEntries.js";

const at = "2026-12-29T10:00:00.000Z";
const later = "2026-12-29T10:00:09.000Z";
const running = (text: string, when = at): ActivityEntry => ({ kind: "ran", text, at: when, running: true });

describe("takeRan", () => {
  it("does not add the transcript's copy of a command shown when it was sent", () => {
    const held = [running("npm test")];
    expect(takeRan(held, [running("npm test", later)])).toEqual({ held, fresh: [], changed: false });
  });
  it("ends the running entry in place, keeping its time", () => {
    const got = takeRan([running("npm test")], [{ kind: "ran", text: "npm test", at: later, output: "ok" }]);
    expect(got).toEqual({ held: [{ kind: "ran", text: "npm test", at, output: "ok" }], fresh: [], changed: true });
  });
  it("adds a command that ran whole within one read", () => {
    const done: ActivityEntry = { kind: "ran", text: "ls", at, output: "a" };
    expect(takeRan([], [done])).toEqual({ held: [], fresh: [done], changed: false });
  });
  it("ends a running command when the agent speaks or another command starts", () => {
    const said: ActivityEntry = { kind: "said", text: "Done.", at: later };
    expect(takeRan([running("sleep 9")], [said]).held).toEqual([{ kind: "ran", text: "sleep 9", at }]);
    const next = takeRan([running("sleep 9")], [running("ls", later)]);
    expect(next.held).toEqual([{ kind: "ran", text: "sleep 9", at }]);
    expect(next.fresh).toEqual([running("ls", later)]);
  });
  it("leaves a list with nothing running as it is", () => {
    const list: ActivityEntry[] = [{ kind: "asked", text: "hi", at }];
    expect(endRunning(list)).toBe(list);
    expect(runningIn(list)).toBeUndefined();
  });
});

describe("the store and a ! command", () => {
  const collect = (store: ActivityStore) => {
    const frames: ActivityFrame[] = [];
    store.on("activity", (f) => frames.push(f));
    return frames;
  };
  it("shows a sent command at once and ends it with a full frame when its output is read", () => {
    const store = new ActivityStore();
    const frames = collect(store);
    store.noteRan("s", "npm test", at);
    expect(frames).toEqual([{ type: "activity", sessionId: "s", entries: [running("npm test")] }]);
    expect(store.runningOf("s")?.text).toBe("npm test");
    store.append("s", [running("npm test", later)]);
    expect(frames).toHaveLength(1);
    store.append("s", [{ kind: "ran", text: "npm test", at, output: "118 passed" }]);
    expect(frames[1]).toEqual({ type: "activity", sessionId: "s", full: true, entries: [{ kind: "ran", text: "npm test", at, output: "118 passed" }] });
    expect(store.runningOf("s")).toBeUndefined();
  });
  it("ends a running command when the user sends a prompt or stops it", () => {
    const store = new ActivityStore();
    store.noteRan("s", "sleep 60", at);
    store.noteAsked("s", "carry on", later);
    expect(store.entriesOf("s")).toEqual([{ kind: "ran", text: "sleep 60", at }, { kind: "asked", text: "carry on", at: later }]);
    store.noteRan("s", "sleep 5", later);
    store.endRunning("s");
    expect(store.runningOf("s")).toBeUndefined();
  });
});

describe("IdleWatch", () => {
  it("reads a transcript only when its size changed after the first look", async () => {
    let size = 10;
    const read: string[] = [];
    const watch = new IdleWatch({ sessions: () => [{ id: "s", path: "/t" }], size: async () => size, read: async (id) => void read.push(id) });
    await watch.look();
    await watch.look();
    expect(read).toEqual([]);
    size = 20;
    await watch.look();
    expect(read).toEqual(["s"]);
  });
});
