import {CollectionReference, DocumentData, DocumentReference, DocumentSnapshot, FieldValue, QueryDocumentSnapshot,
  Timestamp} from "firebase-admin/firestore";
import {ChatDelivery, deliveryMessage, kNewSessionMessage, readChatDelivery, recoveryAction}
  from "../../../shared/chat-delivery";
import {FlDeliveryError} from "./fl-delivery-error";
import {createTurnPersistence, readReservedSnapshot, ReservationReceipt} from "./turn-persistence";
import {FlChatArgs} from "./fl-client";

// Errors reserve() itself raises are FlDeliveryErrors and keep their own state (blocked).
const kNotDispatched = "FL_NOT_DISPATCHED";

// A new session keeps nothing of the old one: no id, trace, turn count or pinned target.
const droppedSession = () => ({flSessionId: FieldValue.delete(), flTraceId: FieldValue.delete(),
  flTurn: FieldValue.delete(), flProtocol: FieldValue.delete(), flLearnTarget: FieldValue.delete()});
const newSessionNotice = (owner: DocumentData, createdAt: FieldValue | Timestamp | number) => ({
  kind: "delivery", text: kNewSessionMessage, uid: owner.uid, context_id: owner.context_id,
  problemPath: owner.problemPath, createdAt, resolved: true,
});

// Learn confirmed the session closed: drop it and the request it refused, so the drain sends the same
// message as the first of a new session. False when another invocation already replaced or finished
// that request.
export async function reopenClosedSession(parentRef: DocumentReference, source: QueryDocumentSnapshot,
  refusedTurnKey: string): Promise<boolean> {
  const message = source.data();
  const pending = createTurnPersistence(source.ref, message);
  return parentRef.firestore.runTransaction(async (tx) => {
    const reserved = await tx.get(pending.ref);
    if (!reserved.exists || readReservedSnapshot<{request: FlChatArgs}>(reserved.data()!, source.ref.path, message)
      .request.learn?.turn.key !== refusedTurnKey) return false;
    tx.delete(pending.ref);
    // An interruption before the next reservation leaves a message that Retry can send.
    const delivery: ChatDelivery = {id: crypto.randomUUID(), messageId: source.id,
      state: "retryable", code: kNotDispatched};
    tx.set(parentRef, {...droppedSession(), delivery}, {merge: true});
    // Placed just before the student's message: that is where the new conversation starts. The rules
    // also accept a numeric createdAt, and Firestore orders numbers before timestamps, so the notice
    // keeps the message's type.
    const createdAt: Timestamp | number = message.createdAt;
    tx.set(parentRef.collection("messages").doc(`delivery-session-${source.id}`), newSessionNotice(message,
      typeof createdAt === "number" ? createdAt - 1 : Timestamp.fromMillis(createdAt.toMillis() - 1)));
    return true;
  });
}

// Marks a ForeverLearning request as pending on the parent and, through the returned receipt, on its
// reservation, in the transaction that saves the request.
export function pendingDeliveryReceipt(parentRef: DocumentReference, source: QueryDocumentSnapshot):
    ReservationReceipt {
  return (tx, snapshot) => {
    const request = (snapshot as {request?: FlChatArgs}).request;
    if (!request) return undefined;
    const delivery: ChatDelivery = {id: crypto.randomUUID(), messageId: source.id,
      state: "unknown", code: "FL_REQUEST_PENDING", requestId: request.context.envelope.trace.request_id};
    tx.set(parentRef, {delivery, status: "generating"}, {merge: true});
    return delivery;
  };
}

// Where a message's early reply is shown (drain.ts showEarly): one place for each message, so the final reply
// replaces it and a failure that ends the message can take it away.
export function earlyReplyRefOf(messages: CollectionReference, messageId: string): DocumentReference {
  return messages.doc(`reply-${messageId}`);
}

// Clients may write messages under any id, but only as kind user or recovery (firestore.rules), so an early
// assistant document at that id can only be the server's.
export function isEarlyReply(snapshot: DocumentSnapshot | undefined): boolean {
  return !!snapshot?.exists && snapshot.get("kind") === "assistant" && snapshot.get("early") === true;
}

