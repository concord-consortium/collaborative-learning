// Actual CLUE provider, Functions Learn client and Firestore drain, against a local stand-in that
// enforces Learn's one open session per student: the first question in one session closes the
// student's other one, and a closed session answers every later question 403 DEVELOPER_OPERATION_REFUSED.
import {createServer, Server} from "node:http";
import {AddressInfo} from "node:net";
import {initializeApp, deleteApp} from "firebase-admin/app";
import {getFirestore, Timestamp, FieldValue, QueryDocumentSnapshot} from "firebase-admin/firestore";
import {FlClientConfig} from "../src/chat/fl-client";
import {createFlProvider} from "../src/chat/fl-provider";
import {processAndDrain} from "../src/chat/drain";
import {reopenClosedSession} from "../src/chat/delivery-recovery";
import {createTurnPersistence} from "../src/chat/turn-persistence";
import {deliveryMessage, kNewSessionMessage, kPausedMessage, kPolicyBlockedMessage} from "../../shared/chat-delivery";
import auditRelease from "./learn-audit-release.json";

jest.setTimeout(30000);
const app = initializeApp({projectId: "demo-clue-learn"});
const db = getFirestore(app);
const target = {baseUrl: "https://learn.example.test", assignmentId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  mode: auditRelease.mode, compositionHash: auditRelease.compositionHash};
// The release Concord installs describes the student's document, so every conversation here has one.
const workspace = {documentId: "doc-1", revision: "r1", content: {rowOrder: ["row"],
  rowMap: {row: {id: "row", tiles: [{tileId: "tile-df"}]}},
  tileMap: {"tile-df": {id: "tile-df", content: {type: "Dataflow", program: {id: "p", connections: {}, nodes: {}}}}},
  sharedModelMap: {}}};
const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

type Release = {mode: string; compositionHash: string};
type Session = {id: string; status: "prepared" | "active" | "closed"; assignment: string; release: Release};
// The release ForeverLearning assigns to a new session. A session keeps the one it was set up with.
let served: Release;
let server: Server; let endpoint: string;
let sessions: Session[]; let setups: Map<string, Session>; let turns: Map<string, string | "released">;
let calls: {method: string; path: string; key: string; body: any; assignment: string}[];
let generations: number; let legacyCalls: number;
let statusDown: boolean; let refuseActive: boolean; let dropNextReply: boolean; let failNextTurn: boolean;
let refuseNextTurn: string | undefined; let closeTurns: number;
const cleanup: string[] = [];

