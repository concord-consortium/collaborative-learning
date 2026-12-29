import {ReadableStream} from "node:stream/web";
import * as logger from "firebase-functions/logger";
import {ContextPacket} from "../../shared/fl-packet/packet";
import {learnContext, learnSetup} from "../../shared/fl-packet/learn-context";
import {learnReleaseParams, readRetainedLearnTargets, retainedLearnTargets} from "../src/chat/fl-learn-config";
import auditRelease from "./learn-audit-release.json";
import {flChat, FlChatArgs, serializeFlChatBody} from "../src/chat/fl-client";
import {kPolicyBlockedCode} from "../../shared/chat-delivery";
import {FlSessionClosedError} from "../src/chat/fl-delivery-error";
import {LearnConfig, prepareLearnIntent} from "../src/chat/fl-learn-client";
import {createFlProvider, FlProviderArgs} from "../src/chat/fl-provider";

const target = {baseUrl: "https://learn.example.test", assignmentId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  mode: auditRelease.mode, compositionHash: auditRelease.compositionHash};
const config = {baseUrl: "https://legacy.example.test", solutionId: "concordclue", apiKey: "legacy-key",
  learnApiKey: "learn-key", learn: target};
const context = {schema_version: "clue.context_packet.v2", envelope: {trace: {request_id: "trace-t1"}},
  activity_context: {task_prompt: "Investigate the bulb."}} as unknown as ContextPacket;
const args = (): FlChatArgs => ({userId: "clue:authed/portal/users/42", prompt: "Where is the bulb?", context});
const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const learnerText = "You found it. Use the device dropdown.";
// The Learn response packet, split across two display parts. A closeout replies to no turn.
function packet(closing: boolean) {
  return JSON.stringify({schema_version: "clue.response_packet.v3", learner_message: {text: learnerText},
    directives: [], in_reply_to: closing ? null : {client_request_id: "trace-t1", document_id: null, revision: null}});
}
function stream(overrides: {hash?: string; ended?: boolean; omitReceipt?: boolean; incomplete?: boolean;
  session?: string; level?: string; raise?: string} = {}) {
  const session = overrides.session ?? "learn-session";
  const text = packet(!!overrides.ended);
  return event({type: "metadata", request_id: "request-1", sessionId: session}) +
    event({type: "content", part: "display", text: text.slice(0, 20)}) +
    event({type: "content", part: "display", text: text.slice(20)}) +
    event({type: "safety_status", schema_version: 1, evaluated: true, level: overrides.level ?? "clear",
      response_action: "none", source: "governed_turn"}) +
    (overrides.raise ? event({type: "safety_update", schema_version: 1, evaluated: true, level: overrides.raise,
      response_action: "escalate", source: "governed_turn"}) : "") +
    (overrides.omitReceipt ? "" : event({type: "quest_receipt", receipt: {mode: target.mode, posture: "guided",
      composition_hash: overrides.hash ?? target.compositionHash, turn_index: 1, team_dialog: false, repairs: [],
      validation_failures: []}})) +
    (overrides.ended ? event({type: "session_ended", sessionId: session}) : "") +
    (overrides.incomplete ? "" : event({type: "done", sessionId: session, stopReason: "end_turn", commercial: {
      request_id: "request-1", listing: "learn", band: "private", rate_version: "r1", billable_units: 1,
      settlement: "settled", charge: {amount_micro_usd: 50000, currency: "USD"}}}));
}
function transport(text = stream()) {
  return jest.fn(async (url: string, request: RequestInit) => {
    void request;
    return url.endsWith("/quest/sessions") ?
      new Response(JSON.stringify({schema: "fl.quest.session.v1", session_id: "learn-session", status: "prepared",
        content_release: target.mode}),
      {headers: {"content-type": "application/json"}}) :
      new Response(text, {headers: {"content-type": "text/event-stream"}});
  });
}
function reserved(value = args()) {
  const request = {...value, learn: prepareLearnIntent(target, value)};
  return {...request, serializedBody: serializeFlChatBody(request)};
}

test("creates a prepared session, sends the learner's first question, and returns the learner message", async () => {
  const fetcher = transport();
  const result = await flChat({...config, fetchImpl: fetcher as typeof fetch}, reserved());
  expect(result.conversation).toBe(learnerText);
  expect(result.display).toBe("");
  expect(result.sessionId).toBe("learn-session");
  expect(fetcher.mock.calls).toHaveLength(2);
  const setup = fetcher.mock.calls[0][1]; const turn = fetcher.mock.calls[1][1];
  expect(JSON.parse(String(setup.body)).setup.posture).toBe("guided");
  expect(JSON.parse(String(turn.body)))
    .toMatchObject({prompt: "Where is the bulb?", session_id: "learn-session", quest: {operation: "turn"}});
  expect(turn.headers).toMatchObject(
    {"X-User-Id": args().userId, "X-Assignment-Id": target.assignmentId, "Authorization": "Bearer learn-key"});
  expect(turn.headers).not.toHaveProperty("X-Solution-Id");
});

