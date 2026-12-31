import {
  adminWriteDoc, initFirestore, prepareEachTest, studentAuth, teacherAuth, tearDownTests
} from "./setup-rules-tests";
import { assertFails } from "@firebase/rules-unit-testing";

// settings/chatTutor holds the runtime switch that sends new tutor conversations to Learn. Only the
// Functions read it; people change it in the Firestore console.
const kSettingsPath = "settings/chatTutor";

beforeEach(async () => {
  await prepareEachTest();
  await adminWriteDoc(kSettingsPath, { learnNewSessions: true });
});
afterAll(async () => { await tearDownTests(); });

describe("chat tutor settings", () => {
  it.each([["a student", studentAuth], ["a teacher", teacherAuth]])("%s can neither read nor write it",
    async (_name, auth) => {
    const db = initFirestore(auth);
    await assertFails(db.doc(kSettingsPath).get());
    await assertFails(db.doc(kSettingsPath).set({ learnNewSessions: false }));
  });

  it("a signed-out client cannot read it", async () => {
    const db = initFirestore();
    await assertFails(db.doc(kSettingsPath).get());
  });
});
