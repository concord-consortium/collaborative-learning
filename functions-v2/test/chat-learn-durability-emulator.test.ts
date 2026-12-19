// The real CLUE provider, HTTP client and Firestore drain, against a local stand-in for Learn.
import {createServer, Server} from "node:http";
import {AddressInfo} from "node:net";
import {initializeApp, deleteApp} from "firebase-admin/app";
import {getFirestore, Timestamp, FieldValue} from "firebase-admin/firestore";
import {FlClientConfig} from "../src/chat/fl-client";
import {createFlProvider} from "../src/chat/fl-provider";
import {processAndDrain} from "../src/chat/drain";
import {createTurnPersistence} from "../src/chat/turn-persistence";
import auditRelease from "../../shared/fl-packet/learn-audit-release.json";

jest.setTimeout(30000);
const app = initializeApp({projectId: "demo-clue-learn"});
const db = getFirestore(app);
const target = {baseUrl: "https://learn.example.test", assignmentId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  mode: auditRelease.mode, compositionHash: auditRelease.compositionHash};
const owner = {uid: "synthetic", context_id: "class", problemPath: "vibe/1/2"};
const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
let server: Server; let endpoint: string; let drop: boolean; let generations: number;
let stall: "setup" | "body" | undefined;
let calls: {path: string; key: string; body: string}[];
let replies: Map<string, {body: string; text: string; type: string}>;
const cleanup: string[] = [];
beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const key = String(req.headers["idempotency-key"]); const path = req.url!;
    calls.push({key, body, path});
    const operationId = path.endsWith("/end") ? JSON.parse(body).operation_id ?? "" : "";
    if (path.endsWith("/end") && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(operationId)) {
      res.writeHead(400).end(); return;
    }
    if (stall === "setup" && path.endsWith("/quest/sessions")) return;
    if (stall === "body" && path === "/v1/chat") {
      res.writeHead(200, {"Content-Type": "text/event-stream"});
      res.write(frame({type: "metadata", sessionId: "learn-session", request_id: key}));
      return; // real fetch must abort an unfinished response body at the aggregate deadline
    }
    if (stall === "body" && path.endsWith("/quest/sessions")) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    const prior = replies.get(key);
    if (prior && prior.body !== body) {
      res.writeHead(409).end(); return;
    }
    if (!prior) {
      const setup = path.endsWith("/quest/sessions"); const ended = path.endsWith("/end");
      if (!setup) generations++;
      const c = JSON.parse(body).context;
      const presentation = setup ? "" :
        frame({type: "content", part: "display", text: JSON.stringify({schema_version: "clue.response_packet.v3",
          learner_message: {text: "The complete teaching reply."},
          directives: ended ? [] : [{directive_id: "servo", op: "highlight", label: "Servo",
            target: {tile_id: "tile-df", node_id: "servo"}}],
          in_reply_to: ended ? null : {client_request_id: c.envelope.trace.request_id,
            document_id: c.workspace_state.document_id, revision: c.workspace_state.revision}})});
      const text = setup ? JSON.stringify({schema: "fl.quest.session.v1", session_id: "learn-session",
        status: "prepared", content_release: target.mode}) :
        frame({type: "metadata", sessionId: "learn-session", request_id: key}) +
        presentation +
        frame({type: "safety_status", schema_version: 1, evaluated: true, level: "clear", response_action: "none",
          source: "governed_turn"}) +
        frame({type: "quest_receipt", receipt: {mode: target.mode, composition_hash: target.compositionHash,
          posture: "guided",
          turn_index: generations - 1, team_dialog: false, repairs: [], validation_failures: []}}) +
        (ended ? frame({type: "session_ended", sessionId: "learn-session"}) : "") +
        frame({type: "done", sessionId: "learn-session", stopReason: "end_turn", commercial: {request_id: key,
          listing: "learn", band: "private", rate_version: "r1", billable_units: 1, settlement: "settled",
          charge: {amount_micro_usd: 50000, currency: "USD"}}});
      replies.set(key, {body, text, type: setup ? "application/json" : "text/event-stream"});
    }
    if (drop && path === "/v1/chat") {
      drop = false; res.destroy(); return;
    }
    res.writeHead(200, {"Content-Type": replies.get(key)!.type}).end(replies.get(key)!.text);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  calls = []; replies = new Map(); generations = 0; drop = false; stall = undefined;
  target.mode = auditRelease.mode;
  target.compositionHash = auditRelease.compositionHash;
});
afterEach(() => server.closeAllConnections());
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const path of cleanup) await db.recursiveDelete(db.doc(path));
  await db.terminate(); await deleteApp(app);
});
async function fixture(prompt = "Where is the bulb?") {
  const parentRef = db.doc(`qa/synthetic/chatTutor/learn-${Date.now()}`);
  const messagesCol = parentRef.collection("messages");
  await parentRef.set({...owner, provider: "foreverlearning"});
  const source = messagesCol.doc("first");
  await source.set({...owner, kind: "user", text: prompt, createdAt: Timestamp.now(),
    activityContext: {task_prompt: "Investigate the bulb."}});
  // newSessions is the runtime switch the trigger reads from settings/chatTutor.
  const freshProvider = (override: Partial<FlClientConfig> = {}, newSessions = async () => true) => createFlProvider({
    config: {baseUrl: "https://legacy.example.test", solutionId: "concordclue",
      apiKey: "synthetic-legacy", learnApiKey: "synthetic-learn", learn: target,
      fetchImpl: (url, init) => fetch(String(url).replace(target.baseUrl, endpoint), init), ...override},
    catalogCommit: "a".repeat(40),
    protection: {classes: ["protected_threshold_value"], patternRefs: ["protected:synthetic"]},
    learnNewSessions: newSessions,
    readDocument: async () => ({documentId: "doc-1", revision: "r1", content: {
      rowOrder: ["row"], rowMap: {row: {id: "row", tiles: [{tileId: "tile-df"}]}},
      tileMap: {"tile-df": {id: "tile-df", content: {type: "Dataflow", program: {id: "p", connections: {},
        nodes: {servo: {id: "servo",
          data: {type: "Demo Output", orderedDisplayName: "Servo", outputType: "Servo"}}}}}}},
      sharedModelMap: {}}}), resolveUserId: () => "clue:synthetic/users/42"});
  const ctx = (override: Partial<FlClientConfig> = {}, newSessions?: () => Promise<boolean>) =>
    ({parentRef, messagesCol, provider: freshProvider(override, newSessions)});
  const retry = async (action = "retry", override: Partial<FlClientConfig> = {},
    newSessions?: () => Promise<boolean>) => {
    const recoveryRef = messagesCol.doc();
    await recoveryRef.set({...owner, kind: "recovery", action, recoveryId: (await parentRef.get()).get("delivery").id,
      createdAt: FieldValue.serverTimestamp()});
    return {...ctx(override, newSessions), recoveryRef};
  };
  const pending = createTurnPersistence(source, (await source.get()).data()!);
  cleanup.push(parentRef.path, pending.ref.path);
  return {parentRef, source, messagesCol, ctx, retry, pending};
}

