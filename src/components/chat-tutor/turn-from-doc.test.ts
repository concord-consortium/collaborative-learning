import { turnFromDoc } from "./turn-from-doc";
import { deliveryMessage } from "../../../shared/chat-delivery";

describe("turnFromDoc", () => {
  it("retains native target binding on reload and refuses an incomplete binding", () => {
    const highlight = { tileId: "t1", objectId: "n1", label: "Number", documentId: "doc", basisRevision: "r1" };
    const doc = { kind: "assistant", userText: "Here it is.", highlights: [highlight] };
    expect(turnFromDoc("native", doc, false)?.highlights).toEqual([highlight]);
    const unbound = { ...doc, highlights: [{ ...highlight, basisRevision: undefined }] };
    expect(turnFromDoc("native", unbound, false)?.highlights).toBeUndefined();
  });
  it("maps a user message", () => {
    expect(turnFromDoc("d1", { kind: "user", text: "hello" }, true))
      .toEqual({ id: "d1", sender: "user", text: "hello", pending: true });
  });

  it("maps an assistant message with highlights", () => {
    const turn = turnFromDoc("d2", {
      kind: "assistant",
      userText: "Try this.",
      highlights: [{ tileId: "t1", objectId: "n1", label: "the sensor block" }]
    }, false);
    expect(turn).toEqual({
      id: "d2", sender: "assistant", text: "Try this.",
      highlights: [{ tileId: "t1", objectId: "n1", label: "the sensor block" }]
    });
  });

  it("omits highlights when the field is absent", () => {
    const turn = turnFromDoc("d3", { kind: "assistant", userText: "Try this." }, false);
    expect(turn).toEqual({ id: "d3", sender: "assistant", text: "Try this." });
  });

  // The empty-string cases are the ones that discriminate: a missing field is rejected by a plain
  // `typeof === "string"` too, so without them a weaker guard passes this test. An empty id resolves
  // to nothing and an empty label renders a button with no words on it.
  it("drops malformed highlight entries", () => {
    const turn = turnFromDoc("d4", {
      kind: "assistant", userText: "hi",
      highlights: [
        { tileId: "t1", objectId: "n1", label: "ok" },
        { tileId: "t2" },
        { tileId: "t3", objectId: "", label: "empty object id" },
        { tileId: "t4", objectId: "n4", label: "" },
        { tileId: "", objectId: "n5", label: "empty tile id" },
      ]
    }, false);
    expect(turn?.highlights).toEqual([{ tileId: "t1", objectId: "n1", label: "ok" }]);
  });

  it("reads the safety level, and leaves it off when absent or not a known level", () => {
    const doc = { kind: "assistant", userText: "Here it is." };
    expect(turnFromDoc("d7", { ...doc, safetyLevel: "critical" }, false)?.safetyLevel).toBe("critical");
    expect(turnFromDoc("d8", doc, false)).toEqual({ id: "d8", sender: "assistant", text: "Here it is." });
    expect(turnFromDoc("d9", { ...doc, safetyLevel: "fine" }, false)?.safetyLevel).toBeUndefined();
  });

  it("reads a resolved refusal notice back as its line", () => {
    const text = deliveryMessage("failed", "DEVELOPER_MISUSE_COOLDOWN");
    expect(turnFromDoc("d10", { kind: "delivery", text, resolved: true, resolution: "continued" }, false))
      .toMatchObject({ sender: "system", text: `${text} You chose to continue.` });
  });

  it("returns undefined for a silent assistant reply", () => {
    expect(turnFromDoc("d5", { kind: "assistant", userText: null }, false)).toBeUndefined();
  });

  it("returns undefined for an unknown kind", () => {
    expect(turnFromDoc("d6", { kind: "system" }, false)).toBeUndefined();
  });
});