beforeAll(async () => {
  server = createServer(async (req, res): Promise<void> => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const path = req.url!; const key = String(req.headers["idempotency-key"] ?? "");
    const assignment = String(req.headers["x-assignment-id"] ?? "");
    const body = raw ? JSON.parse(raw) : undefined;
    calls.push({method: req.method!, path, key, body, assignment});
    const json = (status: number, value: unknown): void => {
      res.writeHead(status, {"Content-Type": "application/json"}).end(JSON.stringify(value));
    };
    const refuse = (status: number, code: string): void =>
      json(status, {error: true, code, message: "refused", request_id: "r"});
    if (path.startsWith("/legacy/")) {
      legacyCalls++;
      res.writeHead(200, {"Content-Type": "text/event-stream"}).end(
        frame({type: "metadata", sessionId: "legacy-session"}) +
        frame({type: "content", part: "conversation", text: "Reply from the current tutor."}) +
        frame({type: "done", sessionId: "legacy-session", stopReason: "end_turn"}));
      return;
    }
    if (path.startsWith("/v1/session/status")) {
      if (statusDown) return refuse(503, "DEVELOPER_UNAVAILABLE");
      const found = sessions.find((s) => s.id === new URL(path, endpoint).searchParams.get("session_id"));
      return found ? json(200, {session: {session_id: found.id, status: found.status}}) :
        refuse(403, "DEVELOPER_OPERATION_REFUSED");
    }
    if (path === "/v1/quest/sessions") {
      let session = setups.get(key);
      if (!session) {
        session = {id: `session-${sessions.length + 1}`, status: "prepared", assignment, release: {...served}};
        sessions.push(session); setups.set(key, session);
      }
      return json(200, {schema: "fl.quest.session.v1", session_id: session.id, status: session.status,
        content_release: session.release.mode});
    }
    // As Learn does: an idempotency key it already knows is answered before the session is looked at.
    const id = path.endsWith("/end") ? path.split("/")[3] : body.session_id;
    const known = turns.get(key);
    if (known === "released") return refuse(409, "REQUEST_FAILED");
    if (!known && closeTurns > 0 && !path.endsWith("/end")) {
      closeTurns--;
      const session = sessions.find((s) => s.id === id);
      if (session) session.status = "closed";
      return refuse(403, "DEVELOPER_OPERATION_REFUSED");
    }
    if (!known && refuseNextTurn && !path.endsWith("/end")) {
      const code = refuseNextTurn; refuseNextTurn = undefined;
      return refuse(code === "REQUEST_FAILED" ? 409 : code === "DEVELOPER_MISUSE_COOLDOWN" ? 429 : 403, code);
    }
    if (!known) {
      const session = sessions.find((s) => s.id === id);
      if (!session || session.status === "closed" || refuseActive) return refuse(403, "DEVELOPER_OPERATION_REFUSED");
      const {release} = session;
      for (const other of sessions) if (other !== session && other.status === "active") other.status = "closed";
      const ended = path.endsWith("/end");
      session.status = ended ? "closed" : "active";
      if (failNextTurn) {
        failNextTurn = false; turns.set(key, "released");
        return refuse(503, "DEVELOPER_UNAVAILABLE");
      }
      generations++;
      turns.set(key, frame({type: "metadata", sessionId: id, request_id: key}) +
        frame({type: "content", part: "display", text: JSON.stringify({schema_version: "clue.response_packet.v3",
          learner_message: {text: `Reply ${generations} in ${id}.`}, directives: [],
          in_reply_to: ended ? null : {client_request_id: body.context.envelope.trace.request_id,
            document_id: body.context.workspace_state.document_id,
            revision: body.context.workspace_state.revision}})}) +
        frame({type: "safety_status", schema_version: 1, evaluated: true, level: "clear", response_action: "none",
          source: "governed_turn"}) +
        frame({type: "quest_receipt", receipt: {mode: release.mode, composition_hash: release.compositionHash,
          posture: "guided",
          turn_index: 0, team_dialog: false, repairs: [], validation_failures: []}}) +
        (ended ? frame({type: "session_ended", sessionId: id}) : "") +
        frame({type: "done", sessionId: id, stopReason: "end_turn", commercial: {request_id: key,
          listing: "learn", band: "private", rate_version: "r1", billable_units: 1, settlement: "settled",
          charge: {amount_micro_usd: 10000, currency: "USD"}}}));
    }
    if (dropNextReply) {
      dropNextReply = false; res.destroy(); return;
    }
    res.writeHead(200, {"Content-Type": "text/event-stream"}).end(turns.get(key));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  sessions = []; setups = new Map(); turns = new Map(); calls = []; generations = 0; legacyCalls = 0;
  statusDown = refuseActive = dropNextReply = failNextTurn = false; refuseNextTurn = undefined; closeTurns = 0;
  served = {mode: target.mode, compositionHash: target.compositionHash};
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const path of cleanup) await db.recursiveDelete(db.doc(path));
  await db.terminate(); await deleteApp(app);
});

