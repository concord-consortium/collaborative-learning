import {
  deliveryMessage, kMisusePauseCodes, kPausedMessage, kPolicyBlockedCode, kPolicyBlockedMessage
} from "./chat-delivery";

describe("deliveryMessage", () => {
  const failedLine = deliveryMessage("failed");

  it("gives the screening line for a policy refusal", () => {
    expect(deliveryMessage("failed", kPolicyBlockedCode)).toBe(kPolicyBlockedMessage);
  });

  it.each(kMisusePauseCodes)("gives the pause line for %s", (code) => {
    expect(deliveryMessage("failed", code)).toBe(kPausedMessage);
  });

  it("keeps the failed line for any other code", () => {
    expect(deliveryMessage("failed", "REQUEST_FAILED")).toBe(failedLine);
    expect(new Set([failedLine, kPolicyBlockedMessage, kPausedMessage]).size).toBe(3);
  });

  it("words a refusal code on another state by that state", () => {
    expect(deliveryMessage("retryable", kMisusePauseCodes[0])).toBe(deliveryMessage("retryable"));
    expect(deliveryMessage("retryable", kPolicyBlockedCode)).not.toBe(kPolicyBlockedMessage);
  });
});
