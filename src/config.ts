/** Paths, identity and version for the daemon. Everything lives under ~/.grenade (override with GRENADE_HOME). */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { builtVersion } from "./update/installedVersion.js";

/** What this code was built as (`builtVersion`): never a package.json that moved on since the build. */
export const VERSION: string = builtVersion(import.meta.dirname) ?? "0.0.0";

export const GRENADE_DIR = process.env["GRENADE_HOME"] ?? join(homedir(), ".grenade");

export const paths = {
  dir: GRENADE_DIR,
  tokens: join(GRENADE_DIR, "tokens.json"),
  pairingPause: join(GRENADE_DIR, "pairing-pause.json"),
  sessions: join(GRENADE_DIR, "sessions.json"),
  groups: join(GRENADE_DIR, "groups.json"),
  todos: join(GRENADE_DIR, "todos.json"),
  library: join(GRENADE_DIR, "library.json"),
  daemonId: join(GRENADE_DIR, "daemon-id"),
  log: join(GRENADE_DIR, "daemon.log"),
  relay: join(GRENADE_DIR, "relay.json"),
  e2eKey: join(GRENADE_DIR, "e2e-key"),
  attachments: join(GRENADE_DIR, "attachments"),
  push: join(GRENADE_DIR, "push.json"),
  pushDevices: join(GRENADE_DIR, "push-devices.json"),
  pushBoards: join(GRENADE_DIR, "push-boards.json"),
  update: join(GRENADE_DIR, "update.json"),
  terminal: join(GRENADE_DIR, "terminal.json"),
  conversations: join(GRENADE_DIR, "conversations.json"),
  voiceKeys: join(GRENADE_DIR, "voice-keys.json"),
  published: join(GRENADE_DIR, "published.json"),
  // Typed Talk: the day files and the work folder agents run in, and which agent answers.
  talk: join(GRENADE_DIR, "talk"),
  highlights: join(GRENADE_DIR, "highlights"),
  // The pictures of 3D models a client drew (PROTOCOL.md "3D models", "Pictures").
  models: join(GRENADE_DIR, "models"),
  // Codex's plans, kept in files of the daemon's own so they can be shown and edited (PROTOCOL.md "Plans").
  plans: join(GRENADE_DIR, "plans"),
  talkSettings: join(GRENADE_DIR, "talk.json"),
  // Grenade's prompt for shell sessions: the zsh startup files and bash's rc file (`shellPrompt.ts`).
  shell: join(GRENADE_DIR, "shell"),
  // Claude Code keeps its settings, transcripts and process files in CLAUDE_CONFIG_DIR when that is set.
  claudeDir: process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"),
  claudeSettings: join(process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), "settings.json"),
  // Codex keeps its config, hooks and rollouts in CODEX_HOME when that is set.
  codexDir: process.env["CODEX_HOME"] ?? join(homedir(), ".codex"),
  codexHooks: join(process.env["CODEX_HOME"] ?? join(homedir(), ".codex"), "hooks.json"),
};

/**
 * Makes GRENADE_HOME, readable by this user alone: it holds the phones' screenshots, the log and every session's
 * folder and summary, beside the secret files (each 0600 too). A folder made by an older version is closed as well.
 */
export function ensureDir(): void {
  mkdirSync(GRENADE_DIR, { recursive: true, mode: 0o700 });
  chmodSync(GRENADE_DIR, 0o700);
}

/** Stable per-Mac daemon id, generated once. */
export function loadDaemonId(): string {
  ensureDir();
  if (existsSync(paths.daemonId)) return readFileSync(paths.daemonId, "utf8").trim();
  const id = `d_${randomBytes(4).toString("hex")}`;
  writeFileSync(paths.daemonId, id + "\n");
  return id;
}

/**
 * Human name shown on the phone. On macOS this is the computer name from Sharing ("Adam's MacBook Pro"),
 * which is stable. The mDNS hostname is the fallback, but macOS renumbers it (-2, -3, …) whenever it
 * meets a name conflict on a network, so it is not a good identity for people to read.
 */
export function defaultName(): string {
  if (process.platform === "darwin") {
    try {
      const name = execFileSync("/usr/sbin/scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 2000 }).trim();
      if (name) return name;
    } catch {
      // fall through to the hostname
    }
  }
  return hostname().replace(/\.local$/i, "");
}
