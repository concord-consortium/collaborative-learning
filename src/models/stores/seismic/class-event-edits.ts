import { addLabels, deleteLabel, LabelConflictError, updateLabel } from "./class-label-service";
import { IClassLabelContext, LabelKind, NewClassLabel, StationKey, TimeWindow } from "./class-labels";

/**
 * Turns one edit on one class event into label writes. A model event is never changed: editing one
 * writes labels that stand in for it. A label is changed in place with a versioned write, which
 * rejects with `LabelConflictError` if someone else changed or deleted it first.
 */

/** Where an edit writes: the class dataset and the station of the Timeline's data. */
export interface ClassEventEditTarget {
  ctx: IClassLabelContext;
  datasetId: string;
  station: StationKey;
}

/** The record behind an event the Timeline draws, as read from its dataset row. */
export type ClassEventRecord =
  | { source: "model"; modelId: string; eventId: string; eventType: string; windowStart: number; windowEnd: number }
  | {
      source: "class"; labelId: string; version: number; eventType: string; windowStart: number;
      windowEnd: number; notes: string
    };

export type ClassEditStatus =
  | { state: "idle" }
  | { state: "saving" }
  | { state: "saved" }
  | { state: "conflict"; reason: "changed" | "deleted"; by: string | null }
  | { state: "error"; message: string };

/**
 * What an edit did: the id of the record that now stands for the event (undefined after a delete), and
 * whether it wrote anything. An edit that would change nothing writes nothing.
 */
export interface ClassEditOutcome {
  recordId: string | undefined;
  changed: boolean;
}

function unchanged(record: ClassEventRecord): ClassEditOutcome {
  return { recordId: record.source === "model" ? record.eventId : record.labelId, changed: false };
}

const changed = (recordId: string | undefined): ClassEditOutcome => ({ recordId, changed: true });

/** A new label made from a model event: its window, type and station, naming the event. */
function labelFromModelEvent(
  t: ClassEventEditTarget, record: ClassEventRecord & { source: "model" }, kind: LabelKind,
  overrides: Partial<Pick<NewClassLabel, "eventType" | "notes" | "windowStart" | "windowEnd">> = {}
): NewClassLabel {
  return {
    ...t.station,
    windowStart: record.windowStart,
    windowEnd: record.windowEnd,
    eventType: record.eventType,
    kind,
    notes: "",
    modelEvent: { modelId: record.modelId, eventId: record.eventId },
    ...overrides
  };
}

/** Adds an "is" label of the given type over the window; the new label stands for the event. */
export async function addClassEvent(
  t: ClassEventEditTarget, window: TimeWindow, eventType: string
): Promise<ClassEditOutcome> {
  const [id] = await addLabels(t.ctx, t.datasetId, [{
    ...t.station, ...window, eventType, kind: "is", notes: "", modelEvent: null
  }]);
  return changed(id);
}

/** On a model event, an "isNot" label over it; on a label, a soft delete. */
export async function deleteClassEvent(t: ClassEventEditTarget, record: ClassEventRecord): Promise<ClassEditOutcome> {
  if (record.source === "model") {
    await addLabels(t.ctx, t.datasetId, [labelFromModelEvent(t, record, "isNot")]);
  } else {
    await deleteLabel(t.ctx, t.datasetId, record.labelId, record.version);
  }
  return changed(undefined);
}

/**
 * On a model event, "isNot X" and "is Y" over its window in one batch; on a label, a versioned update.
 * The "is" label stands for the event.
 */
export async function changeClassEventType(
  t: ClassEventEditTarget, record: ClassEventRecord, eventType: string
): Promise<ClassEditOutcome> {
  if (eventType === record.eventType) return unchanged(record);
  if (record.source === "model") {
    const ids = await addLabels(t.ctx, t.datasetId, [
      labelFromModelEvent(t, record, "isNot"), labelFromModelEvent(t, record, "is", { eventType })
    ]);
    return changed(ids[1]);
  }
  await updateLabel(t.ctx, t.datasetId, record.labelId, record.version, { eventType });
  return changed(record.labelId);
}

/**
 * On a model event, "isNot X" over the old window and "is X" at the new one in one batch; on a label, a
 * versioned update. The "is" label stands for the event.
 */
export async function moveClassEvent(
  t: ClassEventEditTarget, record: ClassEventRecord, window: TimeWindow
): Promise<ClassEditOutcome> {
  if (window.windowStart === record.windowStart && window.windowEnd === record.windowEnd) return unchanged(record);
  const { windowStart, windowEnd } = window;
  if (record.source === "model") {
    const ids = await addLabels(t.ctx, t.datasetId, [
      labelFromModelEvent(t, record, "isNot"), labelFromModelEvent(t, record, "is", { windowStart, windowEnd })
    ]);
    return changed(ids[1]);
  }
  await updateLabel(t.ctx, t.datasetId, record.labelId, record.version, { windowStart, windowEnd });
  return changed(record.labelId);
}

/**
 * On a model event, an "is X" label over it carrying the notes; on a label, a versioned update. Model
 * events have no notes of their own, so the new label stands for the event.
 */
export async function setClassEventNotes(
  t: ClassEventEditTarget, record: ClassEventRecord, notes: string
): Promise<ClassEditOutcome> {
  const current = record.source === "class" ? record.notes : "";
  if (notes === current) return unchanged(record);
  if (record.source === "model") {
    const [id] = await addLabels(t.ctx, t.datasetId, [labelFromModelEvent(t, record, "is", { notes })]);
    return changed(id);
  }
  await updateLabel(t.ctx, t.datasetId, record.labelId, record.version, { notes });
  return changed(record.labelId);
}

export function editStatusForError(err: unknown): ClassEditStatus {
  if (err instanceof LabelConflictError) return { state: "conflict", reason: err.reason, by: err.by };
  return { state: "error", message: err instanceof Error ? err.message : String(err) };
}

export function describeEditStatus(status: ClassEditStatus): string {
  switch (status.state) {
    case "idle": return "";
    case "saving": return "Saving…";
    case "saved": return "Saved";
    case "conflict": {
      const what = status.reason === "deleted" ? "Deleted by someone else" : "Changed by someone else";
      return status.by ? `${what} (user ${status.by})` : what;
    }
    case "error": return `Couldn't save: ${status.message}`;
  }
}
