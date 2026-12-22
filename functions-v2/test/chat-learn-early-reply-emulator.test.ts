// An early reply lands where the turn's final reply will, and the turn's own commit replaces it: one reply for the
// student either way. A failure that can still be recovered keeps it (replaying the saved request gives the same
// words); a failure that ends the message takes it away with the notice. Firestore emulator, a fake provider.
import {deleteApp, initializeApp} from "firebase-admin/app";
import {FieldValue, getFirestore} from "firebase-admin/firestore";
import {DrainContext, processAndDrain} from "../src/chat/drain";
import {TurnResult, TutorProvider, TurnPersistence} from "../src/chat/provider";
import {FlDeliveryError, RecordedDeliveryError} from "../src/chat/fl-delivery-error";
import {createTurnPersistence} from "../src/chat/turn-persistence";

const app = initializeApp({projectId: "demo-clue-early-reply"});
const kConversation = "testSupport/isolated/scopes/early-reply/chatTutor/conv1";
const owner = {uid: "student-1", context_id: "class-hash-1", problemPath: "sas/1/1"};

type Step = (persistence: TurnPersistence) => Promise<TurnResult>;
// Like the real provider, it saves the request before dispatch, which is the only way a reply is released early.
const reserve = (persistence: TurnPersistence) => persistence.reserve(async () => ({body: "saved"}));
function provider(step: Step): TutorProvider {
  return {processTurn: async (_parent, _message, persistence) => {
    await reserve(persistence!);
    return step(persistence!);
  }};
}
function makeCtx(p: TutorProvider): DrainContext {
  const parentRef = getFirestore().doc(kConversation);
  return {parentRef, messagesCol: parentRef.collection("messages"), provider: p};
}
async function queue() {
  const ref = getFirestore().doc(kConversation).collection("messages").doc("question-1");
  await ref.set({...owner, kind: "user", provider: "foreverlearning", text: "Is the servo broken?",
    createdAt: FieldValue.serverTimestamp()});
  return ref.id;
}
async function messages() {
  return (await getFirestore().doc(kConversation).collection("messages").get()).docs;
}
const early = {assistantText: "Your 1 is already at the top.", safetyLevel: "clear" as const, requestId: "trace-t1"};

async function clear() {
  const conversation = getFirestore().doc(kConversation);
  for (const id of ["question-1", "question-2", "reply-question-1"]) {
    await createTurnPersistence(conversation.collection("messages").doc(id), {}).ref.delete();
  }
  await getFirestore().recursiveDelete(conversation);
}
beforeEach(clear);
afterAll(async () => {
  await clear();
  await deleteApp(app);
});

test("the early reply is visible during the turn, and the final reply replaces it in place", async () => {
  const id = await queue();
  let duringTurn: FirebaseFirestore.DocumentData | undefined;
  await processAndDrain(makeCtx(provider(async (persistence) => {
    await persistence.showEarly!(early);
    await persistence.showEarly!({...early, assistantText: "a second call is ignored"});
    duringTurn = (await getFirestore().doc(`${kConversation}/messages/reply-${id}`).get()).data();
    return {assistantText: early.assistantText, safetyLevel: "warning", requestId: "trace-t1", parentUpdate: {}};
  })));
  expect(duringTurn).toMatchObject({kind: "assistant", userText: early.assistantText, safetyLevel: "clear",
    early: true, uid: "student-1", sourceMessageId: id});
  const replies = (await messages()).filter((doc) => doc.get("kind") === "assistant");
  expect(replies.map((doc) => doc.id)).toEqual([`reply-${id}`]);
  expect(replies[0].get("early")).toBeUndefined();
  expect(replies[0].get("safetyLevel")).toBe("warning");
  expect(replies[0].get("userText")).toBe(early.assistantText);
});

test("a failure that can still be recovered keeps the early reply beside its notice", async () => {
  const id = await queue();
  await expect(processAndDrain(makeCtx(provider(async (persistence) => {
    await persistence.showEarly!(early);
    throw new FlDeliveryError("unknown", "FL_LEARN_STREAM_UNCONFIRMED");
  })))).rejects.toBeInstanceOf(RecordedDeliveryError);
  const docs = await messages();
  expect(docs.find((doc) => doc.id === `reply-${id}`)?.get("early")).toBe(true);
  expect(docs.find((doc) => doc.id === `delivery-${id}`)?.get("state")).toBe("unknown");
});

