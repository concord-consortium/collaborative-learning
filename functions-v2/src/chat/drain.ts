// Chat-tutor drain engine — the lock + drain + per-turn processing logic, separated from the
// trigger wiring in ../chat-tutor.ts. This module imports firebase-admin and the TutorProvider
// type, never firebase-functions, so the drain/lock logic runs against the Firestore emulator
// with a fake provider and no trigger.
//
// Uses the modular firebase-admin/firestore imports (not admin.firestore.FieldValue etc.): the
// functions emulator proxies the firebase-admin module and the namespace statics come through
// undefined there, while the modular entry points work in both the emulator and production.
import {
  CollectionReference, DocumentData, DocumentReference, FieldPath as FirestoreFieldPath, FieldValue,
  Query, QueryDocumentSnapshot, Timestamp, getFirestore,
} from "firebase-admin/firestore";

import {EarlyReply, TurnResult, TutorProvider} from "./provider";
import {SafetyLevel, safetyRank} from "../../../shared/chat-tutor-safety";
import {createTurnPersistence} from "./turn-persistence";
import {earlyReplyRefOf, isEarlyReply, pendingDeliveryReceipt, prepareRecovery, recordDeliveryFailure,
  reopenClosedSession} from "./delivery-recovery";
import {FlDeliveryError, FlSessionClosedError, RecordedDeliveryError} from "./fl-delivery-error";
import {canStartConversation, hasChatOwner, kChatOwnerFields, sameChatOwner} from "../../../shared/chat-ownership";

class ChatOwnershipError extends Error {}

function requiresChatOwner(parentRef: DocumentReference, parent: DocumentData): boolean {
  return parentRef.path.startsWith("authed/") || parent.uid !== undefined;
}

// reclaim a lock whose owner crashed mid-drain, so a conversation can't wedge forever.
// INVARIANT: STALE_LOCK_MS must exceed the trigger's configured timeoutSeconds, or a still-running
// slow drain could be reclaimed by a racing trigger → two concurrent drains. A test asserts it.
export const STALE_LOCK_MS = 5 * 60 * 1000;
// One drain query page. NOTE: function-written assistant docs (kind filtered out in JS) carry a
// later serverTimestamp() than still-queued older messages, so during a deep backlog they
// accumulate ahead of the cursor and can fill the whole limit(DRAIN_BATCH) window — an empty
// `pending` in a full window is therefore NOT proof the queue is empty. The idle branch handles
// this with an explicit window-saturation guard.
const DRAIN_BATCH = 200;
// Safety valve against a pathological drain loop (see the throw at the end of processAndDrain).
const MAX_DRAIN_TURNS = 100;

type MsgSnap = QueryDocumentSnapshot;
type ParentRef = DocumentReference;
type MsgCol = CollectionReference;

export interface DrainContext {
  parentRef: ParentRef;
  messagesCol: MsgCol;
  // which tutor backend answers a turn; the drain itself is vendor-agnostic
  provider: TutorProvider;
  recoveryRef?: DocumentReference;
  // Set by the trigger, whose network budget covers one turn: a later queued message is handed to a
  // fresh invocation instead of starting with what is left of this one's.
  handOffLaterTurns?: boolean;
}

// kChatOwnerFields (shared/chat-ownership.ts) feeds both pickOwnerFields and this guard, so a field
// added there is protected in both.
// Parent-doc fields the drain owns; a provider may write anything EXCEPT these.
//
// A provider returns a plain field map that gets merged into the parent doc, so the boundary needs
// enforcing rather than stating. The lock is the sharp edge: acquireLock proceeds on any status
// that is not "generating", so a provider writing status:"idle" would release the lock while its
// own invocation is still draining and let a racing trigger process the same backlog concurrently.
// The owner stamp is what the client's owner-only read rule keys on, and the cursor decides which
// messages are already answered.
//
// Providers stay free to add their own fields (a session id, an install flag) without touching
// this file — the rule is only that they cannot touch the drain's.
const kDrainOwnedParentFields = new Set<string>([
  "status", "lockedAt", "error", "delivery",
  "lastProcessedCreatedAt", "lastProcessedMessageId",
  ...kChatOwnerFields,
]);

