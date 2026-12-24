// chatTutorOnWrite against the Firestore emulator and a loopback ForeverLearning endpoint: which
// writes start a turn or a recovery, which may create a conversation, which tutor a new one starts
// on, and how a recorded failure leaves the parent. No model calls.
import {createServer, Server} from "node:http";
import {AddressInfo} from "node:net";
import {DocumentSnapshot, Timestamp} from "firebase-admin/firestore";
import {Change} from "firebase-functions/v1";
import * as admin from "firebase-admin";
import {clearFirestoreData} from "firebase-functions-test/lib/providers/firestore";
import {ownedConversationId} from "../../shared/chat-ownership";
import auditRelease from "./learn-audit-release.json";
import {kLearnNetworkBudgetMs} from "../../shared/chat-delivery";
import {chatTutorSettingsPath} from "../src/chat/tutor-settings";
import {createTurnPersistence} from "../src/chat/turn-persistence";
import {STALE_LOCK_MS} from "../src/chat/drain";
import {initialize, projectConfig} from "./initialize";

jest.mock("firebase-functions/logger");

const {fft, cleanup} = initialize();

const owner = {uid: "202", context_id: "class", problemPath: "vibe/1/2"};
const conversationId = ownedConversationId("202", "class", "network_doc");
const parentPath = `authed/test/chatTutor/${conversationId}`;
let server: Server;
let calls: string[];
let failStatus: number;
// Learn calls are answered here with a 500: only which endpoint a turn reaches, and with what key.
const learnBase = "https://learn.example.test";
let learnCalls: {url: string; authorization: string | null}[];
let registered: {timeoutSeconds: number; secretEnvironmentVariables: {key: string}[]};
let wrapped: (change: Change<DocumentSnapshot>, context: {params: Record<string, string>}) => Promise<unknown>;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push(JSON.parse(body).prompt);
    if (failStatus) {
      res.writeHead(failStatus).end(); return;
    }
    res.writeHead(200, {"Content-Type": "text/event-stream"}).end([
      {type: "metadata", sessionId: "session"},
      {type: "content", part: "conversation", text: "Synthetic reply."},
      {type: "done", sessionId: "session", stopReason: "end_turn"},
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    FL_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    FL_SOLUTION_ID: "concordclue", FL_CATALOG_COMMIT: "a".repeat(40), FL_CONCORDCLUE_API_KEY: "synthetic",
    FL_PROTECTION_CLASSES: "protected_threshold_value", FL_PROTECTION_PATTERN_REFS: "protected:synthetic",
    OPENAI_TUTOR_API_KEY: "unused", OPENAI_MODEL: "unused",
    FL_LEARN_BASE_URL: learnBase, FL_LEARN_ASSIGNMENT_ID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    FL_LEARN_MODE: auditRelease.mode, FL_LEARN_COMPOSITION_HASH: auditRelease.compositionHash,
    FL_LEARN_API_KEY: "synthetic-learn", FL_LEARN_RETAINED_CREDENTIALS: "[]",
  });
  const realFetch = globalThis.fetch;
  jest.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (!url.startsWith(learnBase)) return realFetch(input, init);
    learnCalls.push({url, authorization: new Headers(init?.headers).get("authorization")});
    return new Response("", {status: 500});
  });
  const {chatTutorOnWrite} = await import("../src/chat-tutor");
  registered = (chatTutorOnWrite as unknown as {__endpoint: typeof registered}).__endpoint;
  wrapped = fft.wrap(chatTutorOnWrite) as typeof wrapped;
});
beforeEach(async () => {
  calls = []; failStatus = 0; learnCalls = [];
  await clearFirestoreData(projectConfig);
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await cleanup();
});

const db = () => admin.firestore();
const parent = () => db().doc(parentPath);
const userMessage = (text = "Help", at = 1) => ({...owner, kind: "user", provider: "foreverlearning", text,
  createdAt: Timestamp.fromMillis(at)});
const snapshot = (path: string, data: object) =>
  fft.firestore.makeDocumentSnapshot(data, path, {firebaseApp: admin.app()});