test("recovery repeats identical setup and turn identities and bodies after an uncertain first reply", async () => {
  const request = reserved(); const failed = transport(stream({incomplete: true})); const recovered = transport();
  await expect(flChat({...config, fetchImpl: failed as typeof fetch}, request))
    .rejects.toMatchObject({state: "unknown"});
  await flChat({...config, fetchImpl: recovered as typeof fetch}, JSON.parse(JSON.stringify(request)));
  expect(recovered.mock.calls.map(([url, init]) => [url, init.body, init.headers]))
    .toEqual(failed.mock.calls.map(([url, init]) => [url, init.body, init.headers]));
});

test.each([{omitReceipt: true}, {hash: "c".repeat(64)}, {session: "other-session"}, {incomplete: true}])(
  "refuses unconfirmed or wrong serving receipts %j", async (defect) => {
    await expect(flChat({...config, fetchImpl: transport(stream(defect)) as typeof fetch}, reserved()))
      .rejects.toMatchObject({code: "FL_LEARN_RECEIPT_UNCONFIRMED"});
  });

test("continuation sends current context without replacing the fixed opening assignment", async () => {
  const request = reserved({...args(), sessionId: "learn-session", context: {...context,
    activity_context: {...context.activity_context!, task_prompt: "Now investigate the fan."}}});
  const fetcher = transport();
  await flChat({...config, fetchImpl: fetcher as typeof fetch}, request);
  expect(fetcher.mock.calls).toHaveLength(1);
  const body = JSON.parse(String(fetcher.mock.calls[0][1].body));
  expect(body.context.activity_context.task_prompt).toBe("Now investigate the fan.");
  expect(body.quest).toEqual({operation: "turn"});
});

test("closeout requires Learn's end confirmation and cannot open a session", async () => {
  const noSession = reserved({...args(), prompt: "/end"});
  const unsent = transport();
  await expect(flChat({...config, fetchImpl: unsent as typeof fetch}, noSession))
    .rejects.toMatchObject({code: "FL_NO_CONFIRMED_SESSION_TO_CLOSE"});
  expect(unsent).not.toHaveBeenCalled();
  const request = reserved({...args(), sessionId: "learn-session", prompt: "/end"});
  await expect(flChat({...config, fetchImpl: transport() as typeof fetch}, request))
    .rejects.toMatchObject({state: "unknown"});
  const fetcher = transport(stream({ended: true}));
  expect((await flChat({...config, fetchImpl: fetcher as typeof fetch}, request)).sessionEnded).toBe(true);
  expect(fetcher.mock.calls[0][0]).toBe(target.baseUrl + "/v1/sessions/learn-session/end");
  const body = JSON.parse(String(fetcher.mock.calls[0][1].body));
  expect(body).toEqual({operation_id: expect.stringMatching(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)});
  await flChat({...config, fetchImpl: fetcher as typeof fetch}, request);
  expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
});

test("a long valid task stays whole in current context and is omitted only from optional opening metadata", () => {
  const current = {...context, activity_context: {task_prompt: "a".repeat(8000)}};
  expect(learnSetup(current).task).not.toHaveProperty("assignment");
  const intent = prepareLearnIntent(target, {...args(), context: current});
  expect(JSON.parse(intent.turn.body).context.activity_context.task_prompt).toBe(current.activity_context.task_prompt);
  expect(JSON.parse(intent.setup!.body).setup.task.kind).toBe("practice");
});

test("setup and chat share the invocation's aggregate deadline; exhausted budget makes no HTTP call", async () => {
  const fetcher = transport();
  await expect(flChat({...config, fetchImpl: fetcher as typeof fetch, deadlineAt: Date.now() + 1000}, reserved()))
    .rejects.toMatchObject({code: "FL_INVOCATION_BUDGET_EXHAUSTED"});
  expect(fetcher).not.toHaveBeenCalled();
  await flChat({...config, fetchImpl: fetcher as typeof fetch, deadlineAt: Date.now() + 10000}, reserved());
  expect(fetcher.mock.calls[0][1].signal).toBe(fetcher.mock.calls[1][1].signal);
});