test("opening disconnect, cold recovery, current-task continuation and confirmed closeout survive the actual drain",
  async () => {
    const f = await fixture(); drop = true;
    await expect(processAndDrain(f.ctx())).rejects.toThrow();
    expect(generations).toBe(1);
    expect((await f.pending.ref.get()).exists).toBe(true);
    expect((await f.messagesCol.where("kind", "==", "assistant").get()).size).toBe(0);
    const original = calls.slice();
    await processAndDrain(await f.retry());
    expect(calls.slice(2)).toEqual(original);
    expect(generations).toBe(1);
    expect((await f.pending.ref.get()).exists).toBe(false);
    expect((await f.parentRef.get()).data())
      .toMatchObject({flProtocol: "learn-v1", flSessionId: "learn-session", flLearnTarget: target});
    const assistant = (await f.messagesCol.where("kind", "==", "assistant").get()).docs[0];
    expect(assistant.get("userText")).toBe("The complete teaching reply.");
    expect(assistant.get("highlights")).toEqual([{tileId: "tile-df", objectId: "servo", label: "Servo",
      documentId: "doc-1", basisRevision: "r1"}]);
    await processAndDrain(f.ctx());
    expect(generations).toBe(1);
    await f.messagesCol.add({...owner, kind: "user", text: "And this one?",
      activityContext: {task_prompt: "Investigate the fan."}, createdAt: FieldValue.serverTimestamp()});
    await processAndDrain(f.ctx());
    expect(JSON.parse(calls[calls.length - 1].body).context.activity_context.task_prompt).toBe("Investigate the fan.");
    // One setup plus its exact replay.
    expect(calls.filter((call) => call.path.endsWith("/quest/sessions"))).toHaveLength(2);
    await f.messagesCol.add({...owner, kind: "user", text: "/end", createdAt: FieldValue.serverTimestamp()});
    await processAndDrain(f.ctx());
    expect(calls[calls.length - 1].path).toBe("/v1/sessions/learn-session/end");
    expect(generations).toBe(3);
    expect((await f.parentRef.get()).get("delivery.state")).toBe("closed");
  });