// Throwing (rather than dropping the offending keys) is deliberate: a provider reaching for these
// is a bug in that provider, and the catch in ../chat-tutor.ts turns this into status:"error"
// with the cursor unadvanced, which is loud and recoverable. Silently filtering would leave the
// provider believing it had persisted something. The message names the offending fields so a
// production log says which provider reached where.
function assertProviderOwnsFields(parentUpdate: Record<string, unknown>): void {
  const trespassing = Object.keys(parentUpdate).filter((key) => kDrainOwnedParentFields.has(key));
  if (trespassing.length > 0) {
    throw new Error(`provider returned drain-owned parent fields: ${trespassing.join(", ")}`);
  }
}

// Copied off the triggering message onto function-written docs (assistant messages, the
// function-created parent). This is the only channel through which the parent gets its stamp.
export function pickOwnerFields(data: DocumentData | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of kChatOwnerFields) {
    if (data?.[field] !== undefined) out[field] = data[field];
  }
  return out;
}

// Takes the whole TurnResult rather than a backend's own reply type: the assistant doc is the
// drain's to shape, and every field on it has to come through the provider seam to get here.
//
// `highlights` is omitted rather than written as an empty array: most replies point at nothing, a
// backend that cannot produce them omits them entirely, and the client treats absent and empty the
// same way.
export function buildAssistantDoc(
  result: TurnResult, ownerFields: Record<string, unknown>
): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    kind: "assistant",
    userText: result.assistantText,
    createdAt: FieldValue.serverTimestamp(),
    ...ownerFields,
  };
  if (result.highlights?.length) doc.highlights = result.highlights;
  if (result.safetyLevel) doc.safetyLevel = result.safetyLevel;
  return doc;
}

// The side effects of processing one message, for the caller to commit atomically with the
// cursor advance.
interface UnitResult {
  // written even for a userText:null reply so the client's "awaiting" indicator clears
  assistant: Record<string, unknown>;
  // parent-doc fields the provider earned this turn (conversation/session ids, flags, seq)
  parentUpdate: Record<string, unknown>;
  pendingRequestRef?: DocumentReference;
  sessionClosed?: boolean;
}

// Process one user message: hand the provider the current parent state + the message, and RETURN
// the resulting writes (assistant doc + parent updates). The caller commits them in ONE batch
// together with the cursor advance, so a crash between the reply and the cursor can't leave a
// duplicate assistant doc.
async function processUnit(ctx: DrainContext, doc: MsgSnap): Promise<UnitResult> {
  const {parentRef, provider} = ctx;
  const data = doc.data();
  const ownerFields = pickOwnerFields(data);

  // Per-conversation state is read fresh each turn (no in-memory state). The lock serializes
  // turns, so a provider's seq increment can't race across invocations.
  const parent = (await parentRef.get()).data() ?? {};
  if (requiresChatOwner(parentRef, parent) && !sameChatOwner(parent, data)) {
    throw new ChatOwnershipError("CHAT_OWNER_MISMATCH");
  }
  const persistence = createTurnPersistence(doc.ref, data, pendingDeliveryReceipt(parentRef, doc));
  // An early reply lands where the final one will (earlyReplyRefOf) and is marked early until the turn commits.
  let earlyReplyRef: DocumentReference | undefined;
  const showEarly = async (reply: EarlyReply) => {
    if (earlyReplyRef) return;
    const ref = earlyReplyRef = earlyReplyRefOf(ctx.messagesCol, doc.id);
    const early = buildAssistantDoc({...reply, parentUpdate: {}}, ownerFields);
    if (reply.requestId) {
      early.providerRequestId = reply.requestId;
      early.sourceMessageId = doc.id;
    }
    // A retry may release the same reply again: the one already shown keeps its createdAt and any raised level.
    await ref.firestore.runTransaction(async (tx) => {
      const shown = await tx.get(ref);
      if (!shown.exists) {
        tx.set(ref, {...early, early: true});
      } else if (isEarlyReply(shown) && safetyRank(reply.safetyLevel) > safetyRank(shown.get("safetyLevel"))) {
        tx.update(ref, {safetyLevel: reply.safetyLevel});
      }
    });
  };
  // Raise-only, and only while the reply is still early: the turn's commit carries its final level itself.
  const raiseEarly = async (level: SafetyLevel) => {
    const ref = earlyReplyRef;
    if (!ref) return;
    await ref.firestore.runTransaction(async (tx) => {
      const shown = await tx.get(ref);
      if (!isEarlyReply(shown) || safetyRank(level) <= safetyRank(shown.get("safetyLevel"))) return;
      tx.update(ref, {safetyLevel: level});
    });
  };
  const turnResult = await provider.processTurn(parent, data, {reserve: persistence.reserve, showEarly, raiseEarly});
  const {parentUpdate} = turnResult;
  assertProviderOwnsFields(parentUpdate);

  // Stamp owner fields so the client's owner-only onSnapshot can read the reply; write even a
  // null-text assistant doc so the client's "awaiting" indicator clears.
  const assistant = buildAssistantDoc(turnResult, ownerFields);
  if (turnResult.requestId) {
    assistant.providerRequestId = turnResult.requestId;
    assistant.sourceMessageId = doc.id;
  }

  return {assistant, parentUpdate, sessionClosed: turnResult.sessionClosed,
    ...(persistence.reserved ? {pendingRequestRef: persistence.ref} : {})};
}

