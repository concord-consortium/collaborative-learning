// The safety level Learn sends with every reply. A wire contract: Functions writes it on the
// assistant message and the client reads it back, the same way as shared/chat-tutor-highlight.ts.
// A message without it came from a tutor that reports no level (the legacy tutor or OpenAI): absent
// does not mean "clear".
export const kSafetyLevels = ["unknown", "clear", "watch", "warning", "critical"] as const;
export type SafetyLevel = typeof kSafetyLevels[number];
export function isSafetyLevel(value: unknown): value is SafetyLevel {
  return (kSafetyLevels as readonly unknown[]).includes(value);
}
// A level's place in kSafetyLevels, lowest first ("unknown" is below "clear"); -1 for anything that is not a level.
export function safetyRank(value: unknown): number {
  return (kSafetyLevels as readonly unknown[]).indexOf(value);
}
