/**
 * What a Claude Code or Codex session is told about the Table tool (`grenadeInstructions` in `agentInstructions.ts`):
 * Grenade shows a `.csv` saved in the session's group's table folder as a table, and nothing else tells an agent
 * which folder that is.
 */
export const TABLE_INSTRUCTIONS = [
  "When you make or change a table of data for the person to look at (a `.csv` or `.tsv`), run `grenade table` first:",
  "it prints this session's group's table folders (`.grenade/table/<group>/table-<n>`) and the folder for a new one.",
  "Save the table there as one `.csv`, its first line the column names: Grenade shows it as a table beside this",
  "session, and again each time you save over it. The person can find and sort in it and send you comments on its",
  "cells, rows and columns; act on them in the file and save it over itself. For a file kept elsewhere in the",
  "project, run `grenade table show <path>`: it is shown in place, without a copy.",
].join("\n");