let count = 0;
// One conversation is one document in one problem. Every conversation here is the same student's.
async function conversation(problemPath: string) {
  const owner = {uid: "synthetic", context_id: "class", problemPath};
  const parentRef = db.doc(`qa/synthetic/chatTutor/reopen-${Date.now()}-${++count}`);
  const messagesCol = parentRef.collection("messages");
  cleanup.push(parentRef.path);
  await parentRef.set({...owner, provider: "foreverlearning"});
  // newSessions is the runtime switch the trigger reads from settings/chatTutor.
  const ctx = (override: Partial<FlClientConfig> = {}, readDocument = async () => workspace,
    newSessions = async () => true) => ({parentRef, messagesCol,
    provider: createFlProvider({config: {baseUrl: "https://legacy.example.test", solutionId: "concordclue",
      apiKey: "synthetic-legacy", learnApiKey: "synthetic-learn", learn: target,
      fetchImpl: (url, init) => fetch(String(url).replace(target.baseUrl, endpoint)
        .replace("https://legacy.example.test", `${endpoint}/legacy`), init), ...override},
    catalogCommit: "a".repeat(40),
    protection: {classes: ["protected_threshold_value"], patternRefs: ["protected:synthetic"]},
    readDocument, learnNewSessions: newSessions, resolveUserId: () => "clue:synthetic/users/42"})});
  const ask = async (text: string, createdAt: Timestamp | number = Timestamp.now()) => {
    const ref = messagesCol.doc();
    await ref.set({...owner, kind: "user", text, createdAt,
      activityContext: {task_prompt: `Task of ${problemPath}`}});
    cleanup.push(createTurnPersistence(ref, (await ref.get()).data()!).ref.path);
    return ref;
  };
  const recover = async (action: string, override: Partial<FlClientConfig> = {}) => {
    const recoveryRef = messagesCol.doc();
    await recoveryRef.set({...owner, kind: "recovery", action, recoveryId: (await parentRef.get()).get("delivery").id,
      createdAt: FieldValue.serverTimestamp()});
    return processAndDrain({...ctx(override), recoveryRef});
  };
  const parent = async () => (await parentRef.get()).data()!;
  // What the student reads, in the order the panel shows it.
  const transcript = async () => (await messagesCol.orderBy("createdAt").get()).docs.map((d) => d.data())
    .filter((d) => d.kind !== "recovery" && !(d.kind === "delivery" && !d.resolved))
    .map((d) => `${d.kind}: ${d.text ?? d.userText}`);
  return {parentRef, ctx, ask, recover, parent, transcript};
}
const asked = (text: string) => calls.filter((call) => call.path === "/v1/chat" && call.body.prompt === text);
const setupCalls = () => calls.filter((call) => call.path === "/v1/quest/sessions");

// Ask in one problem, then in another. Learn has closed the first problem's session.
async function afterSwitching() {
  const first = await conversation("vibe/1/1"); const second = await conversation("vibe/1/2");
  await first.ask("First question"); await processAndDrain(first.ctx());
  await second.ask("Question elsewhere"); await processAndDrain(second.ctx());
  expect(sessions.map((s) => s.status)).toEqual(["closed", "active"]);
  expect((await first.parent()).flSessionId).toBe("session-1");
  return {first, second};
}

test("a student who returns to an earlier problem is answered in a new session, without doing anything", async () => {
  const {first, second} = await afterSwitching();
  await first.ask("I am back"); await processAndDrain(first.ctx());
  const parent = await first.parent();
  expect(parent).toMatchObject(
    {status: "idle", flSessionId: "session-3", flProtocol: "learn-v1", flLearnTarget: target, flTurn: 1});
  expect(parent.delivery).toBeUndefined();
  expect(await first.transcript()).toEqual(["user: First question", "assistant: Reply 1 in session-1.",
    `delivery: ${kNewSessionMessage}`, "user: I am back", "assistant: Reply 3 in session-3."]);
  // The refused request is never resent: the message travels once more, as a new request of the new session.
  const sent = asked("I am back");
  expect(sent.map((call) => call.body.session_id)).toEqual(["session-1", "session-3"]);
  expect(sent[0].key).not.toBe(sent[1].key);
  expect(sent[1].body.context.activity_context.task_prompt).toBe("Task of vibe/1/1");
  // The new session carries on normally, and the other problem gets the same treatment in turn.
  await first.ask("And then?"); await processAndDrain(first.ctx());
  expect((await first.parent()).flSessionId).toBe("session-3");
  await second.ask("Back here too"); await processAndDrain(second.ctx());
  expect((await second.parent()).flSessionId).toBe("session-4");
  expect(generations).toBe(5);
});

