import { kNewSessionMessage } from "../../shared/chat-delivery";
import { IMessage, isChatPath, isOriginalProtocol, parseArgs, placeNotice, skipReason } from "./move-fl-chats-to-learn";

const chat = "authed/learn_concord_org/chatTutor/c1";
const text = kNewSessionMessage;

function message(kind: string, uid: string, createdAtMs: number, numericCreatedAt = false): IMessage {
  return { kind, uid, context_id: `class-${uid}`, problemPath: `vibe/2/${uid}`, createdAtMs, numericCreatedAt };
}

describe("isChatPath", () => {
  it("accepts a chat parent and rejects other depths and collections", () => {
    expect(isChatPath(chat)).toBe(true);
    expect(isChatPath(`${chat}/messages/m1`)).toBe(false);
    expect(isChatPath("authed/learn_concord_org/documents/c1")).toBe(false);
    expect(isChatPath("authed//chatTutor/c1")).toBe(false);
  });
});

describe("isOriginalProtocol", () => {
  it("is true only for a session id with no protocol", () => {
    expect(isOriginalProtocol({ flSessionId: "s1" })).toBe(true);
    expect(isOriginalProtocol({ flSessionId: "s1", flProtocol: "learn-v1" })).toBe(false);
    expect(isOriginalProtocol({})).toBe(false);
    expect(isOriginalProtocol(undefined)).toBe(false);
  });
});

describe("skipReason", () => {
  it("waits for a delivery, a held lock or a pending request, in that order", () => {
    expect(skipReason({ delivery: { state: "retryable" }, status: "generating" }, true)).toBe("delivery retryable");
    expect(skipReason({ status: "generating" }, true)).toBe("turn in progress");
    expect(skipReason({ status: "idle" }, true)).toBe("pending request");
    expect(skipReason({ status: "idle" }, false)).toBeUndefined();
  });
});

describe("placeNotice", () => {
  it("follows the last message and takes the owner fields of the latest user message", () => {
    const placed = placeNotice([
      message("user", "older", 1000), message("user", "student", 2000), message("assistant", "other", 3000)
    ], 0, text);
    expect(placed).toEqual({
      notice: {
        kind: "delivery", text: kNewSessionMessage, uid: "student", context_id: "class-student",
        problemPath: "vibe/2/student", resolved: true
      },
      createdAtMs: 3001,
      numericCreatedAt: false
    });
  });

  it("uses the current time when it is later than the last message", () => {
    expect(placeNotice([message("user", "student", 1000)], 5000, text)).toMatchObject({ createdAtMs: 5000 });
  });

  it("orders numeric createdAt before every Timestamp, as Firestore does", () => {
    // The numeric message has the larger value but sorts first, so the Timestamp message is last.
    const placed = placeNotice([message("user", "numeric", 9000, true), message("user", "stamped", 1000)], 0, text);
    expect(placed).toMatchObject({ createdAtMs: 1001, numericCreatedAt: false, notice: { uid: "stamped" } });
  });

  it("keeps a numeric createdAt when every message has one", () => {
    expect(placeNotice([message("user", "student", 1000, true)], 0, text))
      .toMatchObject({ createdAtMs: 1001, numericCreatedAt: true });
  });

  it("can't place a notice without a user message", () => {
    expect(placeNotice([], 0, text)).toEqual({ problem: "no messages" });
    expect(placeNotice([message("assistant", "student", 1000)], 0, text)).toEqual({ problem: "no user message" });
  });
});

describe("parseArgs", () => {
  it("reads repeated chats and the flags", () => {
    expect(parseArgs(["--chat", chat, "--notice", "--chat", `${chat}2`])).toEqual({
      project: undefined, chats: [chat, `${chat}2`], notice: true, apply: false
    });
    expect(parseArgs(["--apply"])).toEqual({ project: undefined, chats: [], notice: false, apply: true });
  });

  it("reads the project and rejects a missing id", () => {
    expect(parseArgs(["--project", "collaborative-learning-staging", "--apply"]))
      .toMatchObject({ project: "collaborative-learning-staging", apply: true });
    expect(() => parseArgs(["--project", "--apply"])).toThrow("--project needs a project id");
    expect(() => parseArgs(["--project"])).toThrow("--project needs a project id");
  });

  it("rejects a path that isn't a chat", () => {
    expect(() => parseArgs(["--chat", `${chat}/messages/m1`])).toThrow("--chat needs a chat path");
    expect(() => parseArgs(["--chat"])).toThrow("--chat needs a chat path");
  });
});
