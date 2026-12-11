/**
 * `grenade model`: where an agent in a Grenade session saves a 3D model for the person to look at, its group's model
 * folders (`<folder>/.grenade/model/<group>/model-<n>`). The Grenade Mac app shows the `.glb` saved in one, beside the
 * session, and shows it again whenever it is saved. Reads only.
 */
import { homedir } from "node:os";
import { posix } from "node:path";
import type { Session } from "@grenade/protocol";
import type { Command } from "commander";
import { groupCwdOf } from "../canvas/canvasAccess.js";
import { listModels, modelGroupFolderOf, modelNumberOf, type ModelInfo } from "../model/modelFolder.js";
import type { Control } from "./controlClient.js";

export interface ModelCommandDeps {
  control: Control;
  /** The session this runs in (`GRENADE_SESSION`). */
  session?: string;
}

/** What `grenade model` prints: the group's model folders, each with the file it holds, then a new one's folder. */
export function modelLines(groupFolder: string, models: readonly ModelInfo[]): string[] {
  const next = `model-${Math.max(0, ...models.map((m) => modelNumberOf(m.model) ?? 0)) + 1}`;
  return [
    ...models.map((m) => `${posix.join(groupFolder, m.model)}  ${m.files.length > 0 ? m.files.join(", ") : "empty (save a .glb here)"}`),
    `${posix.join(groupFolder, next)}  a new model (make the folder)`,
  ];
}

export function registerModelCommand(program: Command, d: ModelCommandDeps): void {
  program
    .command("model")
    .description("the folders a Grenade session saves a 3D model in, for the Grenade app to show")
    .option("--session <name>", "the session (default: $GRENADE_SESSION)")
    .addHelpText(
      "after",
      [
        "",
        "Each line is a model folder of the session's group, then the folder for a new one. Save one .glb in a folder:",
        "the Grenade Mac app shows it beside the session, and again each time the file is saved. To change a model the",
        "person commented on, save over the same file.",
        "",
        "Objects the person can click and comment on:",
        "  - With no more than the .glb, each glTF node that has a mesh is an object, called by the node's name.",
        "    The scene's top-level nodes are its groups (floors, parts), shown one at a time or all together.",
        "  - To name objects inside a merged mesh, give every vertex the id of its object in the custom attribute",
        "    _OBJ (a number, counted per top-level node), and save a names file beside the model, <same name>.json:",
        '      {"version": 1, "groups": {"<top-level node name>": {"label": "2nd Floor", "objects": ["204 · desk", …]}}}',
        "    where objects[i] names the object with id i. A model with a names file is read as a building: metres,",
        "    y up, x east, z south, each top-level node a floor.",
      ].join("\n"),
    )
    .action(async (o: { session?: string }) => {
      const id = o.session ?? d.session;
      if (!id) throw new Error("run this inside a Grenade session, or name one with --session");
      const sessions = await d.control<Session[]>("GET", "/sessions");
      const session = sessions.find((s) => s.id === id || s.id === `gr-${id}`);
      if (!session) throw new Error(`no session ${id}`);
      const cwd = groupCwdOf(session, sessions, homedir());
      if (!cwd) throw new Error(`${id} works in no folder to keep a model in`);
      const groupFolder = modelGroupFolderOf(cwd, session.group ?? session.id);
      for (const line of modelLines(groupFolder, await listModels(groupFolder))) console.log(line);
    });
}
