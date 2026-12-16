import {ContextPacket} from "../../shared/fl-packet/packet";
import {parseNativeCluePacket} from "../../shared/fl-packet/learn-highlight-response";
import auditRelease from "../../shared/fl-packet/learn-audit-release.json";
import {flLearnChat, prepareLearnIntent} from "../src/chat/fl-learn-client";
import {createFlProvider} from "../src/chat/fl-provider";
const target = {baseUrl: "https://learn.example.test", assignmentId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  mode: auditRelease.mode, compositionHash: auditRelease.compositionHash};
const context = {schema_version: "clue.context_packet.v2", envelope: {trace: {request_id: "trace-t1"},
  client_capabilities: {directive_tiers: ["observe"]}}, workspace_state: {document_id: "doc", revision: "r1",
  tiles: [{tile_id: "tile", type: "Dataflow", content: {nodes: [{id: "node", type: "Demo Output"}]}}]}} as
  unknown as ContextPacket;
const model = () => ({schema_version: "clue.response_packet.v3",
  learner_message: {text: "Here is **Servo**.\n\nWhat do you notice?"},
  directives: [{directive_id: "h1", op: "highlight", target: {tile_id: "tile", node_id: "node"}, label: "Servo"}],
  in_reply_to: {client_request_id: "trace-t1", document_id: "doc", revision: "r1"}});
const args = {userId: "clue:learner-1", prompt: "Where is the servo?", context, sessionId: "learn-session"};
const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
function stream(packet = model(), complete = true, ended = false) {
  const text = JSON.stringify(packet);
  return event({type: "metadata", request_id: "native-request", sessionId: "learn-session"}) +
    event({type: "content", part: "display", text: text.slice(0, 25)}) +
    event({type: "content", part: "display", text: text.slice(25)}) +
    event({type: "safety_status", schema_version: 1, evaluated: true, level: "clear", response_action: "none",
      source: "governed_turn"}) +
    event({type: "quest_receipt", receipt: {mode: target.mode, posture: "guided",
      composition_hash: target.compositionHash,
      turn_index: 1, team_dialog: false, repairs: [], validation_failures: []}}) +
    (ended ? event({type: "session_ended", sessionId: "learn-session"}) : "") +
    (complete ? event({type: "done", sessionId: "learn-session", stopReason: "end_turn", commercial: {
      request_id: "native-request", listing: "learn", band: "private", rate_version: "r1", billable_units: 1,
      settlement: "settled", charge: {amount_micro_usd: 1, currency: "USD"}}}) : "");
}
const transport = (source = stream()) =>
  jest.fn(async () => new Response(source, {headers: {"content-type": "text/event-stream"}}));
test("native complete stream produces the exact reply and bound highlights without duplicated prose", async () => {
  const r = await flLearnChat("test", args, prepareLearnIntent(target, args), transport());
  expect(r.conversation).toBe(model().learner_message.text); expect(r.display).toBe("");
  expect(r.nativeHighlights).toEqual([
    {tileId: "tile", objectId: "node", label: "Servo", documentId: "doc", basisRevision: "r1"}]);
});

