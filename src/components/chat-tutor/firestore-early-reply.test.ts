jest.mock("firebase/app", () => ({__esModule: true,
  default: {firestore: {FieldValue: {serverTimestamp: () => "server-timestamp"}}}}));
import { FirestoreTransport } from "./firestore-transport";

// The server writes an early reply as `reply-<message id>` with `early: true`, then either sets the same
// document to the final reply (drain.ts) or deletes it when the message ends in failure (delivery-recovery.ts).
function setup() {
  let history: (snapshot: any) => void = () => undefined;
  let parent: (snapshot: any) => void = () => undefined;
  const messages = {where: () => ({orderBy: () => ({onSnapshot: (cb: typeof history) => {
    history = cb; return () => undefined;
  }})})};
  const parentRef = {collection: () => messages,
    onSnapshot: (cb: typeof parent) => { parent = cb; return () => undefined; }};
  const firestore = {collection: () => ({doc: () => parentRef})} as any;
  const transport = new FirestoreTransport({firestore, conversationId: "c", uid: "u", contextId: "class",
    problemPath: "vibe/1/2", provider: "foreverlearning", getLeftContext: () => undefined,
    getRightSummary: () => undefined});
  const onStatus = jest.fn(); const onTurns = jest.fn(); transport.subscribe(onTurns, onStatus);
  const setParent = (data: unknown) => parent({exists: true, data: () => data});
  const setHistory = (rows: Array<[string, any]>) => history({forEach: (cb: (row: any) => void) =>
    rows.forEach(([id, data]) => cb({id, data: () => data, metadata: {hasPendingWrites: false}}))});
  const lastTurns = () => onTurns.mock.calls.at(-1)[0];
  const lastStatus = () => onStatus.mock.calls.at(-1);
  return {setParent, setHistory, lastTurns, lastStatus};
}

const question: [string, any] = ["m1", {kind: "user", text: "Why?"}];

const pending = {id: "d1", messageId: "m1", state: "unknown", code: "FL_REQUEST_PENDING"};

it("renders an early reply, then replaces it in place with the final reply", () => {
  const f = setup();
  f.setParent({status: "generating", delivery: pending});
  f.setHistory([question]);
  expect(f.lastStatus()).toEqual(["generating", pending]);

  f.setHistory([question, ["reply-m1", {kind: "assistant", userText: "Because.", safetyLevel: "clear", early: true}]]);
  expect(f.lastTurns()).toEqual([
    {id: "m1", sender: "user", text: "Why?", pending: false},
    {id: "reply-m1", sender: "assistant", text: "Because.", safetyLevel: "clear", early: true},
  ]);
  expect(f.lastStatus()).toEqual(["generating", pending]);

  f.setHistory([question, ["reply-m1", {kind: "assistant", userText: "Because.", safetyLevel: "watch"}]]);
  f.setParent({status: "idle"});
  expect(f.lastTurns()).toEqual([
    {id: "m1", sender: "user", text: "Why?", pending: false},
    {id: "reply-m1", sender: "assistant", text: "Because.", safetyLevel: "watch"},
  ]);
  expect(f.lastStatus()).toEqual(["idle", undefined]);
});

it("drops an early reply that is deleted when its message fails", () => {
  const f = setup();
  f.setHistory([question, ["reply-m1", {kind: "assistant", userText: "Because.", early: true}]]);
  expect(f.lastTurns()).toHaveLength(2);

  const delivery = {id: "o", messageId: "m1", state: "failed", code: "TEST"};
  f.setHistory([question, ["delivery-m1", {kind: "delivery", text: "Failed", resolved: false,
    shownSafetyLevel: "clear"}]]);
  f.setParent({status: "error", delivery});
  expect(f.lastTurns()).toEqual([{id: "m1", sender: "user", text: "Why?", pending: false}]);
  expect(f.lastStatus()).toEqual(["error", delivery]);
});
