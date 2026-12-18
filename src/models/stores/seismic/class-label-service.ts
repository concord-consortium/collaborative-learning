import firebase from "firebase/app";
import "firebase/firestore";
import {
  ClassLabel, ClassLabelChanges, IClassLabelContext, NewClassLabel, StationKey, TimeWindow,
  datasetIdForClass, isLiveLabel, labelsPath, seismicDatasetPath
} from "./class-labels";

/**
 * Firestore I/O for class-wide seismic event labels.
 */

/** Thrown when a label changed or was deleted by someone else since the caller last read it. */
export class LabelConflictError extends Error {
  constructor(readonly reason: "changed" | "deleted", readonly by: string | null) {
    super(`Label was ${reason}${by ? ` by ${by}` : ""}`);
    this.name = "LabelConflictError";
  }
}

function timestampToMillis(value: any): number | null {
  if (value === null || value === undefined) return null;
  return typeof value.toMillis === "function" ? value.toMillis() : value;
}

function labelFromDoc(id: string, data: firebase.firestore.DocumentData): ClassLabel {
  return {
    id,
    network: data.network,
    station: data.station,
    location: data.location,
    channel: data.channel,
    windowStart: data.windowStart,
    windowEnd: data.windowEnd,
    eventType: data.eventType,
    kind: data.kind,
    notes: data.notes,
    labeledBy: data.labeledBy,
    classHash: data.classHash,
    createdAt: timestampToMillis(data.createdAt),
    editedBy: data.editedBy ?? null,
    editedAt: timestampToMillis(data.editedAt),
    deletedBy: data.deletedBy ?? null,
    deletedAt: timestampToMillis(data.deletedAt),
    version: data.version,
    modelEvent: data.modelEvent ?? null
  };
}

/** Live labels from a query snapshot that overlap the range (the query bounds only windowStart). */
function liveOverlappingLabels(snap: firebase.firestore.QuerySnapshot, range: TimeWindow): ClassLabel[] {
  return snap.docs
    .map(doc => labelFromDoc(doc.id, doc.data()))
    .filter(label => isLiveLabel(label) && label.windowEnd > range.windowStart);
}

function labelsQuery(ctx: IClassLabelContext, datasetId: string, station: StationKey, range: TimeWindow) {
  return firebase.firestore().collection(labelsPath(ctx.firestoreRoot, datasetId))
    .where("network", "==", station.network)
    .where("station", "==", station.station)
    .where("location", "==", station.location)
    .where("channel", "==", station.channel)
    .where("windowStart", "<", range.windowEnd)
    .orderBy("windowStart");
}

/**
 * Make sure the class's default dataset exists and return its id. Runs in a transaction so two
 * classmates creating it at the same time both succeed.
 */
export async function ensureClassDataset(ctx: IClassLabelContext): Promise<string> {
  const datasetId = datasetIdForClass(ctx.classHash);
  const firestore = firebase.firestore();
  const ref = firestore.doc(seismicDatasetPath(ctx.firestoreRoot, datasetId));
  await firestore.runTransaction(async (txn) => {
    const snap = await txn.get(ref);
    if (!snap.exists) {
      txn.set(ref, {
        name: "Class labels",
        ownerId: null,
        teachers: [],
        classes: [ctx.classHash],
        defaultForClass: ctx.classHash,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    }
  });
  return datasetId;
}

/** Fetch the live labels on a station that overlap the range. */
export async function fetchLabels(
  ctx: IClassLabelContext, datasetId: string, station: StationKey, range: TimeWindow
): Promise<ClassLabel[]> {
  const snap = await labelsQuery(ctx, datasetId, station, range).get();
  return liveOverlappingLabels(snap, range);
}

/**
 * Listen for changes to the live labels overlapping the range. Only snapshots the server has
 * confirmed are delivered. Snapshots that include this client's own not-yet-committed writes are
 * skipped, and so are snapshots from the local cache, which can be empty while the client is
 * offline or hold only the labels another listener has fetched. Metadata changes are included,
 * so the server's snapshot still arrives when its labels match the skipped one. Returns the
 * unsubscribe function.
 */
export function subscribeToLabels(
  ctx: IClassLabelContext, datasetId: string, station: StationKey, range: TimeWindow,
  onLabels: (labels: ClassLabel[]) => void, onError?: (err: Error) => void
): () => void {
  return labelsQuery(ctx, datasetId, station, range).onSnapshot(
    { includeMetadataChanges: true },
    snap => {
      if (snap.metadata.hasPendingWrites || snap.metadata.fromCache) return;
      onLabels(liveOverlappingLabels(snap, range));
    },
    err => onError?.(err)
  );
}

/** Create labels in one batch and return their new ids. */
export async function addLabels(
  ctx: IClassLabelContext, datasetId: string, labels: NewClassLabel[]
): Promise<string[]> {
  const firestore = firebase.firestore();
  const collection = firestore.collection(labelsPath(ctx.firestoreRoot, datasetId));
  const batch = firestore.batch();
  const ids = labels.map(label => {
    const ref = collection.doc();
    batch.set(ref, {
      network: label.network,
      station: label.station,
      location: label.location,
      channel: label.channel,
      windowStart: label.windowStart,
      windowEnd: label.windowEnd,
      eventType: label.eventType,
      kind: label.kind,
      notes: label.notes,
      labeledBy: ctx.userId,
      classHash: ctx.classHash,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      editedBy: null,
      editedAt: null,
      deletedBy: null,
      deletedAt: null,
      version: 1,
      modelEvent: label.modelEvent
    });
    return ref.id;
  });
  await batch.commit();
  return ids;
}

/**
 * Read a label in a transaction, check that it is live and at the expected version, then write
 * the update built from the current version.
 */
async function updateExistingLabel(
  ctx: IClassLabelContext, datasetId: string, labelId: string, expectedVersion: number,
  buildUpdate: (nextVersion: number) => Record<string, unknown>
): Promise<void> {
  const firestore = firebase.firestore();
  const ref = firestore.doc(`${labelsPath(ctx.firestoreRoot, datasetId)}/${labelId}`);
  await firestore.runTransaction(async (txn) => {
    const snap = await txn.get(ref);
    if (!snap.exists) {
      throw new Error(`Label ${labelId} does not exist`);
    }
    const label = labelFromDoc(labelId, snap.data()!);
    if (!isLiveLabel(label)) {
      throw new LabelConflictError("deleted", label.deletedBy);
    }
    if (label.version !== expectedVersion) {
      throw new LabelConflictError("changed", label.editedBy);
    }
    txn.update(ref, buildUpdate(label.version + 1));
  });
}

/** Edit a label's window, event type or notes. Rejects with LabelConflictError on a stale version. */
export async function updateLabel(
  ctx: IClassLabelContext, datasetId: string, labelId: string, expectedVersion: number,
  changes: ClassLabelChanges
): Promise<void> {
  await updateExistingLabel(ctx, datasetId, labelId, expectedVersion, nextVersion => ({
    ...changes,
    editedBy: ctx.userId,
    editedAt: firebase.firestore.FieldValue.serverTimestamp(),
    version: nextVersion
  }));
}

/** Mark a label deleted; labels are never removed. Rejects with LabelConflictError on a stale version. */
export async function deleteLabel(
  ctx: IClassLabelContext, datasetId: string, labelId: string, expectedVersion: number
): Promise<void> {
  await updateExistingLabel(ctx, datasetId, labelId, expectedVersion, nextVersion => ({
    deletedBy: ctx.userId,
    deletedAt: firebase.firestore.FieldValue.serverTimestamp(),
    version: nextVersion
  }));
}
