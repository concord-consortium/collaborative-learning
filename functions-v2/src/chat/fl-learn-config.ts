import type {FlClientConfig} from "./fl-client";
import {kLearnAssignmentIdPattern, LearnRelease} from "./fl-learn-client";

// Both empty: follow the release ForeverLearning assigns. Both set: hold that one release. One alone is
// passed on as it is, so the target is refused, and logged here by name.
export function learnReleaseParams(mode: string, compositionHash: string): Partial<LearnRelease> {
  if (!mode !== !compositionHash) {
    console.error("FL_LEARN_MODE and FL_LEARN_COMPOSITION_HASH must both be set or both be empty");
  }
  return {...(mode ? {mode} : {}), ...(compositionHash ? {compositionHash} : {})};
}

// Operator-owned secret allowlist. Never accept a destination or credential from a learner message.
export function readRetainedLearnTargets(raw: string): NonNullable<FlClientConfig["learnRetainedTargets"]> {
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value) || value.length > 16) throw new Error();
    const seen = new Set<string>();
    for (const item of value) {
      if (!item || Object.keys(item).sort().join(",") !== "apiKey,assignmentId,baseUrl" ||
          typeof item.baseUrl !== "string" || typeof item.assignmentId !== "string" ||
          typeof item.apiKey !== "string") {
        throw new Error();
      }
      const url = new URL(item.baseUrl); const identity = JSON.stringify([item.baseUrl, item.assignmentId]);
      if (url.protocol !== "https:" || url.origin !== item.baseUrl ||
          !kLearnAssignmentIdPattern.test(item.assignmentId) ||
          !/^[\x21-\x7e]{1,512}$/.test(item.apiKey) || seen.has(identity)) throw new Error();
      seen.add(identity);
    }
    return value;
  } catch {
    throw new Error("Invalid retained Learn target configuration");
  }
}

// A malformed secret must not stop legacy turns or turns on the default target, so it reads as no
// retained targets; a turn that needs one then waits on Retry for want of a credential.
export function retainedLearnTargets(raw: string): NonNullable<FlClientConfig["learnRetainedTargets"]> {
  try {
    return readRetainedLearnTargets(raw || "[]");
  } catch {
    console.error("FL_LEARN_RETAINED_CREDENTIALS is invalid; retained Learn targets are unavailable");
    return [];
  }
}
