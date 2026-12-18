import { IClassLabelContext, NewClassLabel, StationKey, labelsPath, seismicDatasetPath } from "./class-labels";

// ---- minimal in-memory fake of the firebase v8 slice the service uses ----
const mockStore = new Map<string, any>();
let mockNextId = 1;
interface MockListener { collectionPath: string; wheres: any[]; options: any; next: (snap: any) => void }
const mockListeners = new Set<MockListener>();

jest.mock("firebase/app", () => {
  const snapFor = (path: string) => ({
    exists: mockStore.has(path),
    data: () => mockStore.get(path),
  });
  const docRef = (path: string): any => ({ path, id: path.split("/").pop() });
  const runQuery = (collectionPath: string, wheres: any[], orderBy?: string) => {
    let docs = [...mockStore.entries()]
      .filter(([p]) => p.startsWith(`${collectionPath}/`) && !p.slice(collectionPath.length + 1).includes("/"))
      .map(([p, data]) => ({ id: p.slice(collectionPath.length + 1), data: () => data }));
    for (const w of wheres) {
      docs = docs.filter(d => {
        const v = d.data()[w.field];
        switch (w.op) {
          case "==": return v === w.value;
          case "<": return v < w.value;
          default: throw new Error(`unsupported op ${w.op}`);
        }
      });
    }
    if (orderBy) docs.sort((a, b) => a.data()[orderBy] - b.data()[orderBy]);
    return docs;
  };
  const makeQuery = (collectionPath: string, c: any = {}): any => ({
    where: (field: string, op: string, value: any) =>
      makeQuery(collectionPath, { ...c, wheres: [...(c.wheres ?? []), { field, op, value }] }),
    orderBy: (field: string) => makeQuery(collectionPath, { ...c, orderBy: field }),
    get: async () => ({ docs: runQuery(collectionPath, c.wheres ?? [], c.orderBy) }),
    onSnapshot: (options: any, next: (snap: any) => void) => {
      const listener = { collectionPath, wheres: c.wheres ?? [], options, next };
      mockListeners.add(listener);
      return () => { mockListeners.delete(listener); };
    },
  });
  const applyWrite = (op: string, ref: any, data: any) => {
    if (op === "set") mockStore.set(ref.path, data);
    else mockStore.set(ref.path, { ...mockStore.get(ref.path), ...data });
  };
  const firestoreInstance = {
    doc: docRef,
    collection: (path: string) => Object.assign(makeQuery(path), {
      doc: (id?: string) => docRef(`${path}/${id ?? `auto-${mockNextId++}`}`)
    }),
    runTransaction: async (fn: any) => {
      const writes: Array<[string, any, any]> = [];
      const txn = {
        get: async (ref: any) => snapFor(ref.path),
        set: (ref: any, data: any) => { writes.push(["set", ref, data]); },
        update: (ref: any, data: any) => { writes.push(["update", ref, data]); },
      };
      const result = await fn(txn);
      writes.forEach(([op, ref, data]) => applyWrite(op, ref, data));
      return result;
    },
    batch: () => {
      const writes: Array<[any, any]> = [];
      return {
        set: (ref: any, data: any) => { writes.push([ref, data]); },
        commit: async () => { writes.forEach(([ref, data]) => mockStore.set(ref.path, data)); },
      };
    },
  };
  const firestore = Object.assign(() => firestoreInstance, {
    FieldValue: { serverTimestamp: () => "SERVER_TIMESTAMP" },
  });
  return { firestore };
});

import {
  LabelConflictError, addLabels, deleteLabel, ensureClassDataset, fetchLabels, subscribeToLabels, updateLabel
} from "./class-label-service";

const ctx: IClassLabelContext = { firestoreRoot: "/authed/portal/", userId: "42", classHash: "abc" };
const station: StationKey = { network: "AK", station: "K204", location: "00", channel: "BHZ" };
const datasetId = "class-abc";
const labelsRoot = labelsPath(ctx.firestoreRoot, datasetId);

function labelDoc(overrides: Record<string, any> = {}) {
  return {
    ...station,
    windowStart: 1000,
    windowEnd: 2000,
    eventType: "earthquake",
    kind: "is",
    notes: "",
    labeledBy: "7",
    classHash: "abc",
    createdAt: { toMillis: () => 500 },
    editedBy: null,
    editedAt: null,
    deletedBy: null,
    deletedAt: null,
    version: 1,
    modelEvent: null,
    ...overrides
  };
}

