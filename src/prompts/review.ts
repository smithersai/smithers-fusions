import type { Plan } from "../schemas";

export function reviewPrompt(task: string, plan: Plan, context: string): string {
  return [
    "Review the changes below against the task and plan.",
    `Task: ${task}`,
    "",
    "Plan:",
    JSON.stringify(plan, null, 2),
    "",
    "Changes under review (implementation summary + any prior fixes):",
    context,
    "",
    "Decide whether the changes are ready (lgtm). Give a summary and list any issues.",
  ].join("\n");
}