test("retained assignment credentials recover exact pending requests after default changes or disables", async () => {
  const request = reserved(); const fetcher = transport();
  const retained = {baseUrl: target.baseUrl, assignmentId: target.assignmentId, apiKey: "retained-key"};
  await flChat({...config, learn: undefined, learnApiKey: undefined, learnRetainedTargets: [retained],
    fetchImpl: fetcher as typeof fetch}, request);
  expect(fetcher.mock.calls[1][1].headers).toMatchObject({Authorization: "Bearer retained-key"});
  const both = transport();
  await flChat({...config, learnRetainedTargets: [retained], fetchImpl: both as typeof fetch}, request);
  expect(both.mock.calls[1][1].headers).toMatchObject({Authorization: "Bearer learn-key"});
  await expect(flChat({...config, learn: undefined, learnApiKey: undefined}, request)).rejects.toThrow("pinned target");
  expect(readRetainedLearnTargets(JSON.stringify([retained]))).toEqual([retained]);
  expect(() => readRetainedLearnTargets(JSON.stringify([retained, retained]))).toThrow("Invalid retained");
  expect(() => readRetainedLearnTargets("broken secret-value")).toThrow("Invalid retained Learn target configuration");
});

test("oversized context declares workspace and observation omission while retaining current task", () => {
  // The text tile alone is over the 24576-byte public cap.
  const big = {...context, workspace_state: {document_id: "d", revision: "r", tiles: [
    {tile_id: "t", type: "Text", content: {text: "x".repeat(25000)}}]},
  run_state: {values: [{node_id: "n", value: 1}]}} as ContextPacket;
  const bound = learnContext(big);
  expect(bound.workspace_state?.tiles).toEqual([]);
  expect(bound.workspace_state?.omitted).toContainEqual({kind: "workspace_over_cap", count: 1});
  expect(bound.run_state).toBeUndefined();
  expect(bound.activity_context).toEqual(big.activity_context);
  expect(big.workspace_state?.tiles).toHaveLength(1);
});

test("the final safety level reaches the result, and a later safety_update only raises it", async () => {
  const level = async (overrides: Parameters<typeof stream>[0]) =>
    (await flChat({...config, fetchImpl: transport(stream(overrides)) as typeof fetch}, reserved())).safetyLevel;
  expect(await level({})).toBe("clear");
  expect(await level({level: "watch"})).toBe("watch");
  expect(await level({level: "watch", raise: "critical"})).toBe("critical");
  expect(await level({level: "warning", raise: "watch"})).toBe("warning");
});

const refusal = (status: number, code: string) => jest.fn(async () =>
  new Response(JSON.stringify({error: true, code, message: "refused", request_id: "r1"}),
    {status, headers: {"content-type": "application/json"}}));
const continuing = () => reserved({...args(), sessionId: "learn-session"});

test.each([
  [403, "DEVELOPER_POLICY_BLOCKED"], [403, "DEVELOPER_MISUSE_REVIEW_REQUIRED"], [429, "DEVELOPER_MISUSE_COOLDOWN"],
])("a %i %s refusal ends the message instead of offering a retry", async (status, code) => {
  await expect(flChat({...config, fetchImpl: refusal(status, code) as typeof fetch}, continuing()))
    .rejects.toMatchObject({state: "failed", code, httpStatus: status});
});

test("any other 403 or 429 is retryable under its HTTP status code", async () => {
  await expect(flChat({...config, fetchImpl: refusal(429, "DEVELOPER_CAPACITY_LIMIT") as typeof fetch}, continuing()))
    .rejects.toMatchObject({state: "retryable", code: "FL_LEARN_HTTP_429", httpStatus: 429});
  const unreadable = jest.fn(async () => new Response("not json", {status: 403}));
  await expect(flChat({...config, fetchImpl: unreadable as typeof fetch}, continuing()))
    .rejects.toMatchObject({state: "retryable", code: "FL_LEARN_HTTP_403", httpStatus: 403});
});

test("the reserved request carries no key, even from a target that has one", () => {
  const keyed = {...target, apiKey: "retained-key"} as LearnConfig;
  const request = {...args(), learn: prepareLearnIntent(keyed, args())};
  expect(serializeFlChatBody(request)).not.toContain("retained-key");
});