test("first-message end persists a failure receipt and Continue unblocks the next actual question", async () => {
  const f = await fixture("/end");
  await expect(processAndDrain(f.ctx())).rejects.toThrow();
  expect(calls).toHaveLength(0);
  expect((await f.parentRef.get()).get("delivery.state")).toBe("failed");
  expect((await f.pending.ref.get()).exists).toBe(true);
  await processAndDrain(await f.retry("continue"));
  expect((await f.pending.ref.get()).exists).toBe(false);
  await f.messagesCol.add({...owner, kind: "user", text: "Now help me", createdAt: FieldValue.serverTimestamp()});
  await processAndDrain(f.ctx());
  expect(JSON.parse(calls[1].body).prompt).toBe("Now help me");
  expect((await f.parentRef.get()).get("flSessionId")).toBe("learn-session");
});

test("pending opening and pinned continuation survive disabling new starts and changing defaults", async () => {
  const f = await fixture(); drop = true;
  await expect(processAndDrain(f.ctx())).rejects.toThrow();
  const original = calls.slice();
  const retained = {learn: undefined, learnApiKey: undefined,
    learnRetainedTargets: [{baseUrl: target.baseUrl, assignmentId: target.assignmentId, apiKey: "retained-key"}]};
  const off = async () => false;
  await processAndDrain(await f.retry("retry", retained, off));
  expect(calls.slice(2)).toEqual(original);
  expect(generations).toBe(1);
  await f.messagesCol.add({...owner, kind: "user", text: "Continue please", createdAt: FieldValue.serverTimestamp()});
  await processAndDrain(f.ctx(retained, off));
  expect((await f.parentRef.get()).get("flLearnTarget")).toEqual(target);
  expect(calls[calls.length - 1].path).toBe("/v1/chat");
});

test("new conversation after confirmed close removes the old Learn protocol and target pins", async () => {
  const f = await fixture();
  await processAndDrain(f.ctx());
  await f.messagesCol.add({...owner, kind: "user", text: "/end", createdAt: FieldValue.serverTimestamp()});
  await processAndDrain(f.ctx());
  await processAndDrain(await f.retry("new_session"));
  const parent = (await f.parentRef.get()).data()!;
  expect(parent.flSessionId).toBeUndefined();
  expect(parent.flProtocol).toBeUndefined();
  expect(parent.flLearnTarget).toBeUndefined();
  expect(calls).toHaveLength(3);
});


test.each(["setup", "body"] as const)("invocation budget cancels a stalled %s and persists recoverable delivery",
  async (stage) => {
    const f = await fixture(); stall = stage;
    const started = Date.now();
    await expect(processAndDrain(f.ctx({deadlineAt: started + 5500}))).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(15000);
    expect((await f.parentRef.get()).get("delivery.state")).toBe("unknown");
    expect((await f.pending.ref.get()).exists).toBe(true);
    expect(calls.map((call) => call.path)).toEqual(stage === "setup" ? ["/v1/quest/sessions"] :
      ["/v1/quest/sessions", "/v1/chat"]);
    server.closeAllConnections();
  });