test("a numeric message time, which the rules allow, still reopens the session", async () => {
  const first = await conversation("vibe/1/1"); const second = await conversation("vibe/1/2");
  await first.ask("First question", 1000); await processAndDrain(first.ctx());
  await second.ask("Question elsewhere"); await processAndDrain(second.ctx());
  await first.ask("I am back", 2000); await processAndDrain(first.ctx());
  expect(await first.parent()).toMatchObject({status: "idle", flSessionId: "session-3"});
  const notice = (await first.parentRef.collection("messages").get()).docs
    .find((d) => d.id.startsWith("delivery-session-"))!;
  expect(notice.get("createdAt")).toBe(1999);
});

test("when the close cannot be confirmed the message waits for Retry, and Retry then answers it", async () => {
  const {first} = await afterSwitching(); statusDown = true;
  await first.ask("I am back");
  await expect(processAndDrain(first.ctx())).rejects.toThrow();
  expect(await first.parent()).toMatchObject({flSessionId: "session-1", delivery: {state: "retryable"}});
  expect(setupCalls()).toHaveLength(2);
  statusDown = false;
  await first.recover("retry");
  expect(await first.parent()).toMatchObject({status: "idle", flSessionId: "session-3"});
  expect(asked("I am back").map((call) => call.body.session_id)).toEqual(["session-1", "session-1", "session-3"]);
  expect(generations).toBe(3);
});

test("a refusal in a session that is still open never replaces the session", async () => {
  const first = await conversation("vibe/1/1");
  await first.ask("First question"); await processAndDrain(first.ctx());
  refuseActive = true; await first.ask("Second question");
  await expect(processAndDrain(first.ctx())).rejects.toThrow();
  expect(await first.parent()).toMatchObject({flSessionId: "session-1", delivery: {state: "retryable"}});
  expect(setupCalls()).toHaveLength(1);
});

test("a first reply lost before the session closed is recovered as it was, not asked again", async () => {
  const first = await conversation("vibe/1/1"); const second = await conversation("vibe/1/2");
  await first.ask("First question"); dropNextReply = true;
  await expect(processAndDrain(first.ctx())).rejects.toThrow();
  await second.ask("Question elsewhere"); await processAndDrain(second.ctx());
  expect(sessions.map((s) => s.status)).toEqual(["closed", "active"]);
  await first.recover("retry");
  expect(await first.parent()).toMatchObject({status: "idle", flSessionId: "session-1"});
  expect(generations).toBe(2);
  await first.ask("I am back"); await processAndDrain(first.ctx());
  expect((await first.parent()).flSessionId).toBe("session-3");
});

test("a turn Learn failed without charging ends on Retry, and Continue lets the student ask again", async () => {
  const first = await conversation("vibe/1/1");
  await first.ask("First question"); failNextTurn = true;
  await expect(processAndDrain(first.ctx())).rejects.toThrow();
  expect((await first.parent()).delivery.state).toBe("unknown");
  await expect(first.recover("retry")).rejects.toThrow();
  expect((await first.parent()).delivery).toMatchObject({state: "failed", code: "REQUEST_FAILED"});
  await first.recover("continue");
  await first.ask("Asking again"); await processAndDrain(first.ctx());
  expect(await first.parent()).toMatchObject({status: "idle"});
  expect((await first.transcript()).slice(-1)[0]).toMatch(/^assistant: Reply/);
});

test.each([
  ["DEVELOPER_POLICY_BLOCKED", kPolicyBlockedMessage], ["DEVELOPER_MISUSE_COOLDOWN", kPausedMessage],
  ["DEVELOPER_MISUSE_REVIEW_REQUIRED", kPausedMessage], ["REQUEST_FAILED", deliveryMessage("failed")],
])("a message refused with %s ends as failed with its line, and is never resent", async (code, line) => {
  const conv = await conversation("unit/1/1");
  refuseNextTurn = code;
  await conv.ask("Help me"); await processAndDrain(conv.ctx()).catch(() => undefined);
  expect((await conv.parent()).delivery).toMatchObject({state: "failed", code});
  const notice = await conv.parentRef.collection("messages").where("kind", "==", "delivery").get();
  expect(notice.docs.map((d) => d.get("text"))).toEqual([line]);
  const [refused] = asked("Help me");
  await conv.recover("continue");
  await conv.ask("Asking again"); await processAndDrain(conv.ctx());
  expect(calls.filter((call) => call.key === refused.key)).toHaveLength(1);
  const [next] = asked("Asking again");
  expect(next.key).not.toBe(refused.key);
  expect((await conv.transcript()).slice(-1)[0]).toMatch(/^assistant: Reply/);
});