// The drain's own order: createdAt, then document id.
function cursorIsPast(parent: DocumentData | undefined, message: MsgSnap): boolean {
  const at: Timestamp | undefined = parent?.lastProcessedCreatedAt;
  const id: unknown = parent?.lastProcessedMessageId;
  const messageAt: Timestamp | undefined = message.get("createdAt");
  if (typeof at?.toMillis !== "function" || typeof id !== "string" || typeof messageAt?.toMillis !== "function") {
    return false;
  }
  const order = at.toMillis() - messageAt.toMillis() || at.nanoseconds - messageAt.nanoseconds;
  return order > 0 || (order === 0 && id > message.id);
}

export async function processAndDrain(ctx: DrainContext): Promise<void> {
  const {parentRef, messagesCol} = ctx;
  const db = getFirestore();
  const FieldPath = FirestoreFieldPath;
  if (!await prepareRecovery(parentRef, ctx.recoveryRef)) return;

  // order on (createdAt, __name__) so the cursor is deterministic even when messages share a
  // serverTimestamp() millisecond; range-only (no kind filter) so it needs NO composite index —
  // `kind` is filtered in JS below.
  const afterCursorQuery = (cursor: MsgSnap | null) => {
    let q: Query = messagesCol
      .orderBy("createdAt")
      .orderBy(FieldPath.documentId())
      .limit(DRAIN_BATCH);
    if (cursor) q = q.startAfter(cursor);
    return q;
  };
  const isPending = (d: MsgSnap) => d.get("kind") === "user";

  // Load the persisted cursor so a cold start / re-trigger continues where the last invocation
  // stopped.
  const p0 = (await parentRef.get()).data() ?? {};
  let lastSnap: MsgSnap | null = null;
  if (p0.lastProcessedMessageId) {
    const cursorSnap = await messagesCol.doc(p0.lastProcessedMessageId).get();
    if (cursorSnap.exists) lastSnap = cursorSnap as MsgSnap;
  }

  let reopenedFor: string | undefined;
  let answered = 0;
  for (let i = 0; i < MAX_DRAIN_TURNS; i++) {
    const batch = await afterCursorQuery(lastSnap).get();
    const pending = batch.docs.filter(isPending);

    if (pending.length === 0) {
      // Window saturated with non-pending (assistant) docs? A FULL window with no pending doc is
      // not proof the queue is empty — a genuinely-pending message could sit at position
      // DRAIN_BATCH+1 behind the accumulated assistant docs. So don't idle: advance the
      // IN-MEMORY scan cursor past this block (do NOT persist it — an assistant-doc cursor would
      // skip older-timestamped pending messages) and keep scanning until a partial window proves
      // the tail is reached.
      if (batch.docs.length === DRAIN_BATCH) {
        lastSnap = batch.docs[batch.docs.length - 1];
        continue;
      }
      // atomic idle: re-read the after-cursor query INSIDE the transaction; commit idle only if
      // it is still empty (and not saturated). A message committed into the range forces the
      // idle-commit to serialize/retry, so a message that arrives while its own trigger backs
      // off on "generating" is never orphaned.
      const wentIdle = await db.runTransaction(async (tx) => {
        const check = await tx.get(afterCursorQuery(lastSnap));
        if (check.docs.length === DRAIN_BATCH) return false; // saturated race → keep draining
        const stillPending = check.docs.filter(isPending);
        if (stillPending.length > 0) return false;
        tx.set(parentRef, {
          status: "idle",
          lockedAt: FieldValue.delete(),
        }, {merge: true});
        return true;
      });
      if (wentIdle) return;
      continue; // a message landed during the check → keep draining
    }

    const next = pending[0];
    // A message whose session was just reopened is finished in this invocation, as a saved request is.
    if (ctx.handOffLaterTurns && answered > 0 && next.id !== reopenedFor && await handOff(parentRef, next)) return;
    try {
      const {assistant, parentUpdate, pendingRequestRef, sessionClosed} = await processUnit(ctx, next);

      lastSnap = next;
      // Reply, earned session state, cursor and removal of the reservation commit atomically.
      // A pre-commit crash retains the exact request for replay; a post-commit duplicate skips it.
      const writeBatch = db.batch();
      // exists: a second drain of the same message fails here instead of writing a second reply.
      if (pendingRequestRef) writeBatch.delete(pendingRequestRef, {exists: true});
      const noticeRef = messagesCol.doc(`delivery-${next.id}`);
      if ((await noticeRef.get()).exists) {
        writeBatch.set(noticeRef, {resolved: true, resolution: "recovered"}, {merge: true});
      }
      // An early reply, shown by this attempt or by one that failed and was retried, is replaced in place. It
      // keeps its createdAt, so it stays above any question asked after it, and, when it came from the same
      // request, any level raised on it that this attempt's stream did not repeat.
      const earlyReplyRef = earlyReplyRefOf(messagesCol, next.id);
      // Only a dispatched request can be released early, and dispatch always follows a reservation.
      const early = pendingRequestRef ? await earlyReplyRef.get() : undefined;
      if (isEarlyReply(early)) {
        const shownLevel = early!.get("safetyLevel");
        const sameRequest = !!assistant.providerRequestId &&
          early!.get("providerRequestId") === assistant.providerRequestId;
        writeBatch.set(earlyReplyRef, {...assistant, createdAt: early!.get("createdAt"),
          ...(sameRequest && safetyRank(shownLevel) > safetyRank(assistant.safetyLevel) ?
            {safetyLevel: shownLevel} : {})});
      } else {
        writeBatch.set(messagesCol.doc(), assistant);
      }
      writeBatch.set(parentRef, {
        ...parentUpdate,
        lastProcessedCreatedAt: next.get("createdAt"),
        lastProcessedMessageId: next.id,
        error: FieldValue.delete(),
        delivery: sessionClosed ? {id: crypto.randomUUID(), messageId: next.id, state: "closed",
          code: "FL_SESSION_CLOSED", requestId: assistant.providerRequestId} : FieldValue.delete(),
        ...(sessionClosed ? {status: "idle", lockedAt: FieldValue.delete()} : {}),
      }, {merge: true});
      await writeBatch.commit();
      answered++;
      if (sessionClosed) return;
    } catch (error) {
      if (error instanceof ChatOwnershipError) {
        // A mismatched message with no reservation is rejected and the cursor advances past it in the
        // same transaction, so it cannot trap the owner. One with a reservation stops the drain (below).
        await db.runTransaction(async (tx) => {
          const parent = (await tx.get(parentRef)).data();
          const reserved = await tx.get(createTurnPersistence(next.ref, next.data()).ref);
          if (!parent || !hasChatOwner(parent)) throw error;
          // A reservation may already have external work/expense. Do not skip it
          // or delete its evidence: ownership reconciliation then requires operator support.
          if (reserved.exists) throw new Error("Reserved message ownership mismatch; support is required");
          tx.update(next.ref, {rejectedAt: FieldValue.serverTimestamp(), rejectionCode: "CHAT_OWNER_MISMATCH"});
          tx.set(messagesCol.doc(`delivery-${next.id}`), {
            ...pickOwnerFields(parent), kind: "delivery", resolved: true, resolution: "rejected",
            text: "A message that did not belong to this conversation was rejected.",
            code: "CHAT_OWNER_MISMATCH", createdAt: FieldValue.serverTimestamp(),
          });
          tx.update(parentRef, {lastProcessedCreatedAt: next.get("createdAt"), lastProcessedMessageId: next.id});
        });
        lastSnap = next;
        continue;
      }
      // Once for each message: a second close in a row is recorded below as retryable, and each Retry
      // can reopen once more.
      if (error instanceof FlSessionClosedError && reopenedFor !== next.id) {
        reopenedFor = next.id;
        if (!await reopenClosedSession(parentRef, next, error.turnKey)) return;
        continue; // the same message, now the first of a new session
      }
      const parent = (await parentRef.get()).data();
      // A lost Firestore acknowledgement is not a failed turn if the atomic delivery batch landed.
      // A cursor already past this message means another invocation has taken over the drain.
      if (parent?.lastProcessedMessageId === next.id) {
        if (parent.delivery?.state === "closed") return;
        answered++;
        continue;
      }
      if (cursorIsPast(parent, next)) return;
      if ((parent?.provider ?? next.get("provider")) === "foreverlearning") {
        const recorded = error instanceof FlSessionClosedError ?
          new FlDeliveryError("retryable", "FL_LEARN_SESSION_CLOSED", 403) : error;
        await recordDeliveryFailure(parentRef, next, recorded);
        throw new RecordedDeliveryError(error);
      }
      throw error;
    }
  }

  // Pathological drain length. Throw so the catch sets status:"error" (self-heals — acquire
  // proceeds on anything != "generating"); the persisted cursor means the next trigger
  // continues in order. Self-healing assumes no recorded delivery; under ForeverLearning a recorded
  // delivery keeps the drain stopped until a recovery control.
  throw new Error("chat drain exceeded MAX_DRAIN_TURNS");
}