test.each([
  {mode: "clue-learn-other-20261201"}, {compositionHash: "b".repeat(64)},
])("a target other than the audit release %j is refused before any request", async (change) => {
  const fetcher = transport();
  expect(() => prepareLearnIntent({...target, ...change}, args)).toThrow("Unknown CLUE release pin");
  const intent = prepareLearnIntent(target, args);
  await expect(flLearnChat("test", args, {...intent, target: {...target, ...change}}, fetcher))
    .rejects.toThrow("Unknown CLUE release pin");
  expect(fetcher).not.toHaveBeenCalled();
});
test("native first-turn recovery reuses setup and turn identities plus the reserved target snapshot", async () => {
  const fresh = {...args, sessionId: undefined};
  const intent = prepareLearnIntent(target, fresh);
  const calls: {url: string; body: string; key: string}[] = [];
  let incomplete = true;
  const fetcher = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({url: String(url), body: String(init?.body), key: new Headers(init?.headers).get("Idempotency-Key")!});
    return String(url).endsWith("/quest/sessions") ? new Response(JSON.stringify({schema: "fl.quest.session.v1",
      session_id: "learn-session", status: "prepared", content_release: target.mode}),
    {headers: {"content-type": "application/json"}}) :
      new Response(stream(model(), !incomplete), {headers: {"content-type": "text/event-stream"}});
  });
  await expect(flLearnChat("test", fresh, intent, fetcher)).rejects.toMatchObject({state: "unknown"});
  incomplete = false;
  const now = structuredClone(fresh); now.context.workspace_state!.revision = "later";
  const r = await flLearnChat("test", now, JSON.parse(JSON.stringify(intent)), fetcher);
  expect(calls.slice(2)).toEqual(calls.slice(0, 2));
  expect(JSON.parse(calls[1].body).prompt).toBe(fresh.prompt);
  expect(r.nativeHighlights?.[0].basisRevision).toBe("r1");
});
test.each([
  (m: ReturnType<typeof model>) => {
    m.in_reply_to.client_request_id = "wrong";
  },
  (m: ReturnType<typeof model>) => {
    m.in_reply_to.document_id = "other";
  },
  (m: ReturnType<typeof model>) => {
    m.in_reply_to.revision = "different";
  },
  (m: ReturnType<typeof model>) => {
    m.directives[0].op = "construct";
  },
  (m: ReturnType<typeof model>) => {
    m.directives.push({...m.directives[0]});
  },
  (m: ReturnType<typeof model>) => {
    m.directives[0].label = " ";
  },
])("rejects invalid binding/targets rather than falling back to packet JSON or guessed prose", async (mutate) => {
  const m = model(); mutate(m);
  await expect(flLearnChat("test", args, prepareLearnIntent(target, args), transport(stream(m))))
    .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
});
test("incomplete native stream cannot produce a reply/highlight commit", async () => {
  await expect(flLearnChat("test", args, prepareLearnIntent(target, args), transport(stream(model(), false))))
    .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
});
test("empty directives are valid; without the declared capability the reply keeps no highlights", () => {
  expect(parseNativeCluePacket(JSON.stringify({...model(), directives: []}), context).highlights).toEqual([]);
  const disabled = structuredClone(context); disabled.envelope.client_capabilities.directive_tiers = [];
  expect(parseNativeCluePacket(JSON.stringify(model()), disabled))
    .toEqual({text: model().learner_message.text, highlights: []});
});
test.each([
  {tile_id: "tile", node_id: "unknown"}, {tile_id: "missing", node_id: "node"},
])("a highlight the sent snapshot cannot back (%j) is dropped and the reply kept", async (unbacked) => {
  const m = model();
  m.directives.unshift({directive_id: "h0", op: "highlight", target: unbacked, label: "Elsewhere"});
  const r = await flLearnChat("test", args, prepareLearnIntent(target, args), transport(stream(m)));
  expect(r.conversation).toBe(model().learner_message.text);
  expect(r.nativeHighlights).toEqual([
    {tileId: "tile", objectId: "node", label: "Servo", documentId: "doc", basisRevision: "r1"}]);
});
test("closeout uses null current-turn binding and preserves the stable end operation", async () => {
  const closing = {...args, prompt: "/end"}; const intent = prepareLearnIntent(target, closing);
  const packet = {...model(), directives: [], in_reply_to: null} as unknown as ReturnType<typeof model>;
  const r = await flLearnChat("test", closing, intent, transport(stream(packet, true, true)));
  expect(r.sessionEnded).toBe(true); expect(r.nativeHighlights).toEqual([]);
  expect(prepareLearnIntent(target, closing).turn).toEqual(intent.turn);
});
test("provider forwards verified native highlights into the existing durable turn result", async () => {
  const highlights = [{tileId: "tile", objectId: "node", label: "Servo", documentId: "doc", basisRevision: "r1"}];
  const chat = jest.fn(async () => ({conversation: "Reply", display: "", nativeHighlights: highlights,
    complete: true, displayComplete: true, sessionId: "learn-session"}));
  const provider = createFlProvider({config: {baseUrl: "https://legacy.example.test", solutionId: "concordclue",
    apiKey: "legacy", learnApiKey: "native", learn: target}, catalogCommit: "a".repeat(40),
  protection: {classes: ["protected_threshold_value"], patternRefs: ["protected:brain-1"]},
  readDocument: async () => undefined, resolveUserId: () => args.userId, newTraceId: () => "trace", chat,
  learnNewSessions: async () => true});
  expect((await provider.processTurn({}, {text: args.prompt})).highlights).toEqual(highlights);
});
