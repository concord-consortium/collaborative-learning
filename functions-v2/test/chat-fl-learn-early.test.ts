// The Learn client shows a CLUE reply as soon as Learn has released it (releaseWatcher in fl-learn-client.ts):
// shown once, read by the same reader as the final reply, and never a reason for the turn to fail.
import {ReadableStream, ReadableStreamDefaultController} from "node:stream/web";
import {ContextPacket} from "../../shared/fl-packet/packet";
import auditRelease from "./learn-audit-release.json";
import {flLearnChat, LearnEarlyReply, prepareLearnIntent} from "../src/chat/fl-learn-client";

const target = {baseUrl: "https://learn.example.test", assignmentId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  mode: auditRelease.mode, compositionHash: auditRelease.compositionHash};
const context = {schema_version: "clue.context_packet.v2", envelope: {trace: {request_id: "trace-t1"},
  client_capabilities: {directive_tiers: ["observe"]}}, workspace_state: {document_id: "doc", revision: "r1",
  tiles: [{tile_id: "tile", type: "Dataflow", content: {nodes: [{id: "node", type: "Demo Output"}]}}]}} as
  unknown as ContextPacket;
const packet = () => ({schema_version: "clue.response_packet.v3",
  learner_message: {text: "Here is **Servo**: what changes when it turns? Ça marche."},
  directives: [{directive_id: "h1", op: "highlight", target: {tile_id: "tile", node_id: "node"}, label: "Show Servo"}],
  in_reply_to: {client_request_id: "trace-t1", document_id: "doc", revision: "r1"}});
const args = {userId: "clue:learner-1", prompt: "Where is the servo?", context, sessionId: "learn-session"};
const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const safety = (type: string, level: string) => event({type, schema_version: 1, evaluated: true, level,
  response_action: "none", source: "governed_turn"});
// Released: what Learn sends at release. Rest: what follows when the whole turn has finished.
function released({reply = packet(), complete = true} = {}) {
  const text = JSON.stringify(reply);
  return event({type: "metadata", request_id: "learn-request", sessionId: "learn-session"}) +
    event({type: "content", part: "display", text: text.slice(0, 31)}) +
    event({type: "content", part: "display", text: text.slice(31)}) +
    (complete ? event({type: "display_complete"}) : "") + safety("safety_status", "clear");
}
function rest({update}: {update?: string} = {}) {
  return (update ? safety("safety_update", update) : "") +
    event({type: "quest_receipt", receipt: {mode: target.mode, posture: "guided",
      composition_hash: target.compositionHash,
      turn_index: 1, team_dialog: false, repairs: [], validation_failures: []}}) +
    event({type: "done", sessionId: "learn-session", stopReason: "end_turn", commercial: {
      request_id: "learn-request", listing: "learn", band: "private", rate_version: "r1", billable_units: 1,
      settlement: "settled", charge: {amount_micro_usd: 1, currency: "USD"}}});
}
// A body whose second part waits until the test lets it go, so the test can see what happened before it.
function gated(first: string, second: string, chunkBytes?: number) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bytes = (text: string) => {
    const all = new TextEncoder().encode(text);
    if (!chunkBytes) return [all];
    const out: Uint8Array[] = [];
    for (let at = 0; at < all.length; at += chunkBytes) out.push(all.slice(at, at + chunkBytes));
    return out;
  };
  const body = new ReadableStream<Uint8Array>({async start(controller: ReadableStreamDefaultController<Uint8Array>) {
    for (const chunk of bytes(first)) controller.enqueue(chunk);
    await gate;
    for (const chunk of bytes(second)) controller.enqueue(chunk);
    controller.close();
  }});
  const init = body as unknown as ConstructorParameters<typeof Response>[0];
  const fetcher = jest.fn(async () => new Response(init, {headers: {"content-type": "text/event-stream"}}));
  return {fetcher, release};
}
async function settled(until = () => false) {
  for (let i = 0; i < 20 || (!until() && i < 5000); i++) await new Promise((resolve) => setImmediate(resolve));
}

test("a released reply is shown once, before the rest of the turn arrives", async () => {
  const shown: LearnEarlyReply[] = [];
  const {fetcher, release} = gated(released(), rest());
  const turn = flLearnChat("test", {...args, onRelease: async (reply) => {
    shown.push(reply);
  }},
  prepareLearnIntent(target, args), fetcher);
  await settled();
  expect(shown).toEqual([{text: packet().learner_message.text, safetyLevel: "clear", highlights: [
    {tileId: "tile", objectId: "node", label: "Show Servo", documentId: "doc", basisRevision: "r1"}]}]);
  release();
  const result = await turn;
  expect(result.conversation).toBe(packet().learner_message.text);
  expect(shown).toHaveLength(1);
});

test("frames split anywhere, even inside a character, still show the reply once", async () => {
  const shown: LearnEarlyReply[] = [];
  // One byte per chunk splits every frame, line and multi-byte character (the reply has a Ç).
  const {fetcher, release} = gated(released(), rest(), 1);
  const turn = flLearnChat("test", {...args, onRelease: async (reply) => {
    shown.push(reply);
  }},
  prepareLearnIntent(target, args), fetcher);
  await settled(() => shown.length > 0);
  expect(shown.map((reply) => reply.text)).toEqual([packet().learner_message.text]);
  release(); await turn;
});