test("a session closed again right after a reopen waits for Retry, which reopens once more", async () => {
  const conv = await conversation("unit/1/1");
  closeTurns = 2;
  await conv.ask("Hello"); await processAndDrain(conv.ctx()).catch(() => undefined);
  expect(setupCalls()).toHaveLength(2);
  expect((await conv.parent()).delivery).toMatchObject({state: "retryable", code: "FL_LEARN_SESSION_CLOSED"});
  await conv.recover("retry");
  // Retry replays the saved request exactly, setup included, before reopening under a new key.
  const keys = setupCalls().map((call) => call.key);
  expect(keys).toHaveLength(4);
  expect(keys[2]).toBe(keys[1]);
  expect(new Set(keys).size).toBe(3);
  expect(await conv.parent()).toMatchObject({status: "idle", flSessionId: "session-3"});
  expect((await conv.transcript()).slice(-1)[0]).toBe("assistant: Reply 1 in session-3.");
});

test("a saved request reopened after an earlier answer in the same drain is resent there, not handed off", async () => {
  const first = await conversation("vibe/1/1"); const second = await conversation("vibe/1/2");
  await first.ask("First question"); await processAndDrain(first.ctx());
  // The later question's request is saved, then refused while its session is still open.
  const later = Timestamp.now(); refuseActive = true;
  const saved = await first.ask("Saved question", later);
  await expect(processAndDrain(first.ctx())).rejects.toThrow();
  expect((await createTurnPersistence(saved, (await saved.get()).data()!).ref.get()).exists).toBe(true);
  refuseActive = false;
  // Another problem closes the session, and an earlier-timed question is queued ahead of the saved one.
  await second.ask("Question elsewhere"); await processAndDrain(second.ctx());
  await first.ask("Queued question", Timestamp.fromMillis(later.toMillis() - 10));
  const recoveryRef = first.parentRef.collection("messages").doc();
  await recoveryRef.set({uid: "synthetic", context_id: "class", problemPath: "vibe/1/1", kind: "recovery",
    action: "retry", recoveryId: (await first.parent()).delivery.id, createdAt: FieldValue.serverTimestamp()});
  await processAndDrain({...first.ctx(), recoveryRef, handOffLaterTurns: true});
  expect((await saved.get()).get("drainHandedOffAt")).toBeUndefined();
  const parent = await first.parent();
  expect(parent.status).toBe("idle"); expect(parent.delivery).toBeUndefined();
  expect((await first.transcript()).filter((line) => line.startsWith("assistant:"))).toHaveLength(3);
});

test("a new Learn turn with no credential saves nothing and waits on Retry, which answers once it is set", async () => {
  const conv = await conversation("unit/1/1");
  const ref = await conv.ask("Hello");
  await expect(processAndDrain(conv.ctx({learnApiKey: ""}))).rejects.toThrow();
  expect((await conv.parent()).delivery).toMatchObject({state: "retryable", code: "FL_NOT_DISPATCHED"});
  expect((await createTurnPersistence(ref, (await ref.get()).data()!).ref.get()).exists).toBe(false);
  expect(calls).toHaveLength(0);
  await conv.recover("retry");
  expect(await conv.parent()).toMatchObject({status: "idle", flSessionId: "session-1"});
  expect((await conv.parent()).delivery).toBeUndefined();
});

test("a reopen for a request another invocation has replaced leaves everything in place", async () => {
  const conv = await conversation("unit/1/1");
  const ref = await conv.ask("Question"); dropNextReply = true;
  await expect(processAndDrain(conv.ctx())).rejects.toThrow();
  const source = await ref.get() as QueryDocumentSnapshot;
  const reservation = createTurnPersistence(ref, source.data()).ref;
  const turnKey = JSON.parse((await reservation.get()).get("snapshotJson")).request.learn.turn.key;
  const before = await conv.parent();
  expect(await reopenClosedSession(conv.parentRef, source, `${turnKey}-other`)).toBe(false);
  expect((await reservation.get()).exists).toBe(true);
  expect(await conv.parent()).toEqual(before);
  expect((await conv.parentRef.collection("messages").doc(`delivery-session-${ref.id}`).get()).exists).toBe(false);
  expect(await reopenClosedSession(conv.parentRef, source, turnKey)).toBe(true);
  expect((await reservation.get()).exists).toBe(false);
});

