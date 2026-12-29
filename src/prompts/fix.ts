import type { Plan, ReviewVerdict } from "../schemas";

export function fixPrompt(task: string, plan: Plan, context: string, issues: ReviewVerdict["issues"]): string {
  return [
    "Propose fixes for the reviewed issues in the existing implementation. Do not edit files.",
    `Task: ${task}`,
    "",
    "Plan:",
    JSON.stringify(plan, null, 2),
    "",
    "Changes so far (implementation + any prior fixes):",
    context,
    "",
    "Issues to fix:",
    JSON.stringify(issues, null, 2),
    "",
    "Include a summary and the corrective changes for each file.",
  ].join("\n");
}
