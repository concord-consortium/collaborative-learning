import {ContextPacket} from "../../shared/fl-packet/packet";
import {kLearnCluePacketContract, parseLearnCluePacket} from "../../shared/fl-packet/learn-highlight-response";
import auditRelease from "./learn-audit-release.json";
import {flLearnChat, prepareLearnIntent} from "../src/chat/fl-learn-client";
import {createFlProvider} from "../src/chat/fl-provider";
import {FlChatArgs} from "../src/chat/fl-client";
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
  return event({type: "metadata", request_id: "learn-request", sessionId: "learn-session"}) +
    event({type: "content", part: "display", text: text.slice(0, 25)}) +
    event({type: "content", part: "display", text: text.slice(25)}) +
    event({type: "safety_status", schema_version: 1, evaluated: true, level: "clear", response_action: "none",
      source: "governed_turn"}) +
    event({type: "quest_receipt", receipt: {mode: target.mode, posture: "guided",
      composition_hash: target.compositionHash,
      turn_index: 1, team_dialog: false, repairs: [], validation_failures: []}}) +
    (ended ? event({type: "session_ended", sessionId: "learn-session"}) : "") +
    (complete ? event({type: "done", sessionId: "learn-session", stopReason: "end_turn", commercial: {
      request_id: "learn-request", listing: "learn", band: "private", rate_version: "r1", billable_units: 1,
      settlement: "settled", charge: {amount_micro_usd: 1, currency: "USD"}}}) : "");
}
const transport = (source = stream()) =>
  jest.fn(async () => new Response(source, {headers: {"content-type": "text/event-stream"}}));
test("Learn complete stream produces the exact reply and bound highlights without duplicated prose", async () => {
  const r = await flLearnChat("test", args, prepareLearnIntent(target, args), transport());
  expect(r.conversation).toBe(model().learner_message.text); expect(r.display).toBe("");
  expect(r.learnHighlights).toEqual([
    {tileId: "tile", objectId: "node", label: "Servo", documentId: "doc", basisRevision: "r1"}]);
});

test.each([
  {mode: "quest-learn-guided"}, {mode: [target.mode] as unknown as string}, {compositionHash: "not-a-hash"},
])("a target outside CLUE's family, or with a malformed hash, %j is refused before any request", async (change) => {
  const fetcher = transport();
  expect(() => prepareLearnIntent({...target, ...change}, args)).toThrow("Unknown CLUE release pin");
  const intent = prepareLearnIntent(target, args);
  await expect(flLearnChat("test", args, {...intent, target: {...target, ...change}}, fetcher))
    .rejects.toThrow("Unknown CLUE release pin");
  expect(fetcher).not.toHaveBeenCalled();
});
test.each([
  {mode: "clue-learn-other-20261201"}, {compositionHash: "b".repeat(64)},
])("a CLUE release pin %j is sent, and refused when the receipt names another", async (change) => {
  const pin = {...target, ...change};
  await expect(flLearnChat("test", args, prepareLearnIntent(pin, args), transport()))
    .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
});
test("Learn first-turn recovery reuses setup and turn identities plus the reserved target snapshot", async () => {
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
  expect(r.learnHighlights?.[0].basisRevision).toBe("r1");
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
    m.learner_message.text = " ";
  },
  (m: ReturnType<typeof model>) => {
    (m as {directives: unknown}).directives = {};
  },
])("rejects an invalid binding or envelope rather than falling back to packet JSON or guessed prose",
  async (mutate) => {
    const m = model(); mutate(m);
    await expect(flLearnChat("test", args, prepareLearnIntent(target, args), transport(stream(m))))
      .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
  });