/** Deliver the current matching docs to every listener, as Firestore would. */
function emitSnapshots(hasPendingWrites: boolean, fromCache = false) {
  mockListeners.forEach(listener => {
    const docs = [...mockStore.entries()]
      .filter(([p]) => p.startsWith(`${listener.collectionPath}/`))
      .map(([p, data]) => ({ id: p.slice(listener.collectionPath.length + 1), data: () => data }));
    listener.next({ docs, metadata: { hasPendingWrites, fromCache } });
  });
}

beforeEach(() => {
  mockStore.clear();
  mockListeners.clear();
  mockNextId = 1;
});

describe("ensureClassDataset", () => {
  it("creates the class's default dataset when missing and returns its id", async () => {
    const id = await ensureClassDataset(ctx);
    expect(id).toBe(datasetId);
    expect(mockStore.get(seismicDatasetPath(ctx.firestoreRoot, datasetId))).toEqual({
      name: expect.any(String),
      ownerId: null,
      teachers: [],
      classes: ["abc"],
      defaultForClass: "abc",
      createdAt: "SERVER_TIMESTAMP"
    });
  });

  it("leaves an existing dataset untouched", async () => {
    const existing = { name: "Mine", classes: ["abc", "def"] };
    mockStore.set(seismicDatasetPath(ctx.firestoreRoot, datasetId), existing);
    expect(await ensureClassDataset(ctx)).toBe(datasetId);
    expect(mockStore.get(seismicDatasetPath(ctx.firestoreRoot, datasetId))).toBe(existing);
  });
});

describe("fetchLabels", () => {
  it("returns live labels overlapping the range, including one that starts before it", async () => {
    mockStore.set(`${labelsRoot}/early`, labelDoc({ windowStart: 500, windowEnd: 1500 }));
    mockStore.set(`${labelsRoot}/inside`, labelDoc({ windowStart: 1600, windowEnd: 1700 }));
    mockStore.set(`${labelsRoot}/after`, labelDoc({ windowStart: 2000, windowEnd: 2500 }));
    mockStore.set(`${labelsRoot}/before`, labelDoc({ windowStart: 100, windowEnd: 1000 }));

    const labels = await fetchLabels(ctx, datasetId, station, { windowStart: 1000, windowEnd: 2000 });
    expect(labels.map(l => l.id)).toEqual(["early", "inside"]);
    expect(labels[0].createdAt).toBe(500);
    expect(labels[0].editedAt).toBeNull();
  });

  it("drops deleted labels and labels on another channel", async () => {
    mockStore.set(`${labelsRoot}/live`, labelDoc());
    mockStore.set(`${labelsRoot}/deleted`,
      labelDoc({ deletedBy: "9", deletedAt: { toMillis: () => 600 }, version: 2 }));
    mockStore.set(`${labelsRoot}/other`, labelDoc({ channel: "BHN" }));

    const labels = await fetchLabels(ctx, datasetId, station, { windowStart: 0, windowEnd: 5000 });
    expect(labels.map(l => l.id)).toEqual(["live"]);
  });
});

