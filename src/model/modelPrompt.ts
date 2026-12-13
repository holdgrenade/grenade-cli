/**
 * What a Claude Code or Codex session on a Mac is told about the 3D model tool (`grenadeInstructions` in
 * `agentInstructions.ts`): the Grenade Mac app shows a `.glb` saved in the session's group's model folder, and nothing
 * else tells an agent which folder that is.
 */
export const MODEL_INSTRUCTIONS = [
  "When you make or change a 3D model for the person to look at, run `grenade model` first: it prints this session's",
  "group's model folders (`.grenade/model/<group>/model-<n>`) and the folder for a new one. Save the model there as",
  "one `.glb`: the Grenade app shows it beside this session, and again each time you save over it. The person can",
  "click its objects and send you comments on them. `grenade model --help` says how to name the objects.",
  "To make one from a floor plan, run `grenade model guide` and follow it: trace the plan into a plan file and build",
  "it with `grenade model build`, rather than writing your own geometry.",
].join("\n");