// Writes the doc, then delivers the write event the trigger would see for it.
async function deliver(id: string, after: object, before: object = {}) {
  const path = `${parentPath}/messages/${id}`;
  await db().doc(path).set(after);
  return wrapped(fft.makeChange(snapshot(path, before), snapshot(path, after)),
    {params: {root: "authed", rootId: "test", conversationId, messageId: id}});
}

// A conversation whose message "m1" failed before anything reached FL, so a retry may run.
async function seedRetryableFailure() {
  await parent().set({...owner, provider: "foreverlearning", status: "error",
    delivery: {id: "receipt", messageId: "m1", state: "retryable", code: "FL_NOT_DISPATCHED"}});
  await parent().collection("messages").doc("m1").set(userMessage("Saved question"));
}
const recoveryControl = () => ({...owner, kind: "recovery", provider: "foreverlearning", action: "retry",
  recoveryId: "receipt", createdAt: Timestamp.fromMillis(2)});

it("lets a learner's first message create the conversation and answers it", async () => {
  await deliver("m1", userMessage());
  expect((await parent().get()).get("uid")).toBe("202");
  expect(calls).toEqual(["Help"]);
});

it("starts a new conversation on Learn only while settings/chatTutor turns it on", async () => {
  await db().doc(chatTutorSettingsPath).set({learnNewSessions: true});
  await expect(deliver("m1", userMessage())).rejects.toThrow();
  expect(learnCalls).toEqual([{url: `${learnBase}/v1/quest/sessions`, authorization: "Bearer synthetic-learn"}]);
  expect(calls).toHaveLength(0);
  await clearFirestoreData(projectConfig);
  await db().doc(chatTutorSettingsPath).set({learnNewSessions: false});
  await deliver("m1", userMessage());
  expect(calls).toEqual(["Help"]);
  expect(learnCalls).toHaveLength(1);
});