// A 403 DEVELOPER_OPERATION_REFUSED on the turn, and the given answer from the session status call.
function refusedSession(status: () => Response) {
  return jest.fn(async (url: string) => url.includes("/v1/session/status") ? status() :
    new Response(JSON.stringify({error: true, code: "DEVELOPER_OPERATION_REFUSED", message: "refused"}),
      {status: 403, headers: {"content-type": "application/json"}}));
}
const sessionStatus = (sessionId: string, status: string) => () =>
  new Response(JSON.stringify({session: {session_id: sessionId, status}}),
    {headers: {"content-type": "application/json"}});

test("an oversized error reply is read as having no code, so the status decides", async () => {
  const fetcher = jest.fn(async () => new Response(JSON.stringify({code: "DEVELOPER_POLICY_BLOCKED",
    padding: "x".repeat(70 * 1024)}), {status: 403, headers: {"content-type": "application/json"}}));
  await expect(flChat({...config, fetchImpl: fetcher as typeof fetch}, continuing()))
    .rejects.toMatchObject({state: "retryable", code: "FL_LEARN_HTTP_403"});
});

test("a refused turn on a session whose status is closed throws FlSessionClosedError naming the turn", async () => {
  const request = continuing();
  const fetcher = refusedSession(sessionStatus("learn-session", "closed"));
  const error = await flChat({...config, fetchImpl: fetcher as typeof fetch}, request).catch((e) => e);
  expect(error).toBeInstanceOf(FlSessionClosedError);
  expect(error.turnKey).toBe(request.learn.turn.key);
  const [url, init] = fetcher.mock.calls[1] as unknown as [string, RequestInit];
  expect(url).toBe(`${target.baseUrl}/v1/session/status?session_id=learn-session`);
  expect(init.headers).toMatchObject({Authorization: "Bearer learn-key"});
});

test.each([
  ["an unreadable status", () => new Response("not json", {status: 500})],
  ["an open session", sessionStatus("learn-session", "active")],
  ["another session's status", sessionStatus("other-session", "closed")],
  ["an oversized status reply", () => new Response(JSON.stringify({session: {session_id: "learn-session",
    status: "closed"}, padding: "x".repeat(70 * 1024)}), {headers: {"content-type": "application/json"}})],
])("a refused turn with %s stays retryable", async (_name, status) => {
  await expect(flChat({...config, fetchImpl: refusedSession(status) as typeof fetch}, continuing()))
    .rejects.toMatchObject({state: "retryable", code: "FL_LEARN_HTTP_403", httpStatus: 403});
});

const on = async () => true;
const off = async () => false;
const protection = {classes: ["protected_threshold_value" as const], patternRefs: ["protected:brain-1"]};
function provider(chat: FlProviderArgs["chat"], overrides: Partial<FlProviderArgs> = {}) {
  return createFlProvider({config, catalogCommit: "a".repeat(40), protection, readDocument: async () => undefined,
    resolveUserId: () => args().userId, newTraceId: () => "trace", chat, ...overrides});
}
const replying = () => jest.fn(async (_config: unknown, request: FlChatArgs) => ({conversation: "Reply", display: "",
  complete: true, displayComplete: true, sessionId: request.sessionId ?? "learn-session"}));

test("provider pins new Learn conversations and leaves existing legacy sessions on legacy", async () => {
  const chat = replying();
  const fresh = await provider(chat, {learnNewSessions: on}).processTurn({}, {text: "help"});
  expect(chat.mock.calls[0][1].learn?.target).toEqual(target);
  expect(fresh.parentUpdate).toMatchObject({flProtocol: "learn-v1", flLearnTarget: target});
  await provider(chat, {learnNewSessions: on}).processTurn({flSessionId: "old-session"}, {text: "continue"});
  expect(chat.mock.calls[1][1].learn).toBeUndefined();
  // Reload from committed parent state, with a different default for newly created conversations.
  const changed = provider(chat, {config: {...config, learn: {...target, compositionHash: "c".repeat(64)}},
    learnNewSessions: on});
  await changed.processTurn(fresh.parentUpdate, {text: "continue"});
  expect(chat.mock.calls[2][1].learn?.target.compositionHash).toBe(target.compositionHash);
});

