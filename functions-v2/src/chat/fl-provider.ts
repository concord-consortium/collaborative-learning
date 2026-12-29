// The ForeverLearning tutor backend, behind the TutorProvider seam.
//
// FL owns the session. The drain reserves the exact request before dispatch, so a failed
// opening reuses its identity and body even before a session id has returned.
//
// Where the student's document comes from is injected rather than reached for. The trigger
// supplies it from the message's rightContent, or from the copy kept on the parent when an
// unchanged document was not resent; a different source would change readDocument and nothing
// else here. Same reasoning for the identity: it is derived by the caller from values the rules
// pin, because a provider that read either off the message would trust a field a client controls.
import {DocumentData} from "firebase-admin/firestore";

import {DocumentContentSnapshotType} from "../../../shared/ai-summarizer/ai-summarizer-types";
import {buildEnvelope, ProtectionPolicy} from "../../../shared/fl-packet/envelope";
import {buildContextPacket, ContextPacket, kMaxPacketBytes} from "../../../shared/fl-packet/packet";
import {readCapabilityContext} from "../../../shared/fl-packet/capability-context";
import {readActivityContext} from "../../../shared/fl-packet/activity-context";
import {utf8ByteLength} from "../../../shared/utf8-byte-length";
import {parseResponsePacket, replyText, responseHighlights} from "../../../shared/fl-packet/response";
import {flChat, FlChatArgs, FlClientConfig, serializeFlChatBody, learnCredential} from "./fl-client";
import {TurnResult, TutorProvider, TurnPersistence} from "./provider";
import {FlDeliveryError} from "./fl-delivery-error";
import {LearnEarlyReply, prepareLearnIntent} from "./fl-learn-client";
import {SafetyLevel} from "../../../shared/chat-tutor-safety";

/** A document to describe, and the two things the packet must say about it. */
export interface FlDocument {
  content: DocumentContentSnapshotType;
  documentId: string;
  revision: string;
  /**
   * The serialized form, kept on the parent so a later turn can reuse it.
   *
   * The client resends the document only when it changed, but every FL turn needs one: its
   * context is a per-request field, not conversation state that accumulates the way OpenAI's
   * conversation items do. A message doc and a parent doc share the same 1MB ceiling, so a
   * document that fits on the message that carried it fits here too.
   */
  raw?: string;
}

export interface FlProviderArgs {
  config: FlClientConfig;
  catalogCommit: string;
  protection: ProtectionPolicy;
  readDocument(parent: DocumentData, message: DocumentData): Promise<FlDocument | undefined>;
  /**
   * The identity ForeverLearning keys cross-session memory on.
   *
   * Injected, and derived by the caller from the trigger path plus the rules-pinned uid — never
   * read off the message. A message field the rules only type-check is one a student can forge,
   * and forging this one makes a classmate's tutoring memory addressable.
   */
  resolveUserId(message: DocumentData): string;
  /** Injected in tests; the real one is a uuid per conversation. */
  newTraceId?: () => string;
  /** Injected in tests. */
  chat?: typeof flChat;
  /** Whether a conversation with no session starts on Learn. Absent means never. */
  learnNewSessions?: () => Promise<boolean>;
}

interface PreparedFlTurn {
  version: 1;
  endpoint: string;
  solutionId: string;
  request: FlChatArgs;
  serializedBody: string;
  parentUpdate: Record<string, unknown>;
}