test("a later raise reaches the early reply at once, and a lower level never replaces it", async () => {
  const id = await queue();
  let duringTurn: FirebaseFirestore.DocumentData | undefined;
  await processAndDrain(makeCtx(provider(async (persistence) => {
    await persistence.showEarly!(early);
    await persistence.raiseEarly!("warning");
    await persistence.raiseEarly!("watch");
    duringTurn = (await getFirestore().doc(`${kConversation}/messages/reply-${id}`).get()).data();
    return {assistantText: early.assistantText, safetyLevel: "warning", requestId: "trace-t1", parentUpdate: {}};
  })));
  expect(duringTurn).toMatchObject({early: true, safetyLevel: "warning"});
});

test("a message that ends after a raise keeps the level its early reply carried on its notice", async () => {
  const id = await queue();
  await expect(processAndDrain(makeCtx(provider(async (persistence) => {
    await persistence.showEarly!(early);
    await persistence.raiseEarly!("critical");
    throw new FlDeliveryError("failed", "REQUEST_FAILED");
  })))).rejects.toBeInstanceOf(RecordedDeliveryError);
  const docs = await messages();
  expect(docs.some((doc) => doc.id === `reply-${id}`)).toBe(false);
  expect(docs.find((doc) => doc.id === `delivery-${id}`)?.get("shownSafetyLevel")).toBe("critical");
});

test.each(["failed", "blocked"] as const)("a %s message loses its early reply, which the notice replaces",
  async (state) => {
    const id = await queue();
    await expect(processAndDrain(makeCtx(provider(async (persistence) => {
      await persistence.showEarly!(early);
      throw new FlDeliveryError(state, "REQUEST_FAILED");
    })))).rejects.toBeInstanceOf(RecordedDeliveryError);
    const docs = await messages();
    expect(docs.some((doc) => doc.id === `reply-${id}`)).toBe(false);
    expect(docs.find((doc) => doc.id === `delivery-${id}`)?.data())
      .toMatchObject({state, shownSafetyLevel: "clear"});
  });

test("a question asked after the early reply stays below the reply once the turn commits", async () => {
  const id = await queue();
  const messagesCol = getFirestore().doc(kConversation).collection("messages");
  await processAndDrain(makeCtx({processTurn: async (_parent, message, persistence) => {
    await reserve(persistence!);
    if (message.text === "And the gripper?") return {assistantText: "It clamps.", parentUpdate: {}};
    await persistence!.showEarly!(early);
    await messagesCol.doc("question-2").set({...owner, kind: "user", provider: "foreverlearning",
      text: "And the gripper?", createdAt: FieldValue.serverTimestamp()});
    return {assistantText: early.assistantText, requestId: "trace-t1", parentUpdate: {}};
  }}));
  const ordered = (await messagesCol.orderBy("createdAt").get()).docs.map((doc) => doc.id);
  expect(ordered.slice(0, 3)).toEqual([id, `reply-${id}`, "question-2"]);
  expect(ordered).toHaveLength(4);
});

// The first attempt shows the early reply and fails in a way that can be recovered; the student then retries.
async function failThenRetry(first: Step, retry: Step) {
  const id = await queue();
  await expect(processAndDrain(makeCtx(provider(async (persistence) => {
    await first(persistence);
    throw new FlDeliveryError("unknown", "FL_LEARN_STREAM_UNCONFIRMED");
  })))).rejects.toBeInstanceOf(RecordedDeliveryError);
  const parentRef = getFirestore().doc(kConversation);
  // A retry control is accepted only from the conversation's owner.
  await parentRef.set(owner, {merge: true});
  const recoveryRef = parentRef.collection("messages").doc("recovery-1");
  await recoveryRef.set({...owner, kind: "recovery", provider: "foreverlearning", action: "retry",
    recoveryId: (await parentRef.get()).get("delivery.id"), createdAt: FieldValue.serverTimestamp()});
  await processAndDrain({...makeCtx(provider(retry)), recoveryRef});
  const replies = (await messages()).filter((doc) => doc.get("kind") === "assistant");
  expect(replies.map((doc) => doc.id)).toEqual([`reply-${id}`]);
  expect(replies[0].get("early")).toBeUndefined();
  return replies[0];
}
const showsEarly = (level?: "warning" | "critical"): Step => async (persistence) => {
  await persistence.showEarly!(early);
  if (level) await persistence.raiseEarly!(level);
  return {assistantText: "", parentUpdate: {}};
};
const answers = (safetyLevel: "unknown" | "clear" | "warning", requestId = "trace-t1"): Step => async () =>
  ({assistantText: early.assistantText, safetyLevel, requestId, parentUpdate: {}});

