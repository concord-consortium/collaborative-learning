import { StationData } from "../../../../shared/seismic/seismic-types";
import { encodeLocation } from "../../../../shared/seismic/station-addressing";

export type LabelKind = "is" | "isNot";

export interface StationKey {
  network: string;
  station: string;
  location: string;
  channel: string;
}

export interface ModelEventRef {
  modelId: string;
  eventId: string;
}

export interface ClassLabel extends StationKey {
  id: string;
  /** Milliseconds since epoch. */
  windowStart: number;
  /** Milliseconds since epoch. */
  windowEnd: number;
  eventType: string;
  kind: LabelKind;
  notes: string;
  labeledBy: string;
  classHash: string;
  createdAt: number | null;
  editedBy: string | null;
  editedAt: number | null;
  deletedBy: string | null;
  deletedAt: number | null;
  version: number;
  modelEvent: ModelEventRef | null;
}

export type NewClassLabel = Pick<ClassLabel, keyof StationKey | "windowStart" | "windowEnd"
  | "eventType" | "kind" | "notes" | "modelEvent">;

export type ClassLabelChanges = Partial<Pick<ClassLabel, "windowStart" | "windowEnd" | "eventType" | "notes">>;

export interface IClassLabelContext {
  /** What `stores.db.firestore.getRootFolder()` returns, with leading and trailing "/". */
  firestoreRoot: string;
  userId: string;
  classHash: string;
}

export interface TimeWindow {
  windowStart: number;
  windowEnd: number;
}

export function datasetIdForClass(classHash: string): string {
  return `class-${classHash}`;
}

export function seismicDatasetPath(root: string, datasetId: string): string {
  return `${root}seismicDatasets/${datasetId}`;
}

export function labelsPath(root: string, datasetId: string): string {
  return `${seismicDatasetPath(root, datasetId)}/labels`;
}

export function stationKeyFor(station: StationData): StationKey {
  return {
    network: station.network,
    station: station.station,
    location: encodeLocation(station.location),
    channel: station.channel
  };
}

export function isLiveLabel(label: ClassLabel): boolean {
  return label.deletedAt === null && label.deletedBy === null;
}

/** Half-open overlap: windows that only touch at an end do not overlap. */
export function windowsOverlap(a: TimeWindow, b: TimeWindow): boolean {
  return a.windowStart < b.windowEnd && b.windowStart < a.windowEnd;
}

/** What the hiding rule needs from a live label; built from a ClassLabel or from a dataset row. */
export interface LabelForHiding extends TimeWindow {
  eventType: string;
  kind: LabelKind;
  modelEventId: string | null;
}

/**
 * A model event is hidden when a live label references it directly, or when a live "isNot"
 * label of the same event type overlaps its window.
 */
export function isModelEventHidden(
  event: TimeWindow & { eventId: string; eventType: string }, liveLabels: LabelForHiding[]
): boolean {
  return liveLabels.some(label =>
    label.modelEventId === event.eventId
    || (label.kind === "isNot" && label.eventType === event.eventType && windowsOverlap(label, event)));
}
