import { assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import firebase from "firebase";
import {
  adminWriteDoc, expectDeleteToFail, expectReadToFail, expectReadToSucceed, expectUpdateToFail,
  expectUpdateToSucceed, expectWriteToFail, expectWriteToSucceed, initFirestore, otherClass, prepareEachTest,
  researcherAuth, researcherId, student2Auth, studentAuth, studentId, teacher2Auth, teacherAuth, teacherId,
  tearDownTests, thisClass
} from "./setup-rules-tests";

const kPortalRoot = "authed/test-portal";
const kDatasetPath = `${kPortalRoot}/seismicDatasets/class-${thisClass}`;
const kOtherDatasetPath = `${kPortalRoot}/seismicDatasets/class-${otherClass}`;
const kLabelsPath = `${kDatasetPath}/labels`;
const kLabelPath = `${kLabelsPath}/label-1`;

const serverTimestamp = () => firebase.firestore.FieldValue.serverTimestamp();

const newDataset = () => ({
  name: "This class's events",
  ownerId: null,
  teachers: [],
  classes: [thisClass],
  defaultForClass: thisClass,
  createdAt: serverTimestamp()
});

// The admin app takes a Date, not the client SDK's Timestamp, and stores it as a timestamp.
const seededDataset = () => ({ ...newDataset(), createdAt: new Date() });

const newLabel = () => ({
  network: "AK",
  station: "K204",
  location: "00",
  channel: "BHZ",
  windowStart: 1710720000000,
  windowEnd: 1710720060000,
  eventType: "earthquake",
  kind: "is",
  notes: "",
  labeledBy: studentId,
  classHash: thisClass,
  createdAt: serverTimestamp(),
  editedBy: null,
  editedAt: null,
  deletedBy: null,
  deletedAt: null,
  version: 1,
  modelEvent: { modelId: "compact-v1", eventId: "1710720000000_earthquake" }
});

const seededLabel = (overrides: Record<string, unknown> = {}) =>
  ({ ...newLabel(), createdAt: new Date(), ...overrides });

describe("Firestore security rules: seismic class labels", () => {

  let db: firebase.firestore.Firestore;

  beforeEach(async () => {
    await prepareEachTest();
  });

  afterAll(async () => {
    await tearDownTests();
  });

  describe("datasets", () => {
    it("a class member can read its own default dataset before it exists", async () => {
      db = initFirestore(studentAuth);
      await expectReadToSucceed(db, kDatasetPath);
    });

    it("a class member cannot read another class's default dataset", async () => {
      db = initFirestore(studentAuth);
      await expectReadToFail(db, kOtherDatasetPath);
      await adminWriteDoc(kOtherDatasetPath,
        { ...seededDataset(), classes: [otherClass], defaultForClass: otherClass });
      await expectReadToFail(db, kOtherDatasetPath);
    });

    it("a class member can read its default dataset once it exists", async () => {
      await adminWriteDoc(kDatasetPath, seededDataset());
      db = initFirestore(studentAuth);
      await expectReadToSucceed(db, kDatasetPath);
    });

    it("unauthenticated users cannot read a dataset", async () => {
      await adminWriteDoc(kDatasetPath, seededDataset());
      db = initFirestore();
      await expectReadToFail(db, kDatasetPath);
    });

    it("a class member can create its class's default dataset", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToSucceed(db, kDatasetPath, newDataset());
    });

    it("a class member cannot create another class's default dataset", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToFail(db, kOtherDatasetPath, newDataset());
    });

    it("a default dataset cannot be created with teachers, an owner, other classes or an extra key", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToFail(db, kDatasetPath, { ...newDataset(), teachers: [teacherId] });
      await expectWriteToFail(db, kDatasetPath, { ...newDataset(), ownerId: teacherId });
      await expectWriteToFail(db, kDatasetPath, { ...newDataset(), classes: [thisClass, otherClass] });
      await expectWriteToFail(db, kDatasetPath, { ...newDataset(), defaultForClass: otherClass });
      await expectWriteToFail(db, kDatasetPath, { ...newDataset(), extra: true });
    });

    it("a researcher in the class cannot create its default dataset", async () => {
      db = initFirestore(researcherAuth);
      await expectWriteToFail(db, kDatasetPath, newDataset());
    });

    it("a dataset cannot be updated or deleted by a client", async () => {
      await adminWriteDoc(kDatasetPath, seededDataset());
      db = initFirestore(teacherAuth);
      await expectUpdateToFail(db, kDatasetPath, { name: "Renamed" });
      await expectDeleteToFail(db, kDatasetPath);
    });
  });

  describe("labels", () => {
    beforeEach(async () => {
      await adminWriteDoc(kDatasetPath, seededDataset());
    });

    it("a member can add a valid label and read it back", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToSucceed(db, kLabelPath, newLabel());
      await expectReadToSucceed(db, kLabelPath);
    });

    it("a member can add a label that isn't from a model event", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToSucceed(db, kLabelPath, { ...newLabel(), modelEvent: null, kind: "isNot" });
    });

    it("a member can add a label with an auto id", async () => {
      db = initFirestore(studentAuth);
      expect(await assertSucceeds(db.collection(kLabelsPath).add(newLabel()))).toBeDefined();
    });

    it("a label cannot be added when its labeledBy isn't the caller", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), labeledBy: teacherId });
    });

    it("a label cannot be added when its classHash isn't the caller's class", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), classHash: otherClass });
    });

    it("a label cannot be added with a version other than 1", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), version: 2 });
    });

    it("a label cannot be added already edited or deleted", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), deletedBy: studentId });
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), deletedAt: serverTimestamp() });
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), editedBy: studentId });
    });

    it("a label cannot be added with a window that ends at or before its start", async () => {
      db = initFirestore(studentAuth);
      const { windowStart } = newLabel();
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), windowEnd: windowStart });
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), windowEnd: windowStart - 1000 });
    });

    it("a label cannot be added with an unknown kind", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), kind: "maybe" });
    });

    it("a label cannot be added with wrong field types, missing fields or extra fields", async () => {
      db = initFirestore(studentAuth);
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), windowStart: "1710720000000" });
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), notes: null });
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), modelEvent: { modelId: "compact-v1" } });
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), createdAt: firebase.firestore.Timestamp.now() });
      const withoutNotes: Record<string, unknown> = newLabel();
      delete withoutNotes.notes;
      await expectWriteToFail(db, kLabelPath, withoutNotes);
      await expectWriteToFail(db, kLabelPath, { ...newLabel(), confidence: 0.9 });
    });

    it("a label cannot be added to a dataset that doesn't exist", async () => {
      db = initFirestore(student2Auth);
      await expectWriteToFail(db, `${kOtherDatasetPath}/labels/label-1`,
        { ...newLabel(), labeledBy: `${student2Auth.platform_user_id}`, classHash: otherClass });
    });

    it("a student in another class cannot read or add labels", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(student2Auth);
      await expectReadToFail(db, kLabelPath);
      expect(await assertFails(db.collection(kLabelsPath).get())).toBeDefined();
      await expectWriteToFail(db, `${kLabelsPath}/label-2`,
        { ...newLabel(), labeledBy: `${student2Auth.platform_user_id}`, classHash: otherClass });
    });

    it("a member can list the dataset's labels", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(studentAuth);
      expect(await assertSucceeds(db.collection(kLabelsPath).get())).toBeDefined();
    });

    it("an edit with version + 1 and editedBy = caller succeeds", async () => {
      await adminWriteDoc(kLabelPath, seededLabel({ labeledBy: "99" }));
      db = initFirestore(studentAuth);
      await expectUpdateToSucceed(db, kLabelPath, {
        version: 2, editedBy: studentId, editedAt: serverTimestamp(),
        windowStart: 1710720010000, windowEnd: 1710720070000, eventType: "noise", notes: "sounds like a truck"
      });
    });

    it("an edit fails with the same version or a version that skips ahead", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(studentAuth);
      const edit = { editedBy: studentId, editedAt: serverTimestamp(), notes: "edited" };
      await expectUpdateToFail(db, kLabelPath, { ...edit, version: 1 });
      await expectUpdateToFail(db, kLabelPath, { ...edit, version: 3 });
    });

    it("an edit fails when editedBy isn't the caller or editedAt isn't the request time", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(studentAuth);
      const edit = { version: 2, editedBy: studentId, editedAt: serverTimestamp(), notes: "edited" };
      await expectUpdateToFail(db, kLabelPath, { ...edit, editedBy: teacherId });
      await expectUpdateToFail(db, kLabelPath, { ...edit, editedAt: firebase.firestore.Timestamp.now() });
    });

    it("an edit fails when it changes an identity field", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(studentAuth);
      const edit = { version: 2, editedBy: studentId, editedAt: serverTimestamp() };
      await expectUpdateToFail(db, kLabelPath, { ...edit, labeledBy: "99" });
      await expectUpdateToFail(db, kLabelPath, { ...edit, station: "K205" });
      await expectUpdateToFail(db, kLabelPath, { ...edit, classHash: otherClass });
      await expectUpdateToFail(db, kLabelPath, { ...edit, kind: "isNot" });
      await expectUpdateToFail(db, kLabelPath, { ...edit, modelEvent: null });
      await expectUpdateToFail(db, kLabelPath, { ...edit, createdAt: serverTimestamp() });
    });

    it("an edit fails when it adds a key or gives an edited field the wrong type", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(studentAuth);
      const edit = { version: 2, editedBy: studentId, editedAt: serverTimestamp() };
      await expectUpdateToFail(db, kLabelPath, { ...edit, extra: true });
      await expectUpdateToFail(db, kLabelPath, { ...edit, windowEnd: "later" });
      await expectUpdateToFail(db, kLabelPath, { ...edit, notes: null });
    });

    it("an edit fails when it makes the window end before it starts", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(studentAuth);
      const edit = { version: 2, editedBy: studentId, editedAt: serverTimestamp() };
      await expectUpdateToFail(db, kLabelPath, { ...edit, windowEnd: newLabel().windowStart - 1000 });
      await expectUpdateToFail(db, kLabelPath, { ...edit, windowStart: newLabel().windowEnd + 1000 });
    });

    it("a delete sets deletedBy to the caller", async () => {
      await adminWriteDoc(kLabelPath, seededLabel({ labeledBy: "99" }));
      db = initFirestore(studentAuth);
      await expectUpdateToSucceed(db, kLabelPath,
        { version: 2, deletedBy: studentId, deletedAt: serverTimestamp() });
    });

    it("a delete fails when deletedBy isn't the caller or it changes another field", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(studentAuth);
      const del = { version: 2, deletedBy: studentId, deletedAt: serverTimestamp() };
      await expectUpdateToFail(db, kLabelPath, { ...del, deletedBy: teacherId });
      await expectUpdateToFail(db, kLabelPath, { ...del, deletedAt: firebase.firestore.Timestamp.now() });
      await expectUpdateToFail(db, kLabelPath, { ...del, notes: "gone" });
      await expectUpdateToFail(db, kLabelPath, { ...del, version: 3 });
    });

    it("a deleted label cannot be edited or restored", async () => {
      await adminWriteDoc(kLabelPath,
        seededLabel({ version: 2, deletedBy: studentId, deletedAt: new Date() }));
      db = initFirestore(studentAuth);
      await expectUpdateToFail(db, kLabelPath,
        { version: 3, editedBy: studentId, editedAt: serverTimestamp(), notes: "edited" });
      await expectUpdateToFail(db, kLabelPath,
        { version: 3, editedBy: studentId, editedAt: serverTimestamp(), deletedBy: null, deletedAt: null });
      await expectUpdateToFail(db, kLabelPath,
        { version: 3, deletedBy: studentId, deletedAt: serverTimestamp() });
    });

    it("a researcher in the class can read labels but cannot add, edit or delete one", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(researcherAuth);
      await expectReadToSucceed(db, kLabelPath);
      await expectReadToSucceed(db, kDatasetPath);
      await expectWriteToFail(db, `${kLabelsPath}/label-2`, { ...newLabel(), labeledBy: researcherId });
      await expectUpdateToFail(db, kLabelPath,
        { version: 2, editedBy: researcherId, editedAt: serverTimestamp(), notes: "edited" });
      await expectUpdateToFail(db, kLabelPath,
        { version: 2, deletedBy: researcherId, deletedAt: serverTimestamp() });
    });

    it("labels cannot be hard-deleted", async () => {
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(studentAuth);
      await expectDeleteToFail(db, kLabelPath);
    });

    it("a teacher of the class can read the labels", async () => {
      await adminWriteDoc(`${kPortalRoot}/classes/${thisClass}`, { teachers: [teacherId] });
      await adminWriteDoc(kLabelPath, seededLabel());
      // Launched from another of their classes, so only the class record gives them access.
      db = initFirestore({ ...teacherAuth, class_hash: otherClass });
      await expectReadToSucceed(db, kLabelPath);
      await expectReadToSucceed(db, kDatasetPath);
    });

    it("a teacher who isn't in the class cannot read the labels", async () => {
      await adminWriteDoc(`${kPortalRoot}/classes/${thisClass}`, { teachers: [teacherId] });
      await adminWriteDoc(kLabelPath, seededLabel());
      db = initFirestore(teacher2Auth);
      await expectReadToFail(db, kLabelPath);
      await expectReadToFail(db, kDatasetPath);
    });
  });
});
