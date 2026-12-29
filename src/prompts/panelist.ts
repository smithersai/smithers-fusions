export function panelistPrompt(question: string, memberId?: string): string {
  return [
    "Role: independent expert panelist",
    ...(memberId ? [`Panel member ID: ${memberId}`] : []),
    "Answer the question directly. Include the reasoning that matters and avoid unsupported claims.",
    "",
    `Question: ${question}`,
    "",
    `Return one JSON object with "model" (${memberId ? "the panel member ID above" : "your model ID"}), "answer" (your proposal as text), and optional "confidence" ("low", "medium", or "high").`,
  ].join("\n");
}