export async function recordDeliveryFailure(parentRef: DocumentReference, source: QueryDocumentSnapshot,
  error: unknown): Promise<void> {
  const pending = createTurnPersistence(source.ref, source.data());
  const reserved = await pending.ref.get();
  // With no reservation the request was never dispatched, so a retry can rebuild it safely.
  const failure = error instanceof FlDeliveryError ? error : reserved.exists ?
    new FlDeliveryError("unknown", "FL_DELIVERY_UNCONFIRMED") : new FlDeliveryError("retryable", kNotDispatched);
  let snapshot;
  try {
    snapshot = reserved.exists ? JSON.parse(reserved.get("snapshotJson")) : undefined;
  } catch {/* fenced below */}
  const requestId = snapshot?.request?.context?.envelope?.trace?.request_id;
  const delivery: ChatDelivery = {id: crypto.randomUUID(), messageId: source.id,
    state: failure.state, code: failure.code, ...(requestId ? {requestId} : {})};
  const message = source.data();
  // A message that ends here loses its early reply (below); the level that reply showed, raised by any
  // safety_update, is kept on the notice so it is not lost with it.
  const ends = failure.state === "failed" || failure.state === "blocked";
  const earlyRef = earlyReplyRefOf(parentRef.collection("messages"), source.id);
  const earlySnap = ends ? await earlyRef.get() : undefined;
  const shown = isEarlyReply(earlySnap) ? earlySnap!.data() : undefined;
  const batch = parentRef.firestore.batch();
  batch.set(parentRef, {delivery, status: "error", lockedAt: FieldValue.delete()}, {merge: true});
  if (reserved.exists) batch.update(pending.ref, {failure: delivery});
  batch.set(parentRef.collection("messages").doc(`delivery-${source.id}`), {
    kind: "delivery", text: deliveryMessage(delivery.state, delivery.code), sourceMessageId: source.id,
    uid: message.uid, context_id: message.context_id, problemPath: message.problemPath,
    code: delivery.code, state: delivery.state, resolved: false, createdAt: FieldValue.serverTimestamp(),
    ...(shown?.safetyLevel ? {shownSafetyLevel: shown.safetyLevel} : {}),
  });
  // A message that ends here has no reply, so an early one comes down with the notice. One that can still be
  // recovered keeps it: the recovered reply has the same words and replaces it, early release or not.
  if (shown) batch.delete(earlyRef);
  await batch.commit();
}

// A recovery command is an immutable client intent, not a learner turn. A fresh delivery id
// makes a delayed/duplicate click stale after the next outcome. Admin-only processedAt consumes
// the control once, even when its original trigger is redelivered.
export async function prepareRecovery(parentRef: DocumentReference, controlRef?: DocumentReference): Promise<boolean> {
  return parentRef.firestore.runTransaction(async (tx) => {
    const parent = (await tx.get(parentRef)).data() ?? {};
    const delivery = readChatDelivery(parent.delivery);
    if (parent.delivery !== undefined && !delivery) throw new Error("Recovery state is invalid; support is required");
    // With a delivery recorded, release the lock and keep the fence; without one, the drain may run.
    const keepFence = () => {
      if (delivery) {
        tx.set(parentRef, {status: delivery.state === "closed" ? "idle" : "error",
          lockedAt: FieldValue.delete()}, {merge: true});
      }
      return !delivery;
    };
    if (!controlRef) return keepFence();
    const control = await tx.get(controlRef);
    const data = control.data();
    const valid = data && !data.processedAt && data.kind === "recovery" &&
      data.uid === parent.uid && data.context_id === parent.context_id && data.problemPath === parent.problemPath &&
      delivery && data.recoveryId === delivery.id && data.action === recoveryAction(delivery.state);
    if (!valid) {
      if (control.exists && !data?.processedAt) {
        tx.update(controlRef,
          {processedAt: FieldValue.serverTimestamp(), disposition: "stale_or_invalid"});
      }
      return keepFence();
    }
    const sourceRef = parentRef.collection("messages").doc(delivery.messageId);
    const source = await tx.get(sourceRef);
    if (!source.exists) throw new Error("Recovery source is missing");
    const pending = createTurnPersistence(sourceRef, source.data()!);
    const saved = await tx.get(pending.ref);
    const notDispatched = delivery.code === kNotDispatched && !saved.exists;
    if (data.action !== "new_session" && !notDispatched &&
        (!saved.exists || saved.get("failure.id") !== delivery.id)) {
      throw new Error("Recovery has no matching server-owned failure receipt");
    }
    tx.update(controlRef, {processedAt: FieldValue.serverTimestamp(), disposition: "accepted"});
    if (data.action === "retry") return true; // keep the fence until a new durable outcome
    if (data.action === "continue") {
      if (saved.get("failure.state") !== "failed") throw new Error("Uncertain work cannot be skipped");
      const snapshot = readReservedSnapshot<{parentUpdate: Record<string, unknown>}>(saved.data()!, sourceRef.path,
        source.data()!);
      const earned = snapshot.parentUpdate;
      const rightContent = source.get("rightContent");
      if (!Number.isInteger(earned?.flTurn) || typeof earned?.flTraceId !== "string") {
        throw new Error("Recovery reservation is invalid");
      }
      tx.set(parentRef, {flTurn: earned.flTurn, flTraceId: earned.flTraceId,
        ...(typeof rightContent === "string" && rightContent ? {flContent: rightContent} : {}),
        lastProcessedMessageId: source.id, lastProcessedCreatedAt: source.get("createdAt"),
        delivery: FieldValue.delete(), error: FieldValue.delete()}, {merge: true});
      tx.delete(pending.ref);
      tx.set(parentRef.collection("messages").doc(`delivery-${source.id}`),
        {resolved: true, resolution: "continued"}, {merge: true});
    } else {
      if (saved.exists) throw new Error("Pending work cannot be bypassed by starting a new session");
      tx.set(parentRef, {...droppedSession(),
        delivery: FieldValue.delete(), error: FieldValue.delete()}, {merge: true});
      tx.set(parentRef.collection("messages").doc(`delivery-${control.id}`),
        newSessionNotice(parent, FieldValue.serverTimestamp()));
    }
    return true;
  });
}
