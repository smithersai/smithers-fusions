export function planPrompt(task: string): string {
  return [
    "Create an implementation plan for this task.",
    `Task: ${task}`,
    "",
    "Identify the steps, risks, and files involved.",
  ].join("\n");
}