it("with FL_LEARN_MODE and FL_LEARN_COMPOSITION_HASH empty, a new conversation still reaches Learn", async () => {
  const pinned = {mode: process.env.FL_LEARN_MODE, hash: process.env.FL_LEARN_COMPOSITION_HASH};
  Object.assign(process.env, {FL_LEARN_MODE: "", FL_LEARN_COMPOSITION_HASH: ""});
  try {
    await db().doc(chatTutorSettingsPath).set({learnNewSessions: true});
    await expect(deliver("m1", userMessage())).rejects.toThrow();
    expect(learnCalls).toEqual([{url: `${learnBase}/v1/quest/sessions`, authorization: "Bearer synthetic-learn"}]);
    const saved = (await db().collection("chatTutorPendingRequests").get()).docs.map((doc) => doc.data());
    expect(saved).toHaveLength(1);
    expect(JSON.parse(saved[0].snapshotJson).request.learn.target)
      .toEqual({baseUrl: learnBase, assignmentId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"});
  } finally {
    Object.assign(process.env, {FL_LEARN_MODE: pinned.mode, FL_LEARN_COMPOSITION_HASH: pinned.hash});
  }
});

it("measures the Learn budget from when the trigger fired, so a late turn is not sent", async () => {
  await db().doc(chatTutorSettingsPath).set({learnNewSessions: true});
  const path = `${parentPath}/messages/m1`;
  await db().doc(path).set(userMessage());
  // The trigger reads the clock first, so this is when it fired: 116 s of the 120 s budget are gone.
  jest.spyOn(Date, "now").mockReturnValueOnce(Date.now() - (kLearnNetworkBudgetMs - 4000));
  await expect(wrapped(fft.makeChange(snapshot(path, {}), snapshot(path, userMessage())),
    {params: {root: "authed", rootId: "test", conversationId, messageId: "m1"}})).rejects.toThrow();
  expect(learnCalls).toHaveLength(0);
  expect((await parent().get()).get("delivery")).toMatchObject({state: "retryable",
    code: "FL_INVOCATION_BUDGET_EXHAUSTED"});
});

it("answers one queued message per invocation and hands the next to that message's own trigger", async () => {
  const second = userMessage("Second", 2);
  await parent().collection("messages").doc("m2").set(second);
  await deliver("m1", userMessage("First", 1));
  expect(calls).toEqual(["First"]);
  expect((await parent().get()).get("status")).toBe("idle");
  const handedOff = (await parent().collection("messages").doc("m2").get()).data()!;
  expect(handedOff.drainHandedOffAt).toBeInstanceOf(Timestamp);
  await deliver("m2", handedOff, second);
  expect(calls).toEqual(["First", "Second"]);
  expect((await parent().get()).get("lastProcessedMessageId")).toBe("m2");
});

it("does not touch a queued message that is already reserved, and drains it in the same invocation", async () => {
  const second = userMessage("Second", 2);
  const secondRef = parent().collection("messages").doc("m2");
  await secondRef.set(second);
  await createTurnPersistence(secondRef, second).ref.set({version: 1, placeholder: true});
  await expect(deliver("m1", userMessage("First", 1))).rejects.toThrow();
  expect(calls).toEqual(["First"]);
  expect((await secondRef.get()).get("drainHandedOffAt")).toBeUndefined();
  expect((await parent().get()).get("delivery")).toMatchObject({messageId: "m2"});
});

it("rejects a queued message from another owner instead of handing it off, then hands off the next", async () => {
  const foreign = {...userMessage("Not mine", 2), uid: "303"};
  await parent().collection("messages").doc("m2").set(foreign);
  await parent().collection("messages").doc("m3").set(userMessage("Third", 3));
  await deliver("m1", userMessage("First", 1));
  expect(calls).toEqual(["First"]);
  const rejected = (await parent().collection("messages").doc("m2").get()).data()!;
  expect(rejected).toMatchObject({rejectionCode: "CHAT_OWNER_MISMATCH"});
  expect(rejected.drainHandedOffAt).toBeUndefined();
  expect((await parent().collection("messages").doc("m3").get()).get("drainHandedOffAt")).toBeInstanceOf(Timestamp);
});

it("declares the Learn secrets, outlasts the Learn network budget and is outlasted by the stale lock", () => {
  expect(registered.secretEnvironmentVariables.map((secret) => secret.key))
    .toEqual(expect.arrayContaining(["FL_LEARN_API_KEY", "FL_LEARN_RETAINED_CREDENTIALS"]));
  expect(registered.timeoutSeconds * 1000).toBeGreaterThan(kLearnNetworkBudgetMs);
  expect(STALE_LOCK_MS).toBeGreaterThan(registered.timeoutSeconds * 1000);
});

it("does not let a recovery control create a missing conversation", async () => {
  await deliver("control", recoveryControl());
  expect((await parent().get()).exists).toBe(false);
  expect(calls).toHaveLength(0);
});

it("ignores a write of any other kind, even with a message waiting", async () => {
  await parent().set({...owner, provider: "foreverlearning", status: "idle"});
  await parent().collection("messages").doc("m1").set(userMessage("Waiting"));
  await deliver("a1", {...owner, kind: "assistant", userText: "Reply", createdAt: Timestamp.fromMillis(2)});
  expect(calls).toHaveLength(0);
});

it("routes a new recovery control to recovery and retries the saved message", async () => {
  await seedRetryableFailure();
  await deliver("control", recoveryControl());
  expect(calls).toEqual(["Saved question"]);
  expect((await parent().get()).get("delivery")).toBeUndefined();
  expect((await parent().collection("messages").doc("control").get()).get("disposition")).toBe("accepted");
});

it("ignores a later write to a recovery control that already existed", async () => {
  await seedRetryableFailure();
  await deliver("control", recoveryControl(), recoveryControl());
  expect(calls).toHaveLength(0);
  expect((await parent().get()).get("delivery.id")).toBe("receipt");
});

it("rethrows a recorded delivery failure without writing status \"error\" over it", async () => {
  failStatus = 429;
  await expect(deliver("m1", userMessage())).rejects.toThrow("429");
  const data = (await parent().get()).data()!;
  expect(data.delivery).toMatchObject({state: "retryable", code: "HTTP_429"});
  expect(data.error).toBeUndefined();
});
