export const kDeliveryStates = ["retryable", "unknown", "blocked", "failed", "closed"] as const;
export type DeliveryState = typeof kDeliveryStates[number];
export type RecoveryAction = "retry" | "continue" | "new_session";
export interface ChatDelivery {
  id: string;
  messageId: string;
  state: DeliveryState;
  code: string;
  requestId?: string;
}
// How long one tutor invocation may spend calling Learn. By then the server has written the reply or
// recorded a delivery failure, which the panel shows.
export const kLearnNetworkBudgetMs = 120_000;
export const kNewSessionMessage = "A new conversation has started. Earlier messages remain in this history.";
export const kContinuedMessage = "You chose to continue. Ada is ready for your next message.";
export function recoveryAction(state: DeliveryState): RecoveryAction | undefined {
  if (state === "retryable" || state === "unknown") return "retry";
  if (state === "failed") return "continue";
  if (state === "closed") return "new_session";
  return undefined;
}
// Learn refusal codes with their own student line; Functions always records them as failed.
export const kPolicyBlockedCode = "DEVELOPER_POLICY_BLOCKED";
export const kMisusePauseCodes = ["DEVELOPER_MISUSE_COOLDOWN", "DEVELOPER_MISUSE_REVIEW_REQUIRED"] as const;
export const kPolicyBlockedMessage = "I can't help with that message. Try asking another way.";
export const kPausedMessage = "The tutor is paused for now. Tell your teacher.";

export function deliveryMessage(state: DeliveryState, code?: string): string {
  if (state === "failed" && code === kPolicyBlockedCode) return kPolicyBlockedMessage;
  if (state === "failed" && (kMisusePauseCodes as readonly string[]).includes(code ?? "")) return kPausedMessage;
  switch (state) {
    case "failed":
      return "Ada could not complete this message. It is saved here. Continue when you are ready to move on.";
    case "retryable": return "Ada is temporarily unavailable. Retry this saved message to continue.";
    case "unknown":
      return "We could not confirm a completed reply. Check for the reply before sending another message.";
    case "blocked": return "This message needs support before the conversation can continue. Your messages are saved.";
    case "closed": return "This conversation is closed. Start a new conversation to continue.";
  }
}
export function readChatDelivery(value: any): ChatDelivery | undefined {
  return value && typeof value.id === "string" && typeof value.messageId === "string" &&
    typeof value.code === "string" && (kDeliveryStates as readonly string[]).includes(value.state)
    ? value : undefined;
}
