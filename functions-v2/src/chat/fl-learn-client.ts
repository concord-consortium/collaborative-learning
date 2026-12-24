import {createHash} from "node:crypto";
import * as logger from "firebase-functions/logger";
import {learnContext, learnSetup} from "../../../shared/fl-packet/learn-context";
import {isSafetyReceipt, parseQuestStream} from "../../../shared/fl-packet/learn-response";
import {assertSupportedLearnRelease, kCLUELearnFamily, kLearnCluePacketContract, parseLearnCluePacket}
  from "../../../shared/fl-packet/learn-highlight-response";
import {CollectedStream} from "../../../shared/fl-packet/sse";
import {ContextPacket} from "../../../shared/fl-packet/packet";
import {TutorHighlight} from "../../../shared/chat-tutor-highlight";
import {isSafetyLevel, SafetyLevel, safetyRank} from "../../../shared/chat-tutor-safety";
import {kLearnNetworkBudgetMs, kMisusePauseCodes, kPolicyBlockedCode} from "../../../shared/chat-delivery";
import type {FlChatArgs} from "./fl-client";
import {FlDeliveryError, FlSessionClosedError} from "./fl-delivery-error";

/**
 * Where a Learn conversation goes. With mode and compositionHash it is pinned to that release. Without
 * both, it follows the release ForeverLearning assigns: the mode comes from the setup answer and the hash
 * from the setup answer or else the first reply's receipt, and the provider saves that pair as the
 * conversation's pin.
 */
export interface LearnConfig {
  baseUrl: string;
  assignmentId: string;
  mode?: string;
  compositionHash?: string;
}
export interface LearnRelease {
  mode: string;
  compositionHash: string;
}
const isPinned = (target: LearnConfig): target is LearnConfig & LearnRelease =>
  target.mode !== undefined && target.compositionHash !== undefined;