function capturing() {
  const reserved: object[] = [];
  return {reserved, reserve: async <T extends object>(prepare: () => Promise<T>) => {
    const value = await prepare(); reserved.push(value); return value;
  }};
}
const oldTarget = {...target, baseUrl: "https://old.example.test", assignmentId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"};
const withRetained = {...config, learnRetainedTargets: [
  {baseUrl: oldTarget.baseUrl, assignmentId: oldTarget.assignmentId, apiKey: "retained-key"}]};

test.each([
  ["a new conversation on the default target", {}, target],
  ["a conversation pinned to a retained target",
    {flProtocol: "learn-v1", flLearnTarget: oldTarget, flSessionId: "learn-session"}, oldTarget],
])("what the provider reserves and commits for %s holds no key", async (_name, parent, expected) => {
  const persistence = capturing(); const chat = replying();
  const result = await provider(chat, {config: withRetained, learnNewSessions: on})
    .processTurn(parent, {text: "help"}, persistence);
  expect(persistence.reserved).toHaveLength(1);
  expect(chat.mock.calls[0][1].learn?.target).toEqual(expected);
  for (const value of [persistence.reserved, chat.mock.calls[0][1], result.parentUpdate]) {
    expect(JSON.stringify(value)).not.toContain(config.learnApiKey);
    expect(JSON.stringify(value)).not.toContain("retained-key");
  }
});

test("a saved request is sent on its own route without reading the switch", async () => {
  const first = capturing();
  await provider(replying(), {learnNewSessions: on}).processTurn({}, {text: "help"}, first);
  const saved = first.reserved[0];
  const chat = replying(); const switchRead = jest.fn(async () => false);
  await provider(chat, {learnNewSessions: switchRead})
    .processTurn({}, {text: "help"}, {reserve: async <T extends object>() => saved as T});
  expect(switchRead).not.toHaveBeenCalled();
  expect(chat.mock.calls[0][1].learn?.target).toEqual(target);
});

test("provider forwards the safety level of a Learn turn into the turn result", async () => {
  const chat = jest.fn(async () => ({conversation: "Reply", display: "", safetyLevel: "warning" as const,
    complete: true, displayComplete: true, sessionId: "learn-session"}));
  const result = await provider(chat, {learnNewSessions: on}).processTurn({}, {text: "help"});
  expect((chat.mock.calls[0] as unknown as [unknown, FlChatArgs])[1].learn).toBeDefined();
  expect(result.safetyLevel).toBe("warning");
});

describe("routing a turn", () => {
  const keyed = {...config, learnRetainedTargets: [
    {baseUrl: "https://old.example.test", assignmentId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", apiKey: "retained-key"}]};

  test("switch on, no session: goes to Learn and pins it, with no key in the pin", async () => {
    const chat = replying();
    const result = await provider(chat, {config: keyed, learnNewSessions: on}).processTurn({}, {text: "help"});
    expect(chat.mock.calls[0][1].learn?.target).toEqual(target);
    expect(result.parentUpdate).toMatchObject({flProtocol: "learn-v1", flLearnTarget: target});
    expect(JSON.stringify(result.parentUpdate)).not.toContain(config.learnApiKey);
    expect(JSON.stringify(result.parentUpdate)).not.toContain("retained-key");
  });

  test("switch off, no session: goes to the legacy tutor", async () => {
    const chat = replying();
    const result = await provider(chat, {learnNewSessions: off}).processTurn({}, {text: "help"});
    expect(chat.mock.calls[0][1].learn).toBeUndefined();
    expect(result.parentUpdate.flProtocol).toBeUndefined();
  });

  test("switch on, legacy session: stays on the legacy tutor", async () => {
    const chat = replying();
    await provider(chat, {learnNewSessions: on}).processTurn({flSessionId: "old"}, {text: "help"});
    expect(chat.mock.calls[0][1].learn).toBeUndefined();
  });

  test("switch off, pinned to Learn: stays on its pinned target", async () => {
    const chat = replying();
    await provider(chat, {learnNewSessions: off})
      .processTurn({flProtocol: "learn-v1", flLearnTarget: target, flSessionId: "learn-session"}, {text: "help"});
    expect(chat.mock.calls[0][1].learn?.target).toEqual(target);
  });

  test("switch on, no Learn target configured: goes to the legacy tutor", async () => {
    const chat = replying();
    await provider(chat, {config: {...config, learn: undefined}, learnNewSessions: on})
      .processTurn({}, {text: "help"});
    expect(chat.mock.calls[0][1].learn).toBeUndefined();
  });

  test("no switch given: goes to the legacy tutor", async () => {
    const chat = replying();
    await provider(chat).processTurn({}, {text: "help"});
    expect(chat.mock.calls[0][1].learn).toBeUndefined();
  });
});

test("the release params pass through what is set, and a half-set pair is logged by name", () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
  expect(learnReleaseParams("", "")).toEqual({});
  expect(learnReleaseParams(target.mode, target.compositionHash))
    .toEqual({mode: target.mode, compositionHash: target.compositionHash});
  expect(error).not.toHaveBeenCalled();
  expect(learnReleaseParams(target.mode, "")).toEqual({mode: target.mode});
  expect(error.mock.calls)
    .toEqual([["FL_LEARN_MODE and FL_LEARN_COMPOSITION_HASH must both be set or both be empty"]]);
  error.mockRestore();
});

test("a malformed retained-credentials secret reads as no retained targets", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
  const targets = retainedLearnTargets("not json");
  expect(targets).toEqual([]);
  expect(error.mock.calls)
    .toEqual([["FL_LEARN_RETAINED_CREDENTIALS is invalid; retained Learn targets are unavailable"]]);
  error.mockRestore();
  expect(retainedLearnTargets("")).toEqual([]);
  const keyedConfig = {...config, learnRetainedTargets: targets};
  const legacy = replying(); const learn = replying();
  await provider(legacy, {config: keyedConfig, learnNewSessions: off}).processTurn({}, {text: "help"});
  expect(legacy.mock.calls[0][1].learn).toBeUndefined();
  const result = await provider(learn, {config: keyedConfig, learnNewSessions: on}).processTurn({}, {text: "help"});
  expect(result.parentUpdate).toMatchObject({flProtocol: "learn-v1"});
});

describe("confirming a new Learn session", () => {
  const savedSession = {schema: "fl.quest.session.v1", session_id: "learn-session", status: "prepared",
    content_release: target.mode};
  const answeringSetup = (body: string, type = "application/json") =>
    jest.fn(async (url: string) => url.endsWith("/quest/sessions") ?
      new Response(body, {headers: {"content-type": type}}) :
      new Response(stream(), {headers: {"content-type": "text/event-stream"}}));
  const setup = (change: object) => JSON.stringify({...savedSession, ...change});

  test.each([
    ["a reply that is not JSON", answeringSetup("not json")],
    ["a reply that is not served as JSON", answeringSetup(setup({}), "text/plain")],
    ["a reply that is JSON null", answeringSetup("null")],
    ["a numeric session id", answeringSetup(setup({session_id: 123}))],
    ["another schema", answeringSetup(setup({schema: "fl.quest.session.v2"}))],
    ["no session id", answeringSetup(setup({session_id: undefined}))],
    ["a session id with characters Learn never issues", answeringSetup(setup({session_id: "learn/session"}))],
    ["a session id over 128 characters", answeringSetup(setup({session_id: "s".repeat(129)}))],
    ["another content release", answeringSetup(setup({content_release: "clue-learn-other-20261201"}))],
    ["a status other than prepared, active or closed", answeringSetup(setup({status: "expired"}))],
  ])("%s leaves the setup unconfirmed and sends no turn", async (_name, fetcher) => {
    await expect(flChat({...config, fetchImpl: fetcher as typeof fetch}, reserved()))
      .rejects.toMatchObject({state: "unknown", code: "FL_LEARN_SETUP_UNCONFIRMED"});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test.each(["active", "closed"])("a setup reply with status %s is confirmed and the turn goes to its session",
    async (status) => {
      const fetcher = answeringSetup(setup({status}));
      expect((await flChat({...config, fetchImpl: fetcher as typeof fetch}, reserved())).sessionId)
        .toBe("learn-session");
      expect(fetcher).toHaveBeenCalledTimes(2);
    });
});

describe("timing each Learn request", () => {
  const logged = () => (logger.info as jest.Mock).mock.calls
    .filter(([message]) => message === "Learn request").map(([, fields]) => fields);
  beforeEach(() => jest.spyOn(logger, "info").mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  test("logs the setup and the turn with their status and timings, and nothing the student wrote", async () => {
    const fetcher = jest.fn(async (url: string) => url.endsWith("/quest/sessions") ?
      new Response(JSON.stringify({schema: "fl.quest.session.v1", session_id: "learn-session", status: "prepared",
        content_release: target.mode}), {headers: {"content-type": "application/json"}}) :
      new Response(stream(), {headers: {"content-type": "text/event-stream"}}));
    await flChat({...config, fetchImpl: fetcher as typeof fetch}, reserved());
    const lines = logged();
    expect(lines.map((line) => line.path)).toEqual(["/v1/quest/sessions", "/v1/chat"]);
    for (const line of lines) {
      expect(line).toMatchObject({requestId: "trace-t1", status: 200, outcome: "ok"});
      expect(line.headersMs).toBeGreaterThanOrEqual(0);
      expect(line.totalMs).toBeGreaterThanOrEqual(line.headersMs);
      expect(line.bytes).toBeGreaterThan(0);
    }
    expect(JSON.stringify(lines)).not.toContain(args().prompt);
  });

  test("logs a refused request with its code", async () => {
    await expect(flChat({...config, fetchImpl: refusal(403, kPolicyBlockedCode) as typeof fetch}, continuing()))
      .rejects.toThrow();
    expect(logged()).toEqual([expect.objectContaining({path: "/v1/chat", status: 403, outcome: kPolicyBlockedCode})]);
  });
});

test.each([
  ["opening a session", args()],
  ["continuing one", {...args(), sessionId: "learn-session"}],
])("a request that fails before Learn answers while %s is unconfirmed", async (_name, value) => {
  const fetcher = jest.fn(async () => {
    throw new TypeError("fetch failed");
  });
  await expect(flChat({...config, fetchImpl: fetcher as typeof fetch}, reserved(value)))
    .rejects.toMatchObject({state: "unknown", code: "FL_LEARN_TRANSPORT_UNCONFIRMED"});
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test.each([
  ["breaks off partway", () => new ReadableStream<Uint8Array>({start(controller) {
    controller.enqueue(new TextEncoder().encode(stream().slice(0, 40)));
    controller.error(new Error("connection reset"));
  }})],
  ["is not valid UTF-8", () => new Uint8Array([0x64, 0x61, 0x74, 0x61, 0x3a, 0xff, 0xfe])],
  ["runs past 8 MiB", () => "x".repeat(8 * 1024 * 1024 + 1)],
])("a reply body that %s is unconfirmed", async (_name, body) => {
  const fetcher = jest.fn(async () =>
    new Response(body() as ConstructorParameters<typeof Response>[0],
      {headers: {"content-type": "text/event-stream"}}));
  await expect(flChat({...config, fetchImpl: fetcher as typeof fetch}, continuing()))
    .rejects.toMatchObject({state: "unknown", code: "FL_LEARN_STREAM_UNCONFIRMED"});
});

describe("preparing a Learn request", () => {
  test.each([
    ["a base URL that is not https", {baseUrl: "http://learn.example.test"}],
    ["a base URL with a path", {baseUrl: "https://learn.example.test/v1"}],
    ["a base URL with a trailing slash", {baseUrl: "https://learn.example.test/"}],
    ["an assignment id that is not a UUID", {assignmentId: "assignment-1"}],
  ])("refuses a target with %s", (_name, change) => {
    expect(() => prepareLearnIntent({...target, ...change}, args())).toThrow("Invalid Learn target");
  });

  test("refuses a turn with no request id to derive its idempotency keys from", () => {
    const anonymous = {...context, envelope: {trace: {}}} as unknown as ContextPacket;
    expect(() => prepareLearnIntent(target, {...args(), context: anonymous})).toThrow("Missing durable turn identity");
  });

  test.each([
    ["characters Learn never issues", "learn/session"], ["over 128 characters", "s".repeat(129)],
  ])("refuses a session id with %s", (_name, sessionId) => {
    expect(() => prepareLearnIntent(target, {...args(), sessionId})).toThrow("Invalid Learn session");
  });
});

describe("dispatching a saved Learn request", () => {
  const savedFor = async (parent: object, overrides: Partial<FlProviderArgs> = {}) => {
    const persistence = capturing();
    await provider(replying(), overrides).processTurn(parent, {text: "help"}, persistence);
    expect(persistence.reserved).toHaveLength(1);
    return persistence.reserved[0] as {version: number; endpoint: string; solutionId: string;
      request: FlChatArgs};
  };
  const replaying = (saved: object) => ({reserve: async <T extends object>() => saved as T});

  test("refuses a pin with no session, so no written pin opens a session while the switch is off", async () => {
    const chat = replying(); const persistence = capturing();
    const pin = {flProtocol: "learn-v1", flLearnTarget: target};
    await expect(provider(chat, {learnNewSessions: off}).processTurn(pin, {text: "help"}, persistence))
      .rejects.toThrow("Learn session pin missing");
    expect(persistence.reserved).toHaveLength(0);
    expect(chat).not.toHaveBeenCalled();
    await provider(chat, {learnNewSessions: off})
      .processTurn({...pin, flSessionId: "learn-session"}, {text: "help"}, persistence);
    expect(chat.mock.calls[0][1]).toMatchObject({sessionId: "learn-session", learn: {target}});
  });

  test("refuses a Learn conversation whose pinned target is missing, before reserving anything", async () => {
    const chat = replying(); const persistence = capturing();
    await expect(provider(chat, {learnNewSessions: on})
      .processTurn({flProtocol: "learn-v1", flSessionId: "learn-session"}, {text: "help"}, persistence))
      .rejects.toThrow("Learn session pin missing");
    expect(persistence.reserved).toHaveLength(0);
    expect(chat).not.toHaveBeenCalled();
  });

  test.each([
    ["a saved format it does not know", {learnNewSessions: off}, {version: 2}],
    ["a legacy request saved for another endpoint", {learnNewSessions: off}, {endpoint: "https://other.example.test"}],
    ["a legacy request saved for another solution", {learnNewSessions: off}, {solutionId: "othersolution"}],
    ["a Learn request saved for another student", {learnNewSessions: on},
      {request: {userId: "clue:authed/portal/users/43"}}],
  ])("blocks %s instead of sending it", async (_name, overrides, change) => {
    const saved = await savedFor({}, overrides);
    const changed = {...saved, ...change, request: {...saved.request, ...(change as {request?: object}).request}};
    const chat = replying();
    await expect(provider(chat, overrides).processTurn({}, {text: "help"}, replaying(changed)))
      .rejects.toMatchObject({state: "blocked", code: "FL_RESERVED_TARGET_CHANGED"});
    expect(chat).not.toHaveBeenCalled();
  });

  test("refuses to send a conversation pinned to Learn a saved request that is not a Learn one", async () => {
    const legacy = await savedFor({}, {learnNewSessions: off});
    expect(legacy.request.learn).toBeUndefined();
    const chat = replying();
    await expect(provider(chat, {learnNewSessions: off}).processTurn(
      {flProtocol: "learn-v1", flLearnTarget: target, flSessionId: "learn-session"}, {text: "help"},
      replaying(legacy))).rejects.toThrow("Learn pending request target changed");
    expect(chat).not.toHaveBeenCalled();
  });
});

describe("following the release ForeverLearning assigns", () => {
  const follow = {baseUrl: target.baseUrl, assignmentId: target.assignmentId};
  const served = {mode: "clue-learn-guided-v9-20261220", compositionHash: "d".repeat(64)};

  test("following sends a pin's requests, and refuses a release outside CLUE's before the question", async () => {
    const pinnedFetch = transport();
    const followFetch = jest.fn(async (url: string, request: RequestInit) => {
      void url; void request;
      return new Response(JSON.stringify({schema: "fl.quest.session.v1", session_id: "learn-session",
        status: "prepared", content_release: "quest-learn-guided"}), {headers: {"content-type": "application/json"}});
    });
    await flChat({...config, fetchImpl: pinnedFetch as typeof fetch}, reserved());
    const request = {...args(), learn: prepareLearnIntent(follow, args())};
    await expect(flChat({...config, learn: follow, fetchImpl: followFetch as typeof fetch},
      {...request, serializedBody: serializeFlChatBody(request)}))
      .rejects.toMatchObject({code: "FL_LEARN_SETUP_UNCONFIRMED"});
    expect(followFetch.mock.calls).toHaveLength(1);
    const [followUrl, followInit] = followFetch.mock.calls[0];
    const [pinnedUrl, pinnedInit] = pinnedFetch.mock.calls[0];
    expect([followUrl, followInit.body, followInit.headers]).toEqual([pinnedUrl, pinnedInit.body, pinnedInit.headers]);
  });

  test("the provider saves the release that answered, and pins the conversation's later turns to it", async () => {
    const chat = jest.fn(async (_config: unknown, request: FlChatArgs) => ({conversation: "Reply", display: "",
      complete: true, displayComplete: true, sessionId: request.sessionId ?? "learn-session", learnRelease: served}));
    const following = provider(chat, {config: {...config, learn: follow}, learnNewSessions: on});
    const first = await following.processTurn({}, {text: "help"});
    expect(chat.mock.calls[0][1].learn?.target).toEqual(follow);
    expect(first.parentUpdate).toMatchObject({flProtocol: "learn-v1", flLearnTarget: {...follow, ...served}});
    await following.processTurn({...first.parentUpdate, flSessionId: "learn-session"}, {text: "continue"});
    expect(chat.mock.calls[1][1].learn?.target).toEqual({...follow, ...served});
    expect(chat.mock.calls[1][1].sessionId).toBe("learn-session");
    await expect(following.processTurn({flProtocol: "learn-v1", flLearnTarget: follow, flSessionId: "s"}, {text: "x"}))
      .rejects.toThrow("Learn session pin missing");
    expect(chat).toHaveBeenCalledTimes(2);
  });
});
