import type { Plan } from "../schemas";

export function implementPrompt(task: string, plan: Plan): string {
  return [
    "Propose file changes for the approved plan. Do not edit files.",
    `Task: ${task}`,
    "",
    "Plan:",
    JSON.stringify(plan, null, 2),
    "",
    "Include a summary and the changes for each file.",
  ].join("\n");
}