export interface LearnIntent {
  version: 1;
  target: LearnConfig;
  setup?: {body: string; key: string};
  turn: {path: string; body: string; key: string};
}
// Learn refusals: a decision about the message or the student, not an outage. The saved request
// is never replayed for these. The message ends as "failed" and the student continues.
// REQUEST_FAILED is final too: Learn failed the request without a charge and answers this to every replay.
const kLearnRefusals: readonly string[] = [kPolicyBlockedCode, ...kMisusePauseCodes, "REQUEST_FAILED"];
export const kLearnAssignmentIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const kLearnSessionIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
function operationKey(identity: string, operation: string) {
  const hex = createHash("sha256").update(JSON.stringify(["clue-learn-v1", identity, operation])).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// Build before reservation: recovery sends the saved bytes, including reference facts and the original setup.
export function prepareLearnIntent(target: LearnConfig, args: FlChatArgs): LearnIntent {
  if ((target.mode === undefined) !== (target.compositionHash === undefined)) throw new Error("Invalid Learn target");
  if (isPinned(target)) assertSupportedLearnRelease(target);
  const url = new URL(target.baseUrl);
  if (url.protocol !== "https:" || url.origin !== target.baseUrl ||
      !kLearnAssignmentIdPattern.test(target.assignmentId)) {
    throw new Error("Invalid Learn target");
  }
  // A following target learns its release at setup, so only a new session can follow.
  if (!isPinned(target) && args.sessionId) throw new Error("Learn session pin missing");
  const requestId = args.context.envelope.trace.request_id;
  if (!requestId) throw new Error("Missing durable turn identity");
  const identity = JSON.stringify([target.assignmentId, args.userId, requestId]);
  const closing = args.prompt.trim() === "/end";
  if (args.sessionId && !kLearnSessionIdPattern.test(args.sessionId)) throw new Error("Invalid Learn session");
  const body = closing ? {operation_id: operationKey(identity, "end")} :
    {prompt: args.prompt, context: learnContext(args.context), posture: "guided",
      quest: {operation: "turn"}, ...(args.sessionId ? {session_id: args.sessionId} : {})};
  const {baseUrl, assignmentId} = target;
  const release = isPinned(target) ? {mode: target.mode, compositionHash: target.compositionHash} : {};
  const setup = !args.sessionId && !closing ?
    {setup: {body: JSON.stringify({setup: learnSetup(args.context)}), key: operationKey(identity, "setup")}} : {};
  return {version: 1, target: {baseUrl, assignmentId, ...release}, ...setup,
    turn: {path: closing ? `/v1/sessions/${args.sessionId}/end` : "/v1/chat",
      body: JSON.stringify(body), key: operationKey(identity, closing ? "end" : "turn")}};
}

// Learn's error and status replies are a few hundred bytes: anything past the cap is read as unreadable.
const kSmallBodyBytes = 64 * 1024;
async function smallBody(response: Response): Promise<string | undefined> {
  if (!response.body) return undefined;
  const reader = response.body.getReader(); const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.length;
      if (length > kSmallBodyBytes) {
        await reader.cancel(); return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A CLUE reply Learn sent before the rest of its turn, read by the same reader as the final reply. */
export interface LearnEarlyReply {
  text: string;
  highlights: TutorHighlight[];
  safetyLevel?: SafetyLevel;
}

// Watches a turn's stream as it arrives. When Learn sends a CLUE reply early, it sends the reply's content, then
// display_complete, then safety_status, as soon as it has checked the reply; quest_receipt and done follow seconds
// later. Once all three have arrived, the reply is read with the same reader as the final one and shown once. A
// later safety_update raises the shown reply's level when it arrives (onRaise), never lowers it.
// An event out of place, malformed or refused shows nothing early and leaves the turn to the complete stream, so
// this never fails a turn. Event types it does not know are skipped, as the complete stream's reader skips them.
function releaseWatcher(onRelease: (reply: LearnEarlyReply) => Promise<void>, sent: ContextPacket, session: string,
  onRaise?: (level: SafetyLevel) => Promise<void>) {
  const decoder = new TextDecoder("utf-8", {fatal: true});
  let buffer = ""; let display = ""; let complete = false; let finished = false; let shown: SafetyLevel | undefined;
  let identified = false;
  const notify = async (step: () => Promise<void>) => {
    try {
      await step();
    } catch (error) {
      logger.warn("Learn early reply not updated", {requestId: sent.envelope.trace.request_id, error: String(error)});
    }
  };
  return async (chunk: Uint8Array) => {
    if (finished) return;
    try {
      buffer = (buffer + decoder.decode(chunk, {stream: true})).replace(/\r\n/g, "\n");
    } catch {
      finished = true; return;
    }
    for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
      const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
      const data = frame.split("\n").filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart()).join("\n");
      if (!data) continue;
      let event: {type?: unknown; part?: unknown; text?: unknown; level?: unknown; [key: string]: unknown};
      try {
        event = JSON.parse(data);
      } catch {
        finished = true; return;
      }
      // The stream must name this turn's session first, as the complete stream's reader requires.
      if (event.type === "metadata" || !identified) {
        if (identified || event.type !== "metadata" || typeof event.request_id !== "string" || !event.request_id ||
            event.sessionId !== session) {
          finished = true; return;
        }
        identified = true; continue;
      }
      if (shown !== undefined) {
        // After the early reply: only a raise of its level, until the turn ends.
        if (event.type === "error" || event.type === "done") {
          finished = true; return;
        }
        if (event.type === "safety_update" && isSafetyReceipt(event) && isSafetyLevel(event.level) &&
            safetyRank(event.level) > safetyRank(shown)) {
          const raised: SafetyLevel = shown = event.level;
          if (onRaise) await notify(() => onRaise(raised));
        }
        continue;
      }
      if (event.type === "content") {
        // The complete stream adds content after display_complete to the reply, so it would differ from this one.
        if (complete || event.part !== "display" || typeof event.text !== "string") {
          finished = true; return;
        }
        display += event.text;
      } else if (event.type === "display_complete") {
        complete = true;
      } else if (event.type === "safety_status" || event.type === "error" || event.type === "done") {
        // The receipt is checked as the complete stream checks it, so a reply is never shown on one it would refuse.
        if (event.type !== "safety_status" || !complete || !isSafetyReceipt(event) || !isSafetyLevel(event.level)) {
          finished = true; return;
        }
        let reply: LearnEarlyReply;
        try {
          const presentation = parseLearnCluePacket(display, sent);
          reply = {text: presentation.text, highlights: presentation.highlights, safetyLevel: event.level};
        } catch {
          finished = true; return;
        }
        shown = event.level;
        await notify(() => onRelease(reply));
      }
    }
  };
}

export async function flLearnChat(apiKey: string, args: FlChatArgs, intent: LearnIntent,
  fetchImpl: typeof fetch = fetch, deadlineAt?: number): Promise<CollectedStream> {
  const pinned = isPinned(intent.target) ? intent.target : undefined;
  if (pinned) assertSupportedLearnRelease(pinned);
  else if (!intent.setup) throw new FlDeliveryError("blocked", "FL_LEARN_RELEASE_UNKNOWN");
  if (args.prompt.trim() === "/end" && !args.sessionId) {
    throw new FlDeliveryError("failed", "FL_NO_CONFIRMED_SESSION_TO_CLOSE");
  }
  const remaining = Math.min(kLearnNetworkBudgetMs,
    (deadlineAt ?? Date.now() + kLearnNetworkBudgetMs) - Date.now());
  if (remaining < 5000) throw new FlDeliveryError("retryable", "FL_INVOCATION_BUDGET_EXHAUSTED");
  // One aggregate deadline covers setup, generation and their response bodies.
  const signal = AbortSignal.timeout(remaining);
  const identity = {"Authorization": `Bearer ${apiKey}`, "X-Assignment-Id": intent.target.assignmentId,
    "X-User-Id": args.userId, "FL-API-Version": "2026-12-01"};
  let sessionId = args.sessionId;
  // A refused turn may mean another document closed this session (Learn's one open session per student).
  // A closed session, an unknown one and another student's all answer the same 403, so only the
  // session's own status decides. Anything but a clear "closed" leaves the refusal as it is.
  const sessionClosed = async (id: string) => {
    try {
      const url = `${intent.target.baseUrl}/v1/session/status?session_id=${encodeURIComponent(id)}`;
      const response = await fetchImpl(url, {method: "GET", redirect: "error", signal,
        headers: {"Accept": "application/json", ...identity}});
      if (!response.ok) return false;
      const {session} = JSON.parse(await smallBody(response) ?? "");
      return session?.session_id === id && session.status === "closed";
    } catch {
      return false;
    }
  };
  const send = async (path: string, body: string, key: string, timing: {status?: number; headersMs?: number},
    watch?: (chunk: Uint8Array) => Promise<void>) => {
    const started = Date.now();
    let response: Response;
    try {
      response = await fetchImpl(intent.target.baseUrl + path, {method: "POST", redirect: "error",
        signal, headers: {"Content-Type": "application/json",
          "Accept": path === "/v1/quest/sessions" ? "application/json" : "text/event-stream",
          ...identity, "Idempotency-Key": key}, body});
    } catch {
      throw new FlDeliveryError("unknown", "FL_LEARN_TRANSPORT_UNCONFIRMED");
    }
    timing.status = response.status;
    timing.headersMs = Date.now() - started;
    if (!response.ok) {
      let code: unknown;
      try {
        code = JSON.parse(await smallBody(response) ?? "").code;
      } catch {/* No readable code: the status rule below decides. */}
      if (typeof code === "string" && kLearnRefusals.includes(code)) {
        throw new FlDeliveryError("failed", code, response.status);
      }
      if (code === "DEVELOPER_OPERATION_REFUSED" && sessionId && await sessionClosed(sessionId)) {
        if (path.endsWith("/end")) {
          throw new FlDeliveryError("failed", "FL_LEARN_SESSION_ALREADY_CLOSED", response.status);
        }
        throw new FlSessionClosedError(intent.turn.key);
      }
      throw new FlDeliveryError([401, 403, 429].includes(response.status) ? "retryable" : "unknown",
        `FL_LEARN_HTTP_${response.status}`, response.status);
    }
    if (!response.body) throw new FlDeliveryError("unknown", "FL_LEARN_MISSING_BODY");
    const reader = response.body.getReader(); const chunks: Uint8Array[] = [];
    // Keep the aggregate deadline attached while reading. Cancel the locked body explicitly:
    // a peer can send headers successfully and then leave the response stream unfinished.
    const abortBody = () => {
      void reader.cancel(signal.reason).catch(() => undefined);
    };
    signal.addEventListener("abort", abortBody, {once: true});
    let length = 0;
    try {
      if (signal.aborted) {
        abortBody(); signal.throwIfAborted();
      }
      for (;;) {
        const {done, value} = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        length += value.length;
        if (length > 8 * 1024 * 1024) {
          await reader.cancel(); throw new Error("Response cap");
        }
        chunks.push(value);
        if (watch) await watch(value);
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset); offset += chunk.length;
      }
      return {text: new TextDecoder("utf-8", {fatal: true}).decode(bytes),
        type: response.headers.get("content-type")?.split(";")[0].trim()};
    } catch {
      throw new FlDeliveryError("unknown", "FL_LEARN_STREAM_UNCONFIRMED");
    } finally {
      signal.removeEventListener("abort", abortBody);
      reader.releaseLock();
    }
  };
  // One line per Learn request, so a slow turn can be split between Learn and the rest of the invocation.
  const post = async (path: string, body: string, key: string, watch?: (chunk: Uint8Array) => Promise<void>) => {
    const started = Date.now();
    const timing: {status?: number; headersMs?: number} = {};
    let outcome = "ok";
    let bytes: number | undefined;
    try {
      const response = await send(path, body, key, timing, watch);
      bytes = response.text.length;
      return response;
    } catch (error) {
      outcome = error instanceof FlDeliveryError ? error.code : "error";
      throw error;
    } finally {
      logger.info("Learn request", {path: path.startsWith("/v1/sessions/") ? "/v1/sessions/end" : path,
        requestId: args.context.envelope.trace.request_id, status: timing.status, headersMs: timing.headersMs,
        totalMs: Date.now() - started, bytes, outcome});
    }
  };
  let mode = pinned?.mode; let setupHash: string | undefined;
  if (intent.setup) {
    const response = await post("/v1/quest/sessions", intent.setup.body, intent.setup.key);
    let saved;
    try {
      saved = JSON.parse(response.text);
    } catch {
      throw new FlDeliveryError("unknown", "FL_LEARN_SETUP_UNCONFIRMED");
    }
    if (response.type !== "application/json" || typeof saved !== "object" || saved === null ||
        saved.schema !== "fl.quest.session.v1" ||
        typeof saved.session_id !== "string" || !kLearnSessionIdPattern.test(saved.session_id) ||
        // "closed" answers a replay whose session has since closed. The turn still goes out, and its
        // saved reply comes back.
        typeof saved.content_release !== "string" || !["prepared", "active", "closed"].includes(saved.status) ||
        (pinned ? saved.content_release !== pinned.mode : !kCLUELearnFamily.test(saved.content_release)) ||
        // Optional in the answer; checked when present, before the first charged question.
        (saved.composition_hash !== undefined && (typeof saved.composition_hash !== "string" ||
          !/^[a-f0-9]{64}$/.test(saved.composition_hash) ||
          (pinned && saved.composition_hash !== pinned.compositionHash))) ||
        (saved.setup?.posture !== undefined && saved.setup.posture !== "guided") ||
        (saved.output_contract !== undefined && saved.output_contract !== kLearnCluePacketContract)) {
      throw new FlDeliveryError("unknown", "FL_LEARN_SETUP_UNCONFIRMED");
    }
    sessionId = saved.session_id; mode = saved.content_release; setupHash = saved.composition_hash;
  }
  if (!sessionId) throw new FlDeliveryError("unknown", "FL_LEARN_SESSION_MISSING");
  // The only value unavailable at reservation time is the id returned by the idempotent setup operation.
  const body = intent.setup ?
    JSON.stringify({...JSON.parse(intent.turn.body), session_id: sessionId}) : intent.turn.body;
  // Only a turn shows a reply early; a closeout has nothing to show.
  const watch = args.onRelease && !intent.turn.path.endsWith("/end") ?
    releaseWatcher(args.onRelease, JSON.parse(intent.turn.body).context, sessionId, args.onRaise) : undefined;
  const response = await post(intent.turn.path, body, intent.turn.key, watch);
  try {
    if (response.type !== "text/event-stream") throw new Error("Expected SSE");
    const ending = intent.turn.path.endsWith("/end");
    const result = parseQuestStream(response.text, ending, sessionId, true);
    // The receipt must name the release that answers (see LearnConfig).
    const learnRelease: LearnRelease = pinned ??
      {mode: mode!, compositionHash: setupHash ?? result.quest.composition_hash};
    const contract = (result.quest as Record<string, unknown>).output_contract;
    if (contract !== undefined && contract !== kLearnCluePacketContract) throw new Error("Unknown contract");
    if (result.quest.mode !== learnRelease.mode || result.quest.composition_hash !== learnRelease.compositionHash ||
        result.quest.posture !== "guided" || result.quest.team_dialog) throw new Error("Wrong composition");
    const presentation = parseLearnCluePacket(result.parts.map((part) => part.text).join(""),
      ending ? null : JSON.parse(intent.turn.body).context);
    return {conversation: presentation.text, display: "", learnHighlights: presentation.highlights,
      complete: true, displayComplete: true, sessionId, sessionEnded: result.session_ended,
      stopReason: result.stop_reason, safetyLevel: result.safety_status.level,
      learnRelease: {mode: learnRelease.mode, compositionHash: learnRelease.compositionHash}};
  } catch {
    throw new FlDeliveryError("unknown", "FL_LEARN_RECEIPT_UNCONFIRMED");
  }
}
