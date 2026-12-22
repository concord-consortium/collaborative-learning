// An early reply lands where the turn's final reply will, and the turn's own commit replaces it: one reply for the
// student either way. A failure that can still be recovered keeps it (the recovered reply is the same words); a
// failure that ends the message takes it away with the notice. Firestore emulator, a fake provider.
import {deleteApp, initializeApp} from "firebase-admin/app";
import {FieldValue, getFirestore} from "firebase-admin/firestore";
import {DrainContext, processAndDrain} from "../src/chat/drain";
import {TurnResult, TutorProvider, TurnPersistence} from "../src/chat/provider";
import {FlDeliveryError, RecordedDeliveryError} from "../src/chat/fl-delivery-error";

const app = initializeApp({projectId: "demo-clue-early-reply"});
const kConversation = "testSupport/isolated/scopes/early-reply/chatTutor/conv1";
const owner = {uid: "student-1", context_id: "class-hash-1", problemPath: "sas/1/1"};

type Step = (persistence: TurnPersistence) => Promise<TurnResult>;
function provider(step: Step): TutorProvider {
  return {processTurn: async (_parent, _message, persistence) => step(persistence!)};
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

beforeEach(async () => {
  await getFirestore().recursiveDelete(getFirestore().doc(kConversation));
});
afterAll(async () => {
  await getFirestore().recursiveDelete(getFirestore().doc(kConversation));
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

test("a message that ends after a raise keeps the level the student was shown on its notice", async () => {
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

test("a failure that ends the message takes the early reply away with the notice", async () => {
  const id = await queue();
  await expect(processAndDrain(makeCtx(provider(async (persistence) => {
    await persistence.showEarly!(early);
    throw new FlDeliveryError("failed", "REQUEST_FAILED");
  })))).rejects.toBeInstanceOf(RecordedDeliveryError);
  const docs = await messages();
  expect(docs.some((doc) => doc.id === `reply-${id}`)).toBe(false);
  expect(docs.find((doc) => doc.id === `delivery-${id}`)?.get("state")).toBe("failed");
});

test("a turn with no early reply writes its reply as before", async () => {
  const id = await queue();
  await processAndDrain(makeCtx(provider(async () => ({assistantText: "A reply.", parentUpdate: {}}))));
  const replies = (await messages()).filter((doc) => doc.get("kind") === "assistant");
  expect(replies).toHaveLength(1);
  expect(replies[0].id).not.toBe(`reply-${id}`);
});