export function createFlProvider(args: FlProviderArgs): TutorProvider {
  const {config, catalogCommit, protection, readDocument} = args;
  const chat = args.chat ?? flChat;
  const newTraceId = args.newTraceId ?? (() => crypto.randomUUID());

  return {
    async processTurn(parent: DocumentData, message: DocumentData, persistence?: TurnPersistence): Promise<TurnResult> {
      // A Learn conversation's saved target names the release of its current session: mode and hash. The
      // pin is written with its session, so a pin alone was written by a client and must not open a session.
      if (parent.flProtocol === "learn-v1" && (!parent.flSessionId ||
          !parent.flLearnTarget?.mode || !parent.flLearnTarget.compositionHash)) {
        throw new Error("Learn session pin missing");
      }
      const prepare = async (): Promise<PreparedFlTurn> => {
        // trace_id identifies the conversation, request_id the turn within it, so a reader can put
        // one turn's packet beside the reply it produced.
        const traceId: string = parent.flTraceId ?? newTraceId();
        const turn: number = (parent.flTurn ?? 0) + 1;
        const envelope = {
          traceId, requestId: `${traceId}-t${turn}`, turn, protection, catalogCommit,
        };

        const document = await readDocument(parent, message);
        // Per-message snapshot only: an absent current task must never revive a previous lesson.
        const capabilityContext = readCapabilityContext(message.capabilityContext);
        if (message.capabilityContext !== undefined && !capabilityContext) {
          console.warn("FL capability context omitted: invalid or oversized", {trace: traceId, turn});
        }
        const activityContext = readActivityContext(message.activityContext);
        if (message.activityContext !== undefined && !activityContext) {
          console.warn("FL activity context omitted: invalid or oversized", {trace: traceId, turn});
        }
        let context: ContextPacket;
        if (document) {
          const built = buildContextPacket({
            content: document.content,
            documentId: document.documentId,
            revision: document.revision,
            envelope,
            activityContext, capabilityContext,
          });
          context = built.packet;
          // buildContextPacket reports rather than enforces, on the grounds that the caller is
          // better placed to decide. This is that caller.
          //
          // The decision is to send something that fits, because a refused packet cannot be fixed by
          // retrying: the message's rightContent is immutable and a retry replays the reserved
          // request, so an over-cap packet would fail the same way every time, and the student
          // cannot free the conversation by shrinking their document.
          //
          // So the workspace goes and the omission is declared in its place. Degraded rather than
          // silently emptied — the reader can tell a workspace we could not fit from one the student
          // never had, which an envelope-only packet could not express.
          if (built.overLimit) {
            console.warn(`FL context packet over cap: ${built.bytes} bytes; sending workspace as omitted`,
              {trace: envelope.traceId, turn});
            context = {
              schema_version: "clue.context_packet.v2",
              envelope: built.packet.envelope,
              ...(capabilityContext ? {capability_context: capabilityContext} : {}),
              ...(activityContext ? {activity_context: activityContext} : {}),
              workspace_state: {
                document_id: document.documentId,
                revision: document.revision,
                tiles: [],
                omitted: [
                  ...(built.packet.workspace_state?.omitted ?? []),
                  {kind: "workspace_over_cap", count: built.packet.workspace_state?.tiles.length || 1},
                ],
              },
            };
          }
        } else {
          // The envelope is the only section a packet cannot omit. A turn with no document to
          // describe is still a turn, and an envelope-only packet says "no workspace" rather than
          // inventing an empty one.
          context = {schema_version: "clue.context_packet.v2", envelope: buildEnvelope(envelope)};
          if (activityContext) context.activity_context = activityContext;
          if (capabilityContext) context.capability_context = capabilityContext;
        }
        if (utf8ByteLength(JSON.stringify(context)) > kMaxPacketBytes) {
          throw new Error("FL context exceeds the packet limit after workspace omission");
        }

        // Empty means the trigger path or the uid was missing, so there is no identity to key a
        // session on. Refusing is deliberate: any fallback here would either share one memory
        // between students or invent an identity, and both fail silently.
        const userId = args.resolveUserId(message);
        if (!userId) {
          throw new Error("cannot derive a tutor user id for this turn; refusing to start a session");
        }

        const request: FlChatArgs = {userId, prompt: String(message.text ?? ""), context,
          ...(parent.flSessionId ? {sessionId: parent.flSessionId} : {})};
        // A saved request already holds its route, so only a new one reads the switch.
        const learnTarget = parent.flProtocol === "learn-v1" ? parent.flLearnTarget :
          !parent.flSessionId && config.learn && await (args.learnNewSessions?.() ?? false) ? config.learn :
            undefined;
        if (learnTarget) {
          // Checked before anything is saved, so a missing credential is recorded as not dispatched,
          // which Retry can send once the credential is set.
          learnCredential(config, learnTarget);
          request.learn = prepareLearnIntent(learnTarget, request);
        }
        const parentUpdate: Record<string, unknown> = {flTurn: turn, flTraceId: traceId};
        return {version: 1, endpoint: config.baseUrl, solutionId: config.solutionId, request,
          serializedBody: serializeFlChatBody(request), parentUpdate};
      };
      // Production drain supplies persistence. The optional seam also permits isolated provider
      // tests without Firestore; no trigger path dispatches without the durable reservation.
      const prepared = persistence ? await persistence.reserve(prepare) : await prepare();
      if (prepared.version !== 1 || (!prepared.request.learn &&
          (prepared.endpoint !== config.baseUrl || prepared.solutionId !== config.solutionId)) ||
          prepared.request.userId !== args.resolveUserId(message)) {
        throw new FlDeliveryError("blocked", "FL_RESERVED_TARGET_CHANGED", undefined,
          "ForeverLearning pending request target changed; refusing dispatch");
      }
      if (parent.flProtocol === "learn-v1" && !prepared.request.learn) {
        throw new Error("Learn pending request target changed; refusing dispatch");
      }
      // A replayed request may have been dispatched by an earlier attempt, so this stays unconfirmed.
      if (prepared.request.learn) learnCredential(config, prepared.request.learn.target);
      const {context} = prepared.request;
      if (prepared.request.prompt.trim() === "/end" && !prepared.request.sessionId) {
        throw new FlDeliveryError("failed", "FL_NO_CONFIRMED_SESSION_TO_CLOSE");
      }
      // A Learn turn's checked reply can be shown before the rest of its turn arrives (see EarlyReply).
      const showEarly = persistence?.showEarly;
      const onRelease = prepared.request.learn && showEarly ? async (early: LearnEarlyReply) => showEarly({
        assistantText: early.text, ...(early.highlights.length ? {highlights: early.highlights} : {}),
        ...(early.safetyLevel ? {safetyLevel: early.safetyLevel} : {}), requestId: context.envelope.trace.request_id,
      }) : undefined;
      const raiseEarly = persistence?.raiseEarly;
      const onRaise = onRelease && raiseEarly ? async (level: SafetyLevel) => raiseEarly(level) : undefined;
      const stream = await chat(config, {...prepared.request, serializedBody: prepared.serializedBody,
        ...(onRelease ? {onRelease} : {}), ...(onRaise ? {onRaise} : {})});

      // `complete` is set by the stream's own `done` event, so its absence means the connection
      // ended before ForeverLearning said it had finished. Refusing here rather than further down
      // is deliberate: prose arrives token by token, so a dropped connection almost always leaves
      // a readable-looking fragment, and writing that would present a truncated answer as a
      // finished one — while advancing flTurn and persisting flSessionId, so the next turn would
      // continue from a turn that never happened. A failed turn is recoverable; a plausible
      // half-answer recorded as final is not.
      if (!stream.complete) {
        throw new FlDeliveryError("unknown", "FL_STREAM_INCOMPLETE", undefined,
          "ForeverLearning stream ended incomplete; refusing to record a partial turn");
      }

      // The prose part and the packet are separate parts of one stream and either can arrive
      // without the other. Losing the directives is not a reason to lose the reply.
      const response = parseResponsePacket(stream.display);
      const assistantText = replyText(stream, response);
      if (!assistantText) {
        // A turn that produced nothing is a failed turn. The drain's catch turns this into
        // status:"error", which clears the client's indicator honestly rather than writing an
        // empty assistant message the client renders as a finished answer.
        throw new FlDeliveryError("unknown", "FL_NO_REPLY", undefined,
          "ForeverLearning returned no reply for this turn");
      }
      const highlights = prepared.request.learn ? stream.learnHighlights ?? [] :
        response ? responseHighlights(response, context) : [];

      // Only now is any of this earned. status/lockedAt/error belong to the drain and a provider
      // that writes them corrupts the lock, so nothing here goes near them.
      const parentUpdate = {...prepared.parentUpdate};
      if (prepared.request.learn) {
        parentUpdate.flProtocol = "learn-v1";
        // The release that answered (see LearnConfig).
        parentUpdate.flLearnTarget = {...prepared.request.learn.target, ...stream.learnRelease};
      }

      if (parentUpdate.flTraceId === parent.flTraceId) delete parentUpdate.flTraceId;
      if (stream.sessionId && stream.sessionId !== parent.flSessionId) {
        parentUpdate.flSessionId = stream.sessionId;
      }
      // Read again rather than reserved: the raw workspace can approach Firestore's document
      // limit, and it is derived from the immutable message or the parent's own copy.
      const current = await readDocument(parent, message);
      if (current?.raw && current.raw !== parent.flContent) parentUpdate.flContent = current.raw;

      return {
        assistantText,
        ...(stream.sessionEnded ? {sessionClosed: true} : {}),
        requestId: context.envelope.trace.request_id,
        // Optional, not an empty array: a backend with nothing to point at says nothing, and the
        // client reads an omitted field the same as an empty one.
        ...(highlights.length ? {highlights} : {}),
        ...(stream.safetyLevel ? {safetyLevel: stream.safetyLevel} : {}),
        parentUpdate,
      };
    },
  };
}