test("a recovered retry with no early release replaces the early reply rather than adding a second", async () => {
  const reply = await failThenRetry(showsEarly(), answers("clear"));
  expect(reply.get("userText")).toBe(early.assistantText);
});

test("a retry that releases the reply again keeps the shown reply's createdAt and raised level", async () => {
  const ref = getFirestore().doc(`${kConversation}/messages/reply-question-1`);
  let first: FirebaseFirestore.DocumentData | undefined;
  let duringRetry: FirebaseFirestore.DocumentData | undefined;
  const reply = await failThenRetry(async (persistence) => {
    await showsEarly("warning")(persistence);
    first = (await ref.get()).data();
    return {assistantText: "", parentUpdate: {}};
  }, async (persistence) => {
    await persistence.showEarly!(early);
    duringRetry = (await ref.get()).data();
    return answers("clear")(persistence);
  });
  expect(duringRetry).toMatchObject({early: true, safetyLevel: "warning"});
  expect(duringRetry!.createdAt.isEqual(first!.createdAt)).toBe(true);
  expect(reply.get("createdAt").isEqual(first!.createdAt)).toBe(true);
  expect(reply.get("safetyLevel")).toBe("warning");
});

test("a retry that releases the reply at a higher level raises the shown reply", async () => {
  let duringRetry: FirebaseFirestore.DocumentData | undefined;
  await failThenRetry(showsEarly(), async (persistence) => {
    await persistence.showEarly!({...early, safetyLevel: "warning"});
    duringRetry = (await getFirestore().doc(`${kConversation}/messages/reply-question-1`).get()).data();
    return answers("warning")(persistence);
  });
  expect(duringRetry).toMatchObject({early: true, safetyLevel: "warning"});
});

test("a recovered reply keeps a level raised on its early reply that its own stream did not repeat", async () => {
  const reply = await failThenRetry(showsEarly("critical"), answers("clear"));
  expect(reply.get("safetyLevel")).toBe("critical");
});

test("a recovered reply that Learn did not evaluate keeps the clear level its early reply carried", async () => {
  const reply = await failThenRetry(showsEarly(), answers("unknown"));
  expect(reply.get("safetyLevel")).toBe("clear");
});

test("a recovered reply from another request takes its own level, not the early reply's", async () => {
  const reply = await failThenRetry(showsEarly("critical"), answers("clear", "trace-t2"));
  expect(reply.get("safetyLevel")).toBe("clear");
});

// A client may write a user message under any id, including the one an early reply would take.
async function queueAtReplyId(id: string) {
  const ref = getFirestore().doc(kConversation).collection("messages").doc(`reply-${id}`);
  await ref.set({...owner, kind: "user", provider: "foreverlearning", text: "Another question",
    createdAt: FieldValue.serverTimestamp()});
  return ref;
}

test("a client message at the early reply's id is neither shown over nor replaced by the turn's reply", async () => {
  const id = await queue();
  const occupant = await queueAtReplyId(id);
  const before = (await occupant.get()).data();
  await processAndDrain(makeCtx(provider(async (persistence) => {
    await persistence.showEarly!({...early, safetyLevel: "warning"});
    await persistence.raiseEarly!("critical");
    return {assistantText: early.assistantText, requestId: "trace-t1", parentUpdate: {}};
  })));
  expect((await occupant.get()).data()).toEqual(before);
  const replies = (await messages()).filter((doc) => doc.get("kind") === "assistant");
  expect(replies.filter((doc) => doc.get("sourceMessageId") === id)).toHaveLength(1);
});

test("a failure that ends the message leaves a client message at the early reply's id alone", async () => {
  const id = await queue();
  const occupant = await queueAtReplyId(id);
  const before = (await occupant.get()).data();
  await expect(processAndDrain(makeCtx(provider(async (persistence) => {
    await persistence.showEarly!(early);
    throw new FlDeliveryError("failed", "REQUEST_FAILED");
  })))).rejects.toBeInstanceOf(RecordedDeliveryError);
  expect((await occupant.get()).data()).toEqual(before);
  expect((await getFirestore().doc(`${kConversation}/messages/delivery-${id}`).get()).get("shownSafetyLevel"))
    .toBeUndefined();
});

test("a turn with no early reply writes its reply under a new id", async () => {
  const id = await queue();
  await processAndDrain(makeCtx(provider(async () => ({assistantText: "A reply.", parentUpdate: {}}))));
  const replies = (await messages()).filter((doc) => doc.get("kind") === "assistant");
  expect(replies).toHaveLength(1);
  expect(replies[0].id).not.toBe(`reply-${id}`);
});
