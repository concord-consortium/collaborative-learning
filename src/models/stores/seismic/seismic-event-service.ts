import firebase from "firebase/app";
import "firebase/auth";
import "firebase/firestore";
import {
  BYTES_PER_CHUNK, coveragePath, currentCoverage, eventDocId, eventsPath, findUncoveredRanges, getChunkIndex,
  groupWindowsByChunk, isTimeCovered, setWindowBits
} from "../../../../shared/seismic/models/event-database";
import { SeismicEvent } from "../../../../shared/seismic/models/seismic-model-types";
import { provisionalResultStands } from "../../../../shared/seismic/raw-data-settle";
import { dayIndex, dayRange } from "../../../../shared/seismic/seismic-day";
import { StationData, TimeRange } from "../../../../shared/seismic/seismic-types";
import { encodeLocation, getStationPrefix } from "../../../../shared/seismic/station-addressing";

/**
 * Firestore I/O for the seismic event database.
 */

/**
 * Mark a (window-aligned) time range as processed, as settled or provisional coverage. One
 * transaction per 30-day chunk. Call this only after the corresponding writeEvents has
 * succeeded: marking coverage first would skip those windows' events if the event write fails,
 * for good if the coverage is settled.
 */
export async function markCovered(
  stationData: StationData, model: string, range: TimeRange, settled: boolean
): Promise<void> {
  const firestore = firebase.firestore();
  for (const [chunkIndex, windows] of groupWindowsByChunk(range)) {
    const docRef = firestore.doc(coveragePath(stationData, model, chunkIndex, settled));
    await firestore.runTransaction(async (txn) => {
      const snap = await txn.get(docRef);
      const bitmap = snap.exists
        ? (snap.data()!.bitmap as firebase.firestore.Blob).toUint8Array()
        : new Uint8Array(BYTES_PER_CHUNK);
      setWindowBits(bitmap, windows);
      txn.set(docRef, {
        bitmap: firebase.firestore.Blob.fromUint8Array(bitmap),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    });
  }
}

/** Fetch the settled or provisional coverage bitmaps for a range, as chunkIndex → bitmap. */
async function fetchCoverage(
  stationData: StationData, model: string, range: TimeRange, settled: boolean
): Promise<Map<number, Uint8Array>> {
  const firestore = firebase.firestore();
  const startChunk = getChunkIndex(range.start);
  // range.end is exclusive, so the last relevant chunk is the one containing end - 1
  const endChunk = getChunkIndex(range.end - 1);
  const chunks: number[] = [];
  for (let chunk = startChunk; chunk <= endChunk; chunk++) {
    chunks.push(chunk);
  }
  const snaps = await Promise.all(
    chunks.map(chunk => firestore.doc(coveragePath(stationData, model, chunk, settled)).get())
  );
  const bitmaps = new Map<number, Uint8Array>();
  snaps.forEach((snap, i) => {
    if (snap.exists) {
      bitmaps.set(chunks[i], (snap.data()!.bitmap as firebase.firestore.Blob).toUint8Array());
    }
  });
  return bitmaps;
}

/**
 * Fetch both kinds of coverage for a range and return the sub-ranges that neither covers at
 * `nowSec` (see currentCoverage).
 */
export async function getUncoveredRanges(
  stationData: StationData, model: string, range: TimeRange, nowSec = Date.now() / 1000
): Promise<TimeRange[]> {
  const [provisional, settled] = await Promise.all([
    fetchCoverage(stationData, model, range, false),
    fetchCoverage(stationData, model, range, true),
  ]);
  return findUncoveredRanges(currentCoverage(provisional, settled, nowSec), range);
}

const MAX_BATCH_SIZE = 500; // Firestore write-batch limit

function getAuthenticatedUid(): string {
  const user = firebase.auth().currentUser;
  if (!user) {
    throw new Error("User must be authenticated to write events");
  }
  return user.uid;
}

/**
 * Write detected events, as settled or provisional ones. Doc IDs dedupe re-detections; batches
 * split at the Firestore limit.
 */
export async function writeEvents(
  stationData: StationData, model: string, events: SeismicEvent[], settled: boolean
): Promise<void> {
  const firestore = firebase.firestore();
  const createdBy = getAuthenticatedUid();
  const eventsRef = firestore.collection(eventsPath(stationData, model, settled));
  for (let i = 0; i < events.length; i += MAX_BATCH_SIZE) {
    const batch = firestore.batch();
    for (const event of events.slice(i, i + MAX_BATCH_SIZE)) {
      batch.set(eventsRef.doc(eventDocId(event)), {
        station: getStationPrefix(stationData),
        location: encodeLocation(stationData.location),
        channel: stationData.channel,
        model,
        windowStart: firebase.firestore.Timestamp.fromMillis(event.windowStart),
        windowEnd: firebase.firestore.Timestamp.fromMillis(event.windowEnd),
        eventType: event.eventType,
        confidence: event.confidence,
        createdBy,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
  }
}

/**
 * Load stored events with windowStart in `range`, ordered by windowStart. Settled events replace
 * provisional ones: a provisional event is left out when its window has settled coverage, whether
 * or not the settled run found it again. It is also left out when its day's provisional result
 * no longer stands, since getUncoveredRanges then reports the day as due for processing and the
 * new results must not be mixed with the old.
 */
export async function loadEvents(
  stationData: StationData, model: string, range: TimeRange, nowSec = Date.now() / 1000, pageSize = 500
): Promise<SeismicEvent[]> {
  const [provisional, settled, settledCoverage] = await Promise.all([
    loadEventsFrom(eventsPath(stationData, model, false), range, pageSize),
    loadEventsFrom(eventsPath(stationData, model, true), range, pageSize),
    fetchCoverage(stationData, model, range, true),
  ]);
  const standing = provisional.filter(event => {
    const startSec = event.windowStart / 1000;
    return !isTimeCovered(settledCoverage, startSec)
      && provisionalResultStands(dayRange(dayIndex(startSec)).end, nowSec);
  });
  // Both collections can hold the same event, when a day's settled events were saved but its
  // settled coverage wasn't. The settled copy is the one to keep.
  const byId = new Map<string, SeismicEvent>();
  for (const event of [...standing, ...settled]) byId.set(eventDocId(event), event);
  return [...byId.values()].sort((a, b) => a.windowStart - b.windowStart);
}

/** Load one events collection's events with windowStart in `range`, paging through large result sets. */
async function loadEventsFrom(
  collectionPath: string, range: TimeRange, pageSize: number
): Promise<SeismicEvent[]> {
  const eventsRef = firebase.firestore().collection(collectionPath);
  const events: SeismicEvent[] = [];
  let lastDoc: firebase.firestore.QueryDocumentSnapshot | undefined;

  for (;;) {
    let q = eventsRef
      .where("windowStart", ">=", firebase.firestore.Timestamp.fromMillis(range.start * 1000))
      .where("windowStart", "<", firebase.firestore.Timestamp.fromMillis(range.end * 1000))
      .orderBy("windowStart")
      .limit(pageSize);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    for (const d of snap.docs) {
      events.push({
        windowStart: d.data().windowStart.toMillis(),
        windowEnd: d.data().windowEnd.toMillis(),
        eventType: d.data().eventType,
        confidence: d.data().confidence,
      });
    }
    if (snap.docs.length < pageSize) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }
  return events;
}
