// The runtime switch for the Learn-based tutor, read from the Firestore emulator. Its own project,
// so it cannot touch another suite's settings document.
import {deleteApp, initializeApp} from "firebase-admin/app";
import {Firestore, getFirestore} from "firebase-admin/firestore";

import auditRelease from "../../shared/fl-packet/learn-audit-release.json";
import {FlChatArgs} from "../src/chat/fl-client";
import {createFlProvider} from "../src/chat/fl-provider";
import {chatTutorSettingsPath, learnNewSessionsEnabled} from "../src/chat/tutor-settings";

const app = initializeApp({projectId: "demo-clue-tutor-settings"}, "tutor-settings");
const db = getFirestore(app);
const settings = db.doc(chatTutorSettingsPath);

const target = {baseUrl: "https://learn.example.test", assignmentId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  mode: auditRelease.mode, compositionHash: auditRelease.compositionHash};

function routedProvider() {
  const chat = jest.fn(async (_config: unknown, request: FlChatArgs) => ({conversation: "Reply", display: "",
    complete: true, displayComplete: true, sessionId: request.sessionId ?? "session"}));
  const provider = createFlProvider({
    config: {baseUrl: "https://legacy.example.test", solutionId: "concordclue", apiKey: "legacy",
      learnApiKey: "learn", learn: target},
    catalogCommit: "a".repeat(40), protection: {classes: ["protected_threshold_value"], patternRefs: ["protected:p"]},
    readDocument: async () => undefined, resolveUserId: () => "clue:synthetic/users/42", newTraceId: () => "trace",
    chat, learnNewSessions: () => learnNewSessionsEnabled(db),
  });
  const routedToLearn = (call: number) => !!(chat.mock.calls[call] as unknown as [unknown, FlChatArgs])[1].learn;
  return {provider, routedToLearn};
}

afterEach(async () => {
  jest.restoreAllMocks();
  await settings.delete();
});
afterAll(async () => {
  await deleteApp(app);
});

describe("learnNewSessionsEnabled", () => {
  test("is on only when learnNewSessions is true", async () => {
    await settings.set({learnNewSessions: true});
    expect(await learnNewSessionsEnabled(db)).toBe(true);
  });

  test.each([["false", {learnNewSessions: false}], ["the string \"true\"", {learnNewSessions: "true"}],
    ["a missing field", {other: true}]])("is off for %s", async (_name, value) => {
    await settings.set(value);
    expect(await learnNewSessionsEnabled(db)).toBe(false);
  });

  test("is off when the document is missing", async () => {
    expect(await learnNewSessionsEnabled(db)).toBe(false);
  });

  test("is off, without throwing, when the read fails", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing = {doc: () => {
      throw new Error("unavailable");
    }} as unknown as Firestore;
    expect(await learnNewSessionsEnabled(failing)).toBe(false);
  });
});

describe("routing with the runtime switch", () => {
  test("flipping the document moves the next new conversation, with the same provider", async () => {
    const {provider, routedToLearn} = routedProvider();
    await settings.set({learnNewSessions: false});
    await provider.processTurn({}, {text: "first"});
    await settings.set({learnNewSessions: true});
    await provider.processTurn({}, {text: "second"});
    expect([routedToLearn(0), routedToLearn(1)]).toEqual([false, true]);
  });

  test("a pinned or legacy conversation routes without reading the document", async () => {
    await settings.set({learnNewSessions: false});
    const {provider, routedToLearn} = routedProvider();
    const read = jest.spyOn(db, "doc");
    await provider.processTurn({flProtocol: "learn-v1", flLearnTarget: target, flSessionId: "s1"}, {text: "pinned"});
    await provider.processTurn({flSessionId: "legacy"}, {text: "legacy"});
    expect(read).not.toHaveBeenCalled();
    expect([routedToLearn(0), routedToLearn(1)]).toEqual([true, false]);
  });
});