// Hands the next message to its own trigger (see "Durable FL requests" in docs/fl-integration.md).
// False for a saved message or one another owner's lock would refuse: the caller drains those here.
async function handOff(parentRef: ParentRef, next: MsgSnap): Promise<boolean> {
  return getFirestore().runTransaction(async (tx) => {
    const parent = (await tx.get(parentRef)).data() ?? {};
    if (requiresChatOwner(parentRef, parent) && !sameChatOwner(parent, next.data())) return false;
    const reserved = await tx.get(createTurnPersistence(next.ref, next.data()).ref);
    if (reserved.exists) return false;
    tx.update(next.ref, {drainHandedOffAt: FieldValue.serverTimestamp()});
    tx.set(parentRef, {status: "idle", lockedAt: FieldValue.delete()}, {merge: true});
    return true;
  });
}

// acquire the per-conversation lock: compare-and-set idle→generating in a transaction,
// reclaiming a stale lock (owner crashed mid-drain). Returns true if this invocation won the
// lock. Exported so the single-in-flight + stale-reclaim behavior is testable against the
// emulator.
export async function acquireLock(
  parentRef: ParentRef, ownerFields: Record<string, unknown>, allowCreate = true
): Promise<boolean> {
  const db = getFirestore();
  return db.runTransaction(async (tx) => {
    const p = await tx.get(parentRef);
    const parent = p.data() ?? {};
    if (!p.exists && !allowCreate) return false;
    if (p.exists && requiresChatOwner(parentRef, parent) && !sameChatOwner(parent, ownerFields)) return false;
    if (!p.exists && parentRef.path.startsWith("authed/") &&
        (!hasChatOwner(ownerFields) ||
         !canStartConversation(parentRef.id, String(ownerFields.uid)))) return false;
    const status = p.data()?.status ?? "idle";
    const lockedAtMs = p.data()?.lockedAt?.toMillis?.() ?? 0;
    const stale = Date.now() - lockedAtMs > STALE_LOCK_MS;
    if (status === "generating" && !stale) return false; // genuinely busy → back off
    // status/lockedAt are FUNCTION-OWNED (admin write, bypasses rules). If the parent doesn't
    // exist yet, also stamp owner fields so the client can READ it (status indicator / reload).
    const ownerInit = p.exists ? {} : ownerFields;
    tx.set(parentRef, {
      status: "generating",
      lockedAt: FieldValue.serverTimestamp(),
      ...ownerInit,
    }, {merge: true});
    return true;
  });
}
