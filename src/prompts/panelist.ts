export function panelistPrompt(question: string, role?: string): string {
  const roleLine = role ? `Role: ${role}` : "Role: independent expert panelist";

  return [
    roleLine,
    "Answer the question directly. Include the reasoning that matters and avoid unsupported claims.",
    "",
    `Question: ${question}`,
    "",
    'Return one JSON object with "model" (your model ID), "answer" (your proposal as text), and optional "confidence" ("low", "medium", or "high").',
  ].join("\n");
}