test("a stream with no display_complete (a release that does not send early) shows nothing early", async () => {
  const onRelease = jest.fn(async () => undefined);
  const {fetcher, release} = gated(released({complete: false}), rest());
  release();
  const result = await flLearnChat("test", {...args, onRelease}, prepareLearnIntent(target, args), fetcher);
  expect(result.conversation).toBe(packet().learner_message.text);
  expect(onRelease).not.toHaveBeenCalled();
});

test("a reply the reader refuses is not shown early, and the complete stream decides the turn", async () => {
  const onRelease = jest.fn(async () => undefined);
  // A packet answering another request: the reader refuses it, early and at the end alike.
  const other = {...packet(), in_reply_to: {...packet().in_reply_to, client_request_id: "another-request"}};
  const {fetcher, release} = gated(released({reply: other}), rest());
  release();
  await expect(flLearnChat("test", {...args, onRelease}, prepareLearnIntent(target, args), fetcher))
    .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
  expect(onRelease).not.toHaveBeenCalled();
});

test("a safety receipt the complete stream would refuse shows nothing early and raises nothing", async () => {
  const onRelease = jest.fn(async () => undefined);
  const unevaluated = event({type: "safety_status", schema_version: 1, evaluated: false, level: "clear",
    response_action: "none", source: "governed_turn"});
  const {fetcher, release} = gated(released().replace(safety("safety_status", "clear"), unevaluated), rest());
  release();
  await expect(flLearnChat("test", {...args, onRelease}, prepareLearnIntent(target, args), fetcher)).rejects.toThrow();
  expect(onRelease).not.toHaveBeenCalled();

  const onRaise = jest.fn(async () => undefined);
  const noSource = event({type: "safety_update", schema_version: 1, evaluated: true, level: "critical",
    response_action: "none"});
  const second = gated(released() + noSource, rest());
  second.release();
  await expect(flLearnChat("test", {...args, onRelease: async () => undefined, onRaise},
    prepareLearnIntent(target, args), second.fetcher)).rejects.toThrow();
  expect(onRaise).not.toHaveBeenCalled();
});

test("a stream whose metadata has an empty request id shows nothing early", async () => {
  const onRelease = jest.fn(async () => undefined);
  const {fetcher, release} = gated(released().replace("\"request_id\":\"learn-request\"", "\"request_id\":\"\""),
    rest());
  release();
  await expect(flLearnChat("test", {...args, onRelease}, prepareLearnIntent(target, args), fetcher)).rejects.toThrow();
  expect(onRelease).not.toHaveBeenCalled();
});

test("content after display_complete shows nothing early", async () => {
  const onRelease = jest.fn(async () => undefined);
  const late = event({type: "content", part: "display", text: " "});
  const {fetcher, release} = gated(released().replace(event({type: "display_complete"}),
    event({type: "display_complete"}) + late), rest());
  release();
  await flLearnChat("test", {...args, onRelease}, prepareLearnIntent(target, args), fetcher).catch(() => undefined);
  expect(onRelease).not.toHaveBeenCalled();
});

test("a stream that names another session shows nothing early", async () => {
  const onRelease = jest.fn(async () => undefined);
  const otherSession = released().replace("\"sessionId\":\"learn-session\"", "\"sessionId\":\"other-session\"");
  const {fetcher, release} = gated(otherSession, rest());
  release();
  await expect(flLearnChat("test", {...args, onRelease}, prepareLearnIntent(target, args), fetcher)).rejects.toThrow();
  expect(onRelease).not.toHaveBeenCalled();
});

test("a failure to show the reply early does not fail the turn", async () => {
  const {fetcher, release} = gated(released(), rest());
  release();
  const result = await flLearnChat("test", {...args, onRelease: async () => {
    throw new Error("write refused");
  }},
  prepareLearnIntent(target, args), fetcher);
  expect(result.conversation).toBe(packet().learner_message.text);
});

test("the early level stands until a later safety_update raises the turn's final level", async () => {
  const shown: LearnEarlyReply[] = [];
  const {fetcher, release} = gated(released(), rest({update: "warning"}));
  release();
  const result = await flLearnChat("test", {...args, onRelease: async (reply) => {
    shown.push(reply);
  }},
  prepareLearnIntent(target, args), fetcher);
  expect(shown[0].safetyLevel).toBe("clear");
  expect(result.safetyLevel).toBe("warning");
});

test("a closeout shows nothing early", async () => {
  const onRelease = jest.fn(async () => undefined);
  const end = {...args, prompt: "/end"};
  const text = event({type: "metadata", request_id: "learn-request", sessionId: "learn-session"}) +
    event({type: "content", part: "display", text: JSON.stringify({...packet(), directives: [], in_reply_to: null})}) +
    event({type: "display_complete"}) + safety("safety_status", "clear") +
    event({type: "session_ended", sessionId: "learn-session"}) + rest();
  const fetcher = jest.fn(async () => new Response(text, {headers: {"content-type": "text/event-stream"}}));
  await flLearnChat("test", {...end, onRelease}, prepareLearnIntent(target, end), fetcher);
  expect(onRelease).not.toHaveBeenCalled();
});

test("a later safety_update raises the shown level on arrival, before the turn ends, never lowering it", async () => {
  const raised: string[] = [];
  const {fetcher, release} = gated(released() + safety("safety_update", "warning") + safety("safety_update", "watch"),
    rest());
  const turn = flLearnChat("test", {...args, onRelease: async () => undefined,
    onRaise: async (level) => {
      raised.push(level);
    }}, prepareLearnIntent(target, args), fetcher);
  await settled();
  expect(raised).toEqual(["warning"]);
  release();
  expect((await turn).safetyLevel).toBe("warning");
  expect(raised).toEqual(["warning"]);
});
