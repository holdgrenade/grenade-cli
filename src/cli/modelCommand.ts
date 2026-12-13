/**
 * `grenade model`: where an agent in a Grenade session saves a 3D model for the person to look at, its group's model
 * folders (`<folder>/.grenade/model/<group>/model-<n>`). The Grenade Mac app shows the `.glb` saved in one, beside the
 * session, and shows it again whenever it is saved. Reads only.
 *
 * `grenade model guide` prints how to make one from a floor plan, and `grenade model build <plan file>` draws the
 * plan file an agent traced into the `.glb` and its names file (`src/model/floorplan/`). Neither talks to the daemon.
 */
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import type { Session } from "@grenade/protocol";
import type { Command } from "commander";
import { groupCwdOf } from "../canvas/canvasAccess.js";
import { listModels, modelGroupFolderOf, modelNumberOf, type ModelInfo } from "../model/modelFolder.js";
import { buildFloor, type BuiltFloor } from "../model/floorplan/buildFloor.js";
import { glbFile } from "../model/floorplan/glbFile.js";
import { exampleText, FURNITURE_GUIDE, GUIDE } from "../model/floorplan/guide.js";
import { namesFile } from "../model/floorplan/namesFile.js";
import { floorReport, roomsOff } from "../model/floorplan/planChecks.js";
import { PlanProblems, readPlan, type PlanFile } from "../model/floorplan/planFile.js";
import { imageMime, topView, type PlanImage } from "../model/floorplan/topView.js";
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

/** A plan file built: the model's two files and what the build says of it. Pure. */
export function buildPlan(plan: PlanFile): { floors: BuiltFloor[]; glb: Uint8Array; names: string; report: string[] } {
  const floors = plan.floors.map(buildFloor);
  const glb = glbFile(floors.map((f) => ({ label: f.plan.label, height: f.height, mesh: f.mesh })));
  const report = floors.flatMap((floor) => [...floorReport(floor), ""]);
  const count = (of: (f: BuiltFloor) => number): number => floors.reduce((sum, f) => sum + of(f), 0);
  const chairs = count((f) => f.mesh.objects.filter((name) => /· chair( \d+)?$/.test(name)).length);
  report.push(`${count((f) => f.mesh.objects.length)} objects · ${chairs} chairs · ${count((f) => f.mesh.triangles())} triangles`);
  return { floors, glb, names: namesFile(floors), report };
}

/** What `grenade model build` prints for a plan file it refuses. */
export function refusalLines(file: string, problems: readonly string[]): string[] {
  return [`${file} cannot be built:`, "", ...problems.flatMap((problem) => [`  ${problem}`, ""])];
}

export function registerModelCommand(program: Command, d: ModelCommandDeps): void {
  const model = program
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
        "  - A group of the names file may also say what each part of its floor is for:",
        '      "spaces": [{"name": "204", "kind": "office", "rects": [[east0, north0, east1, north1]]}]',
        '    name: what the space\'s objects\' names start with, before " · ". kind: office, conference, coworking,',
        "    phone, kitchen, bathroom, circulation, other. rects: its floor in metres east and north (x and -z).",
        '    Optional: seats (else its chairs are counted), available (true or false) and price ("$1,450/mo").',
        "",
        "From a floor plan: `grenade model guide` says how, and `grenade model build` draws the plan file you trace.",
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

  model
    .command("guide [part]")
    .description("how to make a 3D model from a floor plan: the method and the plan file (parts: furniture, example)")
    .action((part?: string) => {
      if (part === undefined) process.stdout.write(GUIDE);
      else if (part === "furniture") process.stdout.write(FURNITURE_GUIDE);
      else if (part === "example") process.stdout.write(exampleText());
      else throw new Error(`no part ${part} of the guide: furniture, example`);
    });

  model
    .command("build <plan>")
    .description("draw a plan file (<name>.plan.json) as <name>.glb and its names file, beside it")
    .option("--top <file.svg>", "also write the model seen from above, in the plan image's pixels")
    .option("--over <image>", "with --top: the plan image, drawn under the model to compare")
    .option("--floor <label>", "with --top: the floor to draw (default: the first)")
    .action(async (file: string, o: { top?: string; over?: string; floor?: string }) => {
      let plan: PlanFile;
      try {
        plan = readPlan(await readFile(file, "utf8"));
      } catch (error) {
        if (!(error instanceof PlanProblems)) throw error;
        for (const line of refusalLines(basename(file), error.problems)) console.error(line);
        process.exitCode = 1;
        return;
      }
      const built = buildPlan(plan);
      for (const line of built.report) console.log(line);
      const folder = dirname(file);
      await writeFile(join(folder, `${plan.name}.json`), built.names);
      await writeFile(join(folder, `${plan.name}.glb`), built.glb);
      console.log(`wrote ${plan.name}.glb  ${Math.round(built.glb.length / 1000)} kB`);
      console.log(`wrote ${plan.name}.json`);
      if (o.over && !o.top) throw new Error("--over needs --top: the file to write the top view in");
      if (o.top) {
        const floor = o.floor ? built.floors.find((f) => f.plan.label === o.floor) : built.floors[0];
        if (!floor) throw new Error(`no floor ${o.floor}: ${built.floors.map((f) => f.plan.label).join(", ")}`);
        let image: PlanImage | undefined;
        if (o.over) {
          const mime = imageMime(o.over);
          if (!mime) throw new Error(`${o.over} is not an image a browser draws: png, jpg, webp, gif, svg`);
          image = { mime, base64: (await readFile(o.over)).toString("base64") };
        }
        await writeFile(o.top, topView(floor, image));
        console.log(`wrote ${o.top}${o.over ? " (the model over the plan)" : ""}: draw it to a PNG and look`);
      }
      const off = built.floors.reduce((sum, f) => sum + roomsOff(f), 0);
      if (off > 0) console.log(`\n${off} ${off === 1 ? "room is" : "rooms are"} off: fix the plan file and build again.`);
    });
}