test("incomplete Learn stream cannot produce a reply/highlight commit", async () => {
  await expect(flLearnChat("test", args, prepareLearnIntent(target, args), transport(stream(model(), false))))
    .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
});
test("empty directives are valid; without the declared capability the reply keeps no highlights", () => {
  expect(parseLearnCluePacket(JSON.stringify({...model(), directives: []}), context).highlights).toEqual([]);
  const disabled = structuredClone(context); disabled.envelope.client_capabilities.directive_tiers = [];
  expect(parseLearnCluePacket(JSON.stringify(model()), disabled))
    .toEqual({text: model().learner_message.text, highlights: []});
});
test.each([
  {tile_id: "tile", node_id: "unknown"}, {tile_id: "missing", node_id: "node"},
])("a highlight the sent snapshot cannot back (%j) is dropped and the reply kept", async (unbacked) => {
  const m = model();
  m.directives.unshift({directive_id: "h0", op: "highlight", target: unbacked, label: "Elsewhere"});
  const r = await flLearnChat("test", args, prepareLearnIntent(target, args), transport(stream(m)));
  expect(r.conversation).toBe(model().learner_message.text);
  expect(r.learnHighlights).toEqual([
    {tileId: "tile", objectId: "node", label: "Servo", documentId: "doc", basisRevision: "r1"}]);
});
const bad = (change: object) => ({directive_id: "bad", op: "highlight", target: {tile_id: "tile", node_id: "node"},
  label: "Bad", ...change});
test.each([
  ["a non-highlight op", bad({op: "construct"})],
  ["a blank label", bad({label: " "})],
  ["a label over 300 characters", bad({label: "x".repeat(301)})],
  ["a target of the wrong shape", bad({target: {tile_id: "tile"}})],
  ["an extra field", bad({extra: true})],
  ["a repeated directive id", bad({directive_id: "h1", label: "Again"})],
])("a directive with %s is dropped and the reply kept", async (_name, directive) => {
  const m = model(); (m.directives as unknown[]).push(directive);
  const r = await flLearnChat("test", args, prepareLearnIntent(target, args), transport(stream(m)));
  expect(r.conversation).toBe(model().learner_message.text);
  expect(r.learnHighlights).toEqual([
    {tileId: "tile", objectId: "node", label: "Servo", documentId: "doc", basisRevision: "r1"}]);
});
test("a second directive at the same object adds no second highlight", () => {
  const m = model();
  m.directives.push({...model().directives[0], directive_id: "h2", label: "Servo again"});
  expect(parseLearnCluePacket(JSON.stringify(m), context).highlights.map((h) => h.label)).toEqual(["Servo"]);
});
test("only the first 16 directives are read and the reply is kept", () => {
  const m = model();
  m.directives = Array.from({length: 16},
    (_, i) => ({...model().directives[0], directive_id: `x${i}`, op: "construct"}));
  m.directives.push(model().directives[0]);
  const r = parseLearnCluePacket(JSON.stringify(m), context);
  expect(r.text).toBe(model().learner_message.text);
  expect(r.highlights).toEqual([]);
  m.directives.shift();
  expect(parseLearnCluePacket(JSON.stringify(m), context).highlights.map((h) => h.label)).toEqual(["Servo"]);
});
test("directives on a closeout reply are dropped and the reply kept", () => {
  const packet = {...model(), in_reply_to: null};
  expect(parseLearnCluePacket(JSON.stringify(packet), null))
    .toEqual({text: model().learner_message.text, highlights: []});
});
test("closeout uses null current-turn binding and preserves the stable end operation", async () => {
  const closing = {...args, prompt: "/end"}; const intent = prepareLearnIntent(target, closing);
  const packet = {...model(), directives: [], in_reply_to: null} as unknown as ReturnType<typeof model>;
  const r = await flLearnChat("test", closing, intent, transport(stream(packet, true, true)));
  expect(r.sessionEnded).toBe(true); expect(r.learnHighlights).toEqual([]);
  expect(prepareLearnIntent(target, closing).turn).toEqual(intent.turn);
});
test("provider forwards verified Learn highlights into the durable turn result", async () => {
  const highlights = [{tileId: "tile", objectId: "node", label: "Servo", documentId: "doc", basisRevision: "r1"}];
  const chat = jest.fn(async () => ({conversation: "Reply", display: "", learnHighlights: highlights,
    complete: true, displayComplete: true, sessionId: "learn-session"}));
  const provider = createFlProvider({config: {baseUrl: "https://legacy.example.test", solutionId: "concordclue",
    apiKey: "legacy", learnApiKey: "learn", learn: target}, catalogCommit: "a".repeat(40),
  protection: {classes: ["protected_threshold_value"], patternRefs: ["protected:brain-1"]},
  readDocument: async () => undefined, resolveUserId: () => args.userId, newTraceId: () => "trace", chat,
  learnNewSessions: async () => true});
  expect((await provider.processTurn({}, {text: args.prompt})).highlights).toEqual(highlights);
});
test("provider passes a Learn reply released early, and any raise, to the drain", async () => {
  const highlights = [{tileId: "tile", objectId: "node", label: "Servo", documentId: "doc", basisRevision: "r1"}];
  const chat = jest.fn(async (_config: unknown, request: FlChatArgs) => {
    await request.onRelease!({text: "Reply", highlights, safetyLevel: "watch"});
    await request.onRaise!("critical");
    return {conversation: "Reply", display: "", learnHighlights: highlights, complete: true, displayComplete: true,
      sessionId: "learn-session"};
  });
  const provider = createFlProvider({config: {baseUrl: "https://legacy.example.test", solutionId: "concordclue",
    apiKey: "legacy", learnApiKey: "learn", learn: target}, catalogCommit: "a".repeat(40),
  protection: {classes: ["protected_threshold_value"], patternRefs: ["protected:brain-1"]},
  readDocument: async () => undefined, resolveUserId: () => args.userId, newTraceId: () => "trace", chat,
  learnNewSessions: async () => true});
  const showEarly = jest.fn(async () => undefined);
  const raiseEarly = jest.fn(async () => undefined);
  await provider.processTurn({}, {text: args.prompt},
    {reserve: async (prepare) => prepare(), showEarly, raiseEarly});
  const requestId = chat.mock.calls[0][1].context.envelope.trace.request_id;
  expect(requestId).toEqual(expect.any(String));
  expect(showEarly.mock.calls).toEqual([[{assistantText: "Reply", highlights, safetyLevel: "watch", requestId}]]);
  expect(raiseEarly.mock.calls).toEqual([["critical"]]);
});
test("a packet over 34000 bytes is refused even when its text is within the character cap", () => {
  const m = model(); m.learner_message.text = "€".repeat(12000);
  expect(Array.from(m.learner_message.text)).toHaveLength(12000);
  expect(() => parseLearnCluePacket(JSON.stringify(m), context)).toThrow("Invalid Learn CLUE presentation");
});
test("a packet with another schema version is refused", () => {
  const m = {...model(), schema_version: "clue.response_packet.v2"};
  expect(() => parseLearnCluePacket(JSON.stringify(m), context)).toThrow("Invalid Learn CLUE presentation");
});
test.each([
  ["matches two Dataflow tiles", (sent: typeof context) => {
    sent.workspace_state!.tiles.push(structuredClone(sent.workspace_state!.tiles[0]));
  }],
  ["names a node that appears twice in its tile", (sent: typeof context) => {
    const content = sent.workspace_state!.tiles[0].content as {nodes: {id: string; type: string}[]};
    content.nodes.push({id: "node", type: "Live Output"});
  }],
])("a directive whose target %s is dropped and the reply kept", (_name, mutate) => {
  expect(parseLearnCluePacket(JSON.stringify(model()), context).highlights).toHaveLength(1);
  const ambiguous = structuredClone(context); mutate(ambiguous);
  expect(parseLearnCluePacket(JSON.stringify(model()), ambiguous))
    .toEqual({text: model().learner_message.text, highlights: []});
});

