/**
 * Commands the user ran with `!` (PROTOCOL.md "Commands the user ran"), as the store holds them: one `ran` entry per
 * command, `running` until its output arrives. Pure: `takeRan` says what a read of the transcript changes.
 */
import type { ActivityEntry } from "@grenade/protocol";

const isRunning = (e: ActivityEntry) => e.kind === "ran" && e.running === true;

/** The entry without `running`: the command has ended. */
function ended(e: ActivityEntry): ActivityEntry {
  const { running: _was, ...rest } = e;
  return rest;
}

/** The newest command in `entries` that has not ended. */
export function runningIn(entries: readonly ActivityEntry[]): ActivityEntry | undefined {
  for (let i = entries.length - 1; i >= 0; i--) if (isRunning(entries[i]!)) return entries[i];
  return undefined;
}

/** `entries` with every running command ended, with no output; the same list when none runs. */
export function endRunning(entries: ActivityEntry[]): ActivityEntry[] {
  return entries.some(isRunning) ? entries.map((e) => (isRunning(e) ? ended(e) : e)) : entries;
}

/**
 * What the entries of a transcript read do to the entries held. `fresh` are the ones to add, in order. `held` is the
 * held list, changed (`changed`) when the read ended a command it shows as running:
 * - a running command the store already shows (put there when the user sent it) is not added again;
 * - an ended command takes the place of the running entry with its text, keeping that entry's time;
 * - the agent's words, or another command starting, end a command still shown as running.
 */
export function takeRan(held: ActivityEntry[], incoming: readonly ActivityEntry[]): { held: ActivityEntry[]; fresh: ActivityEntry[]; changed: boolean } {
  const was = held;
  let fresh: ActivityEntry[] = [];
  for (const e of incoming) {
    if (e.kind === "ran" && e.running) {
      if (runningIn(held)?.text === e.text) continue;
      held = endRunning(held);
      fresh = endRunning(fresh);
    } else if (e.kind === "ran") {
      const shown = runningIn(held);
      if (shown && shown.text === e.text) {
        held = held.map((h) => (h === shown ? { ...e, at: shown.at } : h));
        continue;
      }
    } else if (e.kind === "said") {
      held = endRunning(held);
      fresh = endRunning(fresh);
    }
    fresh.push(e);
  }
  return { held, fresh, changed: held !== was };
}
