// The safety level Learn sends with every reply. A wire contract: Functions writes it on the
// assistant message and the client reads it back, the same way as shared/chat-tutor-highlight.ts.
export const kSafetyLevels = ["unknown", "clear", "watch", "warning", "critical"] as const;
export type SafetyLevel = typeof kSafetyLevels[number];
export function isSafetyLevel(value: unknown): value is SafetyLevel {
  return (kSafetyLevels as readonly unknown[]).includes(value);
}