describe("following the release ForeverLearning assigns", () => {
  const follow = {baseUrl: target.baseUrl, assignmentId: target.assignmentId};
  const opening = {...args, sessionId: undefined};
  const served = {mode: "clue-learn-guided-v9-20261220", compositionHash: "d".repeat(64)};
  const releaseOf = (source: string, to: {mode: string; compositionHash: string}) =>
    source.split(target.mode).join(to.mode).split(target.compositionHash).join(to.compositionHash);
  const server = (reply: string, setup: Record<string, unknown> = {}) =>
    jest.fn(async (url: string | URL | Request) => String(url).endsWith("/v1/quest/sessions") ?
      new Response(JSON.stringify({schema: "fl.quest.session.v1", session_id: "learn-session", status: "prepared",
        content_release: served.mode, ...setup}), {headers: {"content-type": "application/json"}}) :
      new Response(reply, {headers: {"content-type": "text/event-stream"}}));

  test("a new conversation takes a release this client has never seen", async () => {
    const fetcher = server(releaseOf(stream(), served));
    const r = await flLearnChat("test", opening, prepareLearnIntent(follow, opening), fetcher);
    expect(r.learnRelease).toEqual(served);
    expect(r.conversation).toBe(model().learner_message.text);
    expect(r.learnHighlights?.[0]).toMatchObject({tileId: "tile", objectId: "node"});
  });

  test("a response packet is read, and a reply that is not one is refused", async () => {
    const [metadata, ...rest] = stream().split("\n\n").filter(Boolean).map((frame) => `${frame}\n\n`);
    const replyWith = (part: string, text: string) => metadata + event({type: "content", part, text}) +
      rest.filter((frame) => !frame.includes("\"type\":\"content\"")).join("");
    const packet = server(releaseOf(replyWith("display", JSON.stringify(model())), served));
    expect((await flLearnChat("test", opening, prepareLearnIntent(follow, opening), packet)).conversation)
      .toBe(model().learner_message.text);
    const prose = server(releaseOf(replyWith("conversation", "Hi."), served));
    await expect(flLearnChat("test", opening, prepareLearnIntent(follow, opening), prose))
      .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
  });

  test("a receipt naming another CLUE release than the setup's is refused", async () => {
    const fetcher = server(releaseOf(stream(), {...served, mode: "clue-learn-guided-v8-20261101"}));
    await expect(flLearnChat("test", opening, prepareLearnIntent(follow, opening), fetcher))
      .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test("a setup that names a hash makes it the pin, so the receipt must name it too", async () => {
    const named = server(releaseOf(stream(), served), {composition_hash: served.compositionHash,
      output_contract: kLearnCluePacketContract, setup: {posture: "guided"}});
    const r = await flLearnChat("test", opening, prepareLearnIntent(follow, opening), named);
    expect(r.learnRelease).toEqual(served);
    const otherReceipt = server(releaseOf(stream(), {...served, compositionHash: "e".repeat(64)}),
      {composition_hash: served.compositionHash});
    await expect(flLearnChat("test", opening, prepareLearnIntent(follow, opening), otherReceipt))
      .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
  });

  test.each([
    {content_release: "quest-learn-guided"}, {output_contract: "ap.native.v1"}, {composition_hash: "x"},
    {setup: {posture: "explain"}},
  ])("a setup answer %j is refused before the question is sent", async (setup) => {
    const fetcher = server(releaseOf(stream(), served), setup);
    await expect(flLearnChat("test", opening, prepareLearnIntent(follow, opening), fetcher))
      .rejects.toMatchObject({code: "FL_LEARN_SETUP_UNCONFIRMED"});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("a pinned setup answer naming another hash is refused before the question is sent", async () => {
    const fetcher = server(releaseOf(stream(), served), {composition_hash: "e".repeat(64)});
    await expect(flLearnChat("test", opening, prepareLearnIntent({...follow, ...served}, opening), fetcher))
      .rejects.toMatchObject({code: "FL_LEARN_SETUP_UNCONFIRMED"});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("a half-set target, and a following target with a session, are refused before any request", () => {
    expect(() => prepareLearnIntent({...follow, mode: target.mode}, args)).toThrow("Invalid Learn target");
    expect(() => prepareLearnIntent({...follow, compositionHash: target.compositionHash}, args))
      .toThrow("Invalid Learn target");
    expect(() => prepareLearnIntent(follow, args)).toThrow("Learn session pin missing");
  });

  test("a saved following intent with no setup is refused before any request", async () => {
    const intent = {...prepareLearnIntent(follow, opening), setup: undefined}; const fetcher = transport();
    await expect(flLearnChat("test", opening, intent, fetcher))
      .rejects.toMatchObject({code: "FL_LEARN_RELEASE_UNKNOWN"});
    expect(fetcher).not.toHaveBeenCalled();
  });
});

test("a receipt with keys added after its seven is read; one naming another contract is refused", async () => {
  const added = stream().replace("\"validation_failures\":[]}", "\"validation_failures\":[],\"new_key\":1}");
  expect((await flLearnChat("test", args, prepareLearnIntent(target, args), transport(added))).conversation)
    .toBe(model().learner_message.text);
  const named = stream().replace("\"validation_failures\":[]}",
    "\"validation_failures\":[],\"output_contract\":\"other.v2\"}");
  await expect(flLearnChat("test", args, prepareLearnIntent(target, args), transport(named)))
    .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
});