describe("addLabels", () => {
  it("writes labels attributed to the caller at version 1 and returns their ids", async () => {
    const newLabel: NewClassLabel = {
      ...station, windowStart: 1000, windowEnd: 2000, eventType: "earthquake", kind: "is", notes: "n",
      modelEvent: { modelId: "m", eventId: "e" }
    };
    const ids = await addLabels(ctx, datasetId, [newLabel, { ...newLabel, modelEvent: null }]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(mockStore.get(`${labelsRoot}/${ids[0]}`)).toEqual({
      ...newLabel,
      labeledBy: "42",
      classHash: "abc",
      createdAt: "SERVER_TIMESTAMP",
      editedBy: null,
      editedAt: null,
      deletedBy: null,
      deletedAt: null,
      version: 1
    });
    expect(mockStore.get(`${labelsRoot}/${ids[1]}`).modelEvent).toBeNull();
  });
});

describe("updateLabel", () => {
  it("writes the changes, editor and next version when the version is current", async () => {
    mockStore.set(`${labelsRoot}/l1`, labelDoc());
    await updateLabel(ctx, datasetId, "l1", 1, { notes: "new", windowEnd: 3000 });
    const doc = mockStore.get(`${labelsRoot}/l1`);
    expect(doc.notes).toBe("new");
    expect(doc.windowEnd).toBe(3000);
    expect(doc.windowStart).toBe(1000);
    expect(doc.editedBy).toBe("42");
    expect(doc.editedAt).toBe("SERVER_TIMESTAMP");
    expect(doc.version).toBe(2);
  });

  it("rejects a stale version with the other editor's id", async () => {
    mockStore.set(`${labelsRoot}/l1`, labelDoc({ version: 3, editedBy: "8" }));
    const error = await updateLabel(ctx, datasetId, "l1", 2, { notes: "x" }).catch(e => e);
    expect(error).toBeInstanceOf(LabelConflictError);
    expect(error.reason).toBe("changed");
    expect(error.by).toBe("8");
    expect(mockStore.get(`${labelsRoot}/l1`).version).toBe(3);
  });

  it("rejects a deleted label", async () => {
    mockStore.set(`${labelsRoot}/l1`,
      labelDoc({ version: 2, deletedBy: "9", deletedAt: { toMillis: () => 600 } }));
    const error = await updateLabel(ctx, datasetId, "l1", 2, { notes: "x" }).catch(e => e);
    expect(error).toBeInstanceOf(LabelConflictError);
    expect(error.reason).toBe("deleted");
    expect(error.by).toBe("9");
  });
});

describe("deleteLabel", () => {
  it("sets deletedBy, deletedAt and the next version", async () => {
    mockStore.set(`${labelsRoot}/l1`, labelDoc());
    await deleteLabel(ctx, datasetId, "l1", 1);
    const doc = mockStore.get(`${labelsRoot}/l1`);
    expect(doc.deletedBy).toBe("42");
    expect(doc.deletedAt).toBe("SERVER_TIMESTAMP");
    expect(doc.version).toBe(2);
    expect(doc.editedBy).toBeNull();
  });

  it("rejects a stale version", async () => {
    mockStore.set(`${labelsRoot}/l1`, labelDoc({ version: 2, editedBy: "8" }));
    const error = await deleteLabel(ctx, datasetId, "l1", 1).catch(e => e);
    expect(error).toBeInstanceOf(LabelConflictError);
    expect(error.reason).toBe("changed");
  });
});

describe("subscribeToLabels", () => {
  const range = { windowStart: 0, windowEnd: 5000 };

  it("delivers live labels, skips pending-write snapshots, and stops after unsubscribe", () => {
    mockStore.set(`${labelsRoot}/live`, labelDoc());
    mockStore.set(`${labelsRoot}/deleted`, labelDoc({ deletedBy: "9", deletedAt: { toMillis: () => 600 } }));
    const onLabels = jest.fn();
    const unsubscribe = subscribeToLabels(ctx, datasetId, station, range, onLabels);
    const listener = [...mockListeners][0];
    expect(listener.options).toEqual({ includeMetadataChanges: true });

    emitSnapshots(true);
    expect(onLabels).not.toHaveBeenCalled();

    emitSnapshots(false);
    expect(onLabels).toHaveBeenCalledTimes(1);
    expect(onLabels.mock.calls[0][0].map((l: any) => l.id)).toEqual(["live"]);

    unsubscribe();
    emitSnapshots(false);
    expect(onLabels).toHaveBeenCalledTimes(1);
  });

  it("skips a snapshot from the cache and delivers the server's snapshot of the same labels", () => {
    mockStore.set(`${labelsRoot}/live`, labelDoc());
    const onLabels = jest.fn();
    subscribeToLabels(ctx, datasetId, station, range, onLabels);

    // Offline, or another listener's cached labels: nothing the server has confirmed.
    emitSnapshots(false, true);
    expect(onLabels).not.toHaveBeenCalled();

    // The server confirms the same docs; only the metadata changed.
    emitSnapshots(false, false);
    expect(onLabels).toHaveBeenCalledTimes(1);
    expect(onLabels.mock.calls[0][0].map((l: any) => l.id)).toEqual(["live"]);
  });
});