test("a new session starts on the current release, not on the closed session's", async () => {
  const {first} = await afterSwitching();
  const current = {...target, assignmentId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"};
  const retained = [{baseUrl: target.baseUrl, assignmentId: target.assignmentId, apiKey: "retained-key"}];
  await first.ask("I am back"); await processAndDrain(first.ctx({learn: current, learnRetainedTargets: retained}));
  expect((await first.parent()).flLearnTarget).toEqual(current);
  expect(asked("I am back").map((call) => call.assignment)).toEqual([target.assignmentId, current.assignmentId]);
});

test("with new Learn sessions switched off, a closed conversation goes on with the current tutor", async () => {
  const {first} = await afterSwitching();
  await first.ask("I am back"); await processAndDrain(first.ctx({}, undefined, async () => false));
  const parent = await first.parent();
  expect(legacyCalls).toBe(1);
  expect(parent).toMatchObject({status: "idle", flSessionId: "legacy-session"});
  expect(parent.flProtocol).toBeUndefined(); expect(parent.flLearnTarget).toBeUndefined();
  expect(setupCalls()).toHaveLength(2);
});

test("an end request for a session Learn already closed ends the message and opens nothing", async () => {
  const {first} = await afterSwitching();
  await first.ask("/end");
  await expect(processAndDrain(first.ctx())).rejects.toThrow();
  expect((await first.parent()).delivery).toMatchObject({state: "failed", code: "FL_LEARN_SESSION_ALREADY_CLOSED"});
  expect(setupCalls()).toHaveLength(2);
  await first.recover("continue");
  await first.ask("One more question"); await processAndDrain(first.ctx());
  expect((await first.parent()).flSessionId).toBe("session-3");
});

test("an interruption between dropping the closed session and sending again leaves a message Retry can send",
  async () => {
    const {first} = await afterSwitching();
    await first.ask("I am back");
    let reads = 0;
    const interrupted = async () => {
      if (++reads > 1) throw new Error("interrupted");
      return workspace;
    };
    await expect(processAndDrain(first.ctx({}, interrupted))).rejects.toThrow();
    const parent = await first.parent();
    expect(parent.flSessionId).toBeUndefined();
    expect(parent.delivery).toMatchObject({state: "retryable", code: "FL_NOT_DISPATCHED"});
    await first.recover("retry");
    expect(await first.parent()).toMatchObject({status: "idle", flSessionId: "session-3"});
    expect(generations).toBe(3);
  });

test("following, a conversation keeps its release, and a new session takes the one served now", async () => {
  const follow = {learn: {baseUrl: target.baseUrl, assignmentId: target.assignmentId}};
  const first = await conversation("vibe/1/1"); const second = await conversation("vibe/1/2");
  await first.ask("First question"); await processAndDrain(first.ctx(follow));
  expect((await first.parent()).flLearnTarget).toEqual(target);
  served = {mode: "clue-learn-guided-v9-20261220", compositionHash: "d".repeat(64)};
  await first.ask("Still here"); await processAndDrain(first.ctx(follow));
  expect((await first.parent()).flLearnTarget).toEqual(target);
  await second.ask("Question elsewhere"); await processAndDrain(second.ctx(follow));
  expect((await second.parent()).flLearnTarget).toEqual({...follow.learn, ...served});
  // Learn closed the first problem's session, so its next question opens one on the release served now.
  await first.ask("I am back"); await processAndDrain(first.ctx(follow));
  expect(await first.parent()).toMatchObject({status: "idle", flSessionId: "session-3",
    flLearnTarget: {...follow.learn, ...served}});
  expect((await first.transcript()).slice(-2)).toEqual(["user: I am back", "assistant: Reply 4 in session-3."]);
});
