import { getSnapshot, isAlive, types, Instance } from "mobx-state-tree";
import { DateTime, Duration } from "luxon";
import stringify from "json-stringify-pretty-compact";
import { ITileContentModel, TileContentModel } from "../../../models/tiles/tile-content";
import { ITileExportOptions } from "../../../models/tiles/tile-content-info";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import { isValidDateTime } from "../../../utilities/luxon-utils";
import { SharedDataSet, SharedDataSetType } from "../../../models/shared/shared-data-set";
import { SharedSeismogram, SharedSeismogramType } from "../../shared-seismogram/shared-seismogram";
import {
  applyLabelsToDataSet, createClassEventsDataSet, getClassEventRecord, getRecordId, isClassEventsDataSet, kClassSource,
  kKindAttrName, kModelEventIdAttrName, kModelSource, kSourceAttrName
} from "../../shared-seismogram/class-events-dataset";
import { getTileModel } from "../../../models/document/shared-model-document-manager";
import { asBackground } from "../../../models/history/without-undo";
import {
  ClassLabel, datasetIdForClass, IClassLabelContext, isModelEventHidden, LabelForHiding, LabelKind, StationKey,
  stationKeyFor, TimeWindow
} from "../../../models/stores/seismic/class-labels";
import { ensureClassDataset, subscribeToLabels } from "../../../models/stores/seismic/class-label-service";
import {
  ClassEditOutcome, ClassEditStatus, ClassEventEditTarget, ClassEventRecord, editStatusForError
} from "../../../models/stores/seismic/class-event-edits";
import { IDataSet } from "../../../models/data/data-set";
import { TimelineEvent, kEventColorWords, kTimelineTileType } from "../timeline-types";

export const kMinViewRangeSeconds = 2;

/** How long an edit may wait for the refresh to show it before it is reported saved anyway. */
export const kClassEditSettleTimeoutMs = 15000;

/** An edit that has been written and that the refresh hasn't shown yet. */
interface PendingClassEdit {
  /** The record edited; undefined for an added event. */
  record?: ClassEventRecord;
  /** The record that now stands for the event; undefined after a delete. */
  recordId?: string;
}

/** Whether the dataset shows a written edit: its new label, the label's next version, or the deletion. */
function isClassEditShown(dataSet: IDataSet, events: TimelineEvent[], { record, recordId }: PendingClassEdit) {
  const caseIdOf = (id: string) => dataSet.cases.find(c => getRecordId(dataSet, c.__id__) === id)?.__id__;
  if (record?.source === "class") {
    const caseId = caseIdOf(record.labelId);
    if (!recordId) return !caseId;
    const current = caseId ? getClassEventRecord(dataSet, caseId) : undefined;
    return current?.source === "class" && current.version > record.version;
  }
  if (recordId) return !!caseIdOf(recordId);
  // A deleted model event stays in the dataset; the label written over it hides it.
  return !!record && !events.some(event => event.recordId === record.eventId);
}

/** Event types offered for class events whatever the dataset holds. */
export const kStandardClassEventTypes = ["Earthquake", "Manmade", "Unknown"];

export function defaultTimelineContent(): TimelineContentModelType {
  return TimelineContentModel.create();
}

export const TimelineContentModel = TileContentModel
  .named("TimelineTool")
  .props({
    type: types.optional(types.literal(kTimelineTileType), kTimelineTileType),
    viewStartTimeISO: types.maybe(types.string),
    viewEndTimeISO: types.maybe(types.string),
    hiddenEventTypes: types.array(types.string),
    markerTimeISO: types.maybe(types.string),
    selectedEventIndex: types.optional(types.number, 0),
    /** The class dataset whose labels keep this Timeline's events dataset up to date. */
    classDatasetId: types.maybe(types.string),
  })
  .volatile(self => ({
    hoverTime: undefined as DateTime | undefined,
    isPlacingMarker: false,
    // The view shown while a preview is active, and the saved view it started from; see
    // `beginViewPreview`.
    viewPreview: undefined as {
      startISO?: string, endISO?: string, savedStartISO?: string, savedEndISO?: string
    } | undefined,
    viewPreviewDepth: 0,
    /** How the last edit of a class event went; see `runClassEventEdit`. */
    classEditStatus: { state: "idle" } as ClassEditStatus,
    /** The edit being saved, until the refresh shows it; see `runClassEventEdit`. */
    pendingClassEdit: undefined as PendingClassEdit | undefined,
    /**
     * The record that now stands for the event being edited, selected once the refresh shows the edit,
     * unless the user selects another event first.
     */
    pendingSelectionRecordId: undefined as string | undefined,
    isAddingClassEvent: false,
    /** The type an event added by dragging gets. */
    newClassEventType: "Earthquake",
    /** The range being dragged out while adding an event. */
    addPreview: undefined as TimeWindow | undefined,
  }))
  .views(self => ({
    get isUserResizable() {
      return true;
    },
    exportJson(options?: ITileExportOptions) {
      return stringify(getSnapshot(self), {maxLength: 200});
    },
    get sharedSeismogram() {
      const smm = getSharedModelManager(self);
      return smm?.getTileSharedModelsByType(self, SharedSeismogram)[0] as SharedSeismogramType | undefined;
    },
    get sharedDataSet() {
      const smm = getSharedModelManager(self);
      return smm?.getTileSharedModelsByType(self, SharedDataSet)[0] as SharedDataSetType | undefined;
    },
    get viewStartTime() {
      const iso = self.viewPreview ? self.viewPreview.startISO : self.viewStartTimeISO;
      if (!iso) return undefined;
      const time = DateTime.fromISO(iso);
      return time.isValid ? time : undefined;
    },
    get viewEndTime() {
      const iso = self.viewPreview ? self.viewPreview.endISO : self.viewEndTimeISO;
      if (!iso) return undefined;
      const time = DateTime.fromISO(iso);
      return time.isValid ? time : undefined;
    },
    get markerTime() {
      const iso = self.markerTimeISO;
      if (!iso) return undefined;
      const time = DateTime.fromISO(iso);
      return time.isValid ? time : undefined;
    }
  }))
  .views(self => ({
    get hasStationData() {
      return !!self.sharedSeismogram?.station;
    },
    get dataStartTime(): DateTime | undefined {
      return self.sharedSeismogram?.startTime;
    },
    get dataEndTime(): DateTime | undefined {
      return self.sharedSeismogram?.endTime;
    },
    get viewRangeSeconds() {
      if (!self.viewStartTime || !self.viewEndTime) return undefined;
      return self.viewEndTime.diff(self.viewStartTime, "seconds").seconds;
    },
    get viewStartMs() {
      return self.viewStartTime?.toMillis();
    },
    get viewEndMs() {
      return self.viewEndTime?.toMillis();
    },
    get viewRangeMs() {
      if (!self.viewStartTime || !self.viewEndTime) return undefined;
      return self.viewEndTime.diff(self.viewStartTime).milliseconds;
    },
    /**
     * The events to draw. In a class events dataset, that is every "is" label and every model event
     * that no live label hides (see `isModelEventHidden`); "isNot" labels aren't drawn. A dataset
     * without a source column draws every row.
     */
    get events(): TimelineEvent[] {
      const ds = self.sharedDataSet?.dataSet;
      if (!ds) return [];
      const windowStartAttr = ds.attrFromName("windowStart");
      const windowEndAttr = ds.attrFromName("windowEnd");
      const eventTypeAttr = ds.attrFromName("eventType");
      if (!windowStartAttr || !windowEndAttr || !eventTypeAttr) {
        console.warn("Timeline: SharedDataSet missing required attribute(s)",
          { windowStart: !!windowStartAttr, windowEnd: !!windowEndAttr, eventType: !!eventTypeAttr });
        return [];
      }
      const sourceAttr = ds.attrFromName(kSourceAttrName);
      const kindAttr = ds.attrFromName(kKindAttrName);
      const modelEventIdAttr = ds.attrFromName(kModelEventIdAttrName);

      const rows: Array<{ event: TimelineEvent, kind: string, modelEventId: string }> = [];
      for (const c of ds.cases) {
        const startStr = ds.getStrValue(c.__id__, windowStartAttr.id);
        const endStr = ds.getStrValue(c.__id__, windowEndAttr.id);
        const eventType = ds.getStrValue(c.__id__, eventTypeAttr.id);
        const windowStart = DateTime.fromISO(startStr);
        const windowEnd = DateTime.fromISO(endStr);
        if (!windowStart.isValid || !windowEnd.isValid || !eventType) continue;
        const event: TimelineEvent = {
          index: 0, caseId: c.__id__, recordId: getRecordId(ds, c.__id__), windowStart, windowEnd, eventType
        };
        const source = sourceAttr && ds.getStrValue(c.__id__, sourceAttr.id);
        if (source === kModelSource || source === kClassSource) event.source = source;
        rows.push({
          event,
          kind: kindAttr ? ds.getStrValue(c.__id__, kindAttr.id) : "",
          modelEventId: modelEventIdAttr ? ds.getStrValue(c.__id__, modelEventIdAttr.id) : ""
        });
      }

      // The dataset holds only live labels, so every class row counts.
      const labels: LabelForHiding[] = rows
        .filter(({ event, kind }) => event.source === kClassSource && (kind === "is" || kind === "isNot"))
        .map(({ event, kind, modelEventId }) => ({
          windowStart: event.windowStart.toMillis(), windowEnd: event.windowEnd.toMillis(),
          eventType: event.eventType, kind: kind as LabelKind, modelEventId: modelEventId || null
        }));
      const isDrawn = ({ event, kind }: typeof rows[number]) => {
        if (event.source === kClassSource) return kind !== "isNot";
        if (event.source === kModelSource) {
          return !isModelEventHidden({
            eventId: event.recordId, eventType: event.eventType,
            windowStart: event.windowStart.toMillis(), windowEnd: event.windowEnd.toMillis()
          }, labels);
        }
        return true;
      };

      const events = rows.filter(isDrawn).map(row => row.event);
      events.sort((a, b) => a.windowStart.toMillis() - b.windowStart.toMillis());
      events.forEach((e, i) => e.index = i);
      return events;
    },
    get modelLabel(): string {
      const ds = self.sharedDataSet?.dataSet;
      if (!ds) return "";
      const attr = ds.attrFromName("modelLabel");
      if (!attr || ds.cases.length === 0) return "";
      return ds.getStrValue(ds.cases[0].__id__, attr.id) ?? "";
    },
    /**
     * What the class label refresh listens to: the seismogram's station and time range. Undefined while
     * the refresh can't run: with no station or valid range, with a dataset that isn't a class events
     * dataset, or with no dataset while the shared model manager can't link one yet.
     */
    get classLabelRefreshKey(): string | undefined {
      const { station, startTime, endTime } = self.sharedSeismogram ?? {};
      if (!station || !startTime?.isValid || !endTime?.isValid) return undefined;
      const dataSet = self.sharedDataSet?.dataSet;
      if (dataSet ? !isClassEventsDataSet(dataSet) : !getSharedModelManager(self)?.isReady) return undefined;
      return `${station.id} ${startTime.toMillis()} ${endTime.toMillis()}`;
    },
    /** Whether this Timeline's events are class events it can edit: it knows its class dataset and station. */
    get canEditClassEvents(): boolean {
      return isClassEventsDataSet(self.sharedDataSet?.dataSet) && !!self.classDatasetId
        && !!self.sharedSeismogram?.station;
    },
    classEventRecord(event: TimelineEvent): ClassEventRecord | undefined {
      const ds = self.sharedDataSet?.dataSet;
      return ds ? getClassEventRecord(ds, event.caseId) : undefined;
    },
    /** Every event type in the dataset, drawn or not, and the standard ones, sorted. */
    get classEventTypes(): string[] {
      const eventTypes = new Set(kStandardClassEventTypes);
      const ds = self.sharedDataSet?.dataSet;
      const attrId = ds?.attrFromName("eventType")?.id;
      if (ds && attrId) {
        ds.cases.forEach(c => {
          const type = ds.getStrValue(c.__id__, attrId);
          if (type) eventTypes.add(type);
        });
      }
      return [...eventTypes].sort();
    },
    get eventTypeColorWords(): Map<string, string> {
      const ds = self.sharedDataSet?.dataSet;
      if (!ds) return new Map();
      const eventTypeAttr = ds.attrFromName("eventType");
      if (!eventTypeAttr) return new Map();

      const colorMap = new Map<string, string>();
      let colorIndex = 0;
      for (const c of ds.cases) {
        const eventType = ds.getStrValue(c.__id__, eventTypeAttr.id);
        if (eventType && !colorMap.has(eventType) && colorIndex < kEventColorWords.length) {
          colorMap.set(eventType, kEventColorWords[colorIndex]);
          colorIndex++;
        }
      }
      return colorMap;
    }
  }))
  .views(self => ({
    /**
     * The events whose type is still switched on in the Event Key. The hidden set is passed in
     * rather than read from here because it belongs to a pane, not to the document: see
     * `HiddenEventTypesContext`.
     */
    shownEvents(hiddenEventTypes: string[]): TimelineEvent[] {
      return self.events.filter(e => !hiddenEventTypes.includes(e.eventType));
    }
  }))
  .views(self => ({
    get dataRangeSeconds() {
      if (!self.dataStartTime || !self.dataEndTime) return undefined;
      return self.dataEndTime.diff(self.dataStartTime, "seconds").seconds;
    },
    get viewRangeDurationText() {
      const totalSeconds = self.viewRangeSeconds;
      if (totalSeconds == null) return undefined;
      return Duration.fromObject({ seconds: totalSeconds })
        .shiftTo("weeks", "days", "hours", "minutes", "seconds")
        .toHuman({ showZeros: false });
    },
    get canZoomIn() {
      const range = self.viewRangeSeconds;
      return range !== undefined && range > kMinViewRangeSeconds;
    },
    get canPanLeft() {
      return !!self.viewStartTime && !!self.dataStartTime && self.viewStartTime > self.dataStartTime;
    },
    get canPanRight() {
      return !!self.viewEndTime && !!self.dataEndTime && self.viewEndTime < self.dataEndTime;
    },
    // The events inside the current view. EventOverlay draws these less whatever its pane has
    // switched off in the Event Key.
    get visibleEvents(): TimelineEvent[] {
      if (!self.viewStartTime || !self.viewEndTime) return [];
      return self.events.filter(e =>
        e.windowEnd > self.viewStartTime! && e.windowStart < self.viewEndTime!
      );
    },
    get selectedEvent(): TimelineEvent | undefined {
      const events = self.events;
      if (events.length === 0) return undefined;
      const idx = Math.max(0, Math.min(self.selectedEventIndex, events.length - 1));
      return events[idx];
    },
    // Prev and Next walk the shown events, so a switched-off type is stepped over rather than
    // being zoomed to by `focusEvent` and left invisible. Numbering is untouched: an event keeps
    // its index in the full list however many types are off.
    canSelectPrev(hiddenEventTypes: string[]) {
      return self.shownEvents(hiddenEventTypes).some(e => e.index < self.selectedEventIndex);
    },
    canSelectNext(hiddenEventTypes: string[]) {
      return self.shownEvents(hiddenEventTypes).some(e => e.index > self.selectedEventIndex);
    },
    // The label keeps the selected event's number even when its type is switched off and nothing
    // is drawn for it. Clearing the selection instead would move the view out from under a reader
    // who only meant to filter the key.
    get selectedEventLabel() {
      if (self.events.length === 0) return "Event";
      return `Event ${self.selectedEventIndex + 1}`;
    },
    timeToViewPct(time: DateTime): number | undefined {
      const { viewStartMs, viewRangeMs } = self;
      if (viewStartMs === undefined || viewRangeMs === undefined || viewRangeMs <= 0) return undefined;
      return (time.toMillis() - viewStartMs) / viewRangeMs * 100;
    },
    // The inverse of timeToViewPct. Callers clamp their own input to the view, so clamping here
    // to the loaded data is the backstop: whatever the percentage, the time is one the data covers.
    viewPctToTime(pct: number): DateTime | undefined {
      const { viewStartMs, viewRangeMs } = self;
      if (viewStartMs === undefined || viewRangeMs === undefined || viewRangeMs <= 0) return undefined;
      const ms = viewStartMs + pct / 100 * viewRangeMs;
      const min = self.dataStartTime?.toMillis() ?? ms;
      const max = self.dataEndTime?.toMillis() ?? ms;
      const time = DateTime.fromMillis(Math.min(Math.max(ms, min), max));
      return time.isValid ? time : undefined;
    },
    // Changing the Wave Runner's station or dates moves the data out from under a placed marker.
    // The view can never leave the data, so a marker outside it cannot be panned to, dragged or
    // deleted: whatever still refers to one has to ask whether it is reachable first.
    get isMarkerInData() {
      const { markerTime, dataStartTime, dataEndTime } = self;
      if (!markerTime || !dataStartTime || !dataEndTime) return false;
      return markerTime >= dataStartTime && markerTime <= dataEndTime;
    }
  }))
  .views(self => ({
    get canZoomOut() {
      const viewRange = self.viewRangeSeconds;
      const dataRange = self.dataRangeSeconds;
      if (viewRange === undefined || dataRange === undefined) return false;
      return viewRange < dataRange;
    }
  }))
  .views(self => ({
    get canFitToData() {
      return self.canZoomOut;
    }
  }))
  .actions(self => ({
    setHoverTime(time: DateTime) {
      self.hoverTime = time;
    },
    clearHoverTime() {
      self.hoverTime = undefined;
    },
    setMarkerTime(time: DateTime) {
      self.markerTimeISO = time.toUTC().toISO() ?? undefined;
      self.isPlacingMarker = false;
      self.hoverTime = undefined;
    },
    clearMarkerTime() {
      self.markerTimeISO = undefined;
    },
    startPlacingMarker() {
      self.isPlacingMarker = true;
    },
    stopPlacingMarker() {
      self.isPlacingMarker = false;
      self.hoverTime = undefined;
    },
    setViewRange(start: DateTime, end: DateTime) {
      if (!isValidDateTime(start) || !isValidDateTime(end) || start >= end) return;
      const startISO = start.toISO() ?? undefined;
      const endISO = end.toISO() ?? undefined;
      if (self.viewPreview) {
        self.viewPreview = { ...self.viewPreview, startISO, endISO };
      } else {
        self.viewStartTimeISO = startISO;
        self.viewEndTimeISO = endISO;
      }
    },
    /**
     * Until `endViewPreview`, view changes are shown but not saved, so that a continuous gesture
     * like a drag is saved, and undone, as a single change. Previews nest, so gestures that overlap,
     * such as two pointers on different controls, are saved together when the last one ends. If the
     * saved view changes meanwhile (e.g. an undo), the preview is discarded rather than saved over it.
     */
    beginViewPreview() {
      if (self.viewPreviewDepth++ === 0) {
        const { viewStartTimeISO, viewEndTimeISO } = self;
        self.viewPreview = {
          startISO: viewStartTimeISO, endISO: viewEndTimeISO,
          savedStartISO: viewStartTimeISO, savedEndISO: viewEndTimeISO
        };
      }
    },
    endViewPreview() {
      if (self.viewPreviewDepth === 0) {
        // An end without a begin is a bug. Ignore it, so that the count can't go below zero and stop
        // the next preview from starting.
        if (process.env.NODE_ENV !== "production") {
          console.warn("Timeline: endViewPreview called without a matching beginViewPreview");
        }
        return;
      }
      if (--self.viewPreviewDepth > 0) return;
      const preview = self.viewPreview;
      self.viewPreview = undefined;
      if (!preview) return;
      if (preview.savedStartISO !== self.viewStartTimeISO || preview.savedEndISO !== self.viewEndTimeISO) return;
      if (preview.startISO !== self.viewStartTimeISO) self.viewStartTimeISO = preview.startISO;
      if (preview.endISO !== self.viewEndTimeISO) self.viewEndTimeISO = preview.endISO;
    }
  }))
  .actions(self => ({
    fitToData() {
      if (self.dataStartTime && self.dataEndTime) {
        self.setViewRange(self.dataStartTime, self.dataEndTime);
      }
    },
    /**
     * Scale the view range by `factor`, centered on `center` (default: the center of the view).
     * The view is shifted as needed to stay within the data.
     */
    zoom(factor: number, center?: DateTime) {
      if (!self.viewStartTime || self.viewRangeSeconds == null) return;
      if (!self.dataStartTime || !self.dataEndTime || self.dataRangeSeconds == null) return;

      // Clamp to [kMinViewRangeSeconds, self.dataRangeSeconds], with the data range winning when
      // the data is shorter than the minimum
      const newRange = Math.min(Math.max(self.viewRangeSeconds * factor, kMinViewRangeSeconds), self.dataRangeSeconds);
      center ??= self.viewStartTime.plus({ seconds: self.viewRangeSeconds / 2 });
      let newStart = center.minus({ seconds: newRange / 2 });
      let newEnd = center.plus({ seconds: newRange / 2 });

      // Shift if bumping into edges
      if (newStart < self.dataStartTime) {
        newStart = self.dataStartTime;
        newEnd = newStart.plus({ seconds: newRange });
      }
      if (newEnd > self.dataEndTime) {
        newEnd = self.dataEndTime;
        newStart = newEnd.minus({ seconds: newRange });
      }

      self.setViewRange(newStart, newEnd);
    },
    /** Shift the view by `seconds` (negative is left), stopping at the edges of the data. */
    panBy(seconds: number) {
      if (!self.viewStartTime || self.viewRangeSeconds == null) return;
      if (!self.dataStartTime || !self.dataEndTime) return;

      const range = self.viewRangeSeconds;
      let newStart = self.viewStartTime.plus({ seconds });
      const latestStart = self.dataEndTime.minus({ seconds: range });
      if (newStart > latestStart) newStart = latestStart;
      if (newStart < self.dataStartTime) newStart = self.dataStartTime;

      self.setViewRange(newStart, newStart.plus({ seconds: range }));
    },
    focusEvent() {
      const event = self.selectedEvent;
      if (!event) return;
      // Adjust view to show the event with 25% padding
      const durationSeconds = event.windowEnd.diff(event.windowStart, "seconds").seconds;
      const paddingSeconds = durationSeconds * 0.25;
      let newStart = event.windowStart.minus({ seconds: paddingSeconds });
      let newEnd = event.windowEnd.plus({ seconds: paddingSeconds });
      // Clamp to data bounds
      if (self.dataStartTime && newStart < self.dataStartTime) {
        newStart = self.dataStartTime;
      }
      if (self.dataEndTime && newEnd > self.dataEndTime) {
        newEnd = self.dataEndTime;
      }
      self.setViewRange(newStart, newEnd);
    }
  }))
  .actions(self => ({
    panLeft() {
      if (self.viewRangeSeconds != null) self.panBy(-self.viewRangeSeconds / 4);
    },
    panRight() {
      if (self.viewRangeSeconds != null) self.panBy(self.viewRangeSeconds / 4);
    },
    selectEvent(index: number) {
      self.pendingSelectionRecordId = undefined;
      const events = self.events;
      if (events.length === 0) return;
      self.selectedEventIndex = Math.max(0, Math.min(index, events.length - 1));
      self.focusEvent();
    }
  }))
  .actions(self => ({
    toggleEventType(eventType: string) {
      if (self.hiddenEventTypes.includes(eventType)) {
        // Every match, not the first: a hand-edited document could hold the type twice.
        self.hiddenEventTypes.replace(self.hiddenEventTypes.filter(t => t !== eventType));
      } else {
        self.hiddenEventTypes.push(eventType);
      }
    },
    selectNextEvent(hiddenEventTypes: string[]) {
      const next = self.shownEvents(hiddenEventTypes).find(e => e.index > self.selectedEventIndex);
      if (next) self.selectEvent(next.index);
    },
    selectPrevEvent(hiddenEventTypes: string[]) {
      const shownBefore = self.shownEvents(hiddenEventTypes).filter(e => e.index < self.selectedEventIndex);
      const prev = shownBefore[shownBefore.length - 1];
      if (prev) self.selectEvent(prev.index);
    }
  }))
  .actions(self => ({
    setClassEditStatus(status: ClassEditStatus) {
      self.classEditStatus = status;
    },
    startWaitingForClassEdit(pending: PendingClassEdit) {
      self.pendingClassEdit = pending;
      self.pendingSelectionRecordId = pending.recordId;
    },
    /**
     * Ends a save once the dataset shows the edit, or regardless when `force` is set: reports it saved
     * and selects the record that now stands for the event. The selection follows from the edit, so
     * this isn't undoable on its own.
     */
    settleClassEdit(force = false) {
      const pending = self.pendingClassEdit;
      const dataSet = self.sharedDataSet?.dataSet;
      if (!pending || (!force && !(dataSet && isClassEditShown(dataSet, self.events, pending)))) return;
      // Called from the refresh, this is already part of its background entry.
      asBackground({ producerTileId: getTileModel(self)?.id, unlessChildAction: true });
      self.pendingClassEdit = undefined;
      self.classEditStatus = { state: "saved" };
      const selectId = self.pendingSelectionRecordId;
      self.pendingSelectionRecordId = undefined;
      const index = selectId ? self.events.findIndex(event => event.recordId === selectId) : -1;
      if (index >= 0 && index !== self.selectedEventIndex) self.selectedEventIndex = index;
    }
  }))
  .actions(self => ({
    /**
     * Brings the label rows of the events dataset in line with a snapshot of the class's live labels.
     * The selection is an index into the drawn events, so it is moved to wherever the selected event
     * ends up; if that event is no longer drawn, the index stays and is clamped as usual. Recorded as a
     * background history entry, which isn't undoable; a snapshot that changes nothing leaves no entry.
     */
    applyClassLabels(labels: ClassLabel[]) {
      asBackground({ producerTileId: getTileModel(self)?.id });
      const dataSet = self.sharedDataSet?.dataSet;
      if (!dataSet || !isClassEventsDataSet(dataSet)) return;
      const selectedRecordId = self.selectedEvent?.recordId;
      if (!applyLabelsToDataSet(dataSet, labels)) return;
      const index = self.events.findIndex(event => event.recordId === selectedRecordId);
      if (index >= 0 && index !== self.selectedEventIndex) self.selectedEventIndex = index;
      self.settleClassEdit();
    },
    setAddingClassEvent(adding: boolean) {
      self.isAddingClassEvent = adding;
      if (!adding) self.addPreview = undefined;
    },
    setNewClassEventType(eventType: string) {
      self.newClassEventType = eventType;
    },
    setAddPreview(window?: TimeWindow) {
      self.addPreview = window;
    }
  }))
  .actions(self => ({
    /**
     * Runs one edit of `record` (none for an added event) and reports it in `classEditStatus`. The edit
     * writes labels and nothing else: the change reaches the dataset through the refresh. So the status
     * stays saving, and a second edit is dropped, until the dataset shows the change (or, failing that,
     * for `kClassEditSettleTimeoutMs`); an edit made from a stale copy would otherwise conflict with the
     * user's own write. Then it is saved, and the record that now stands for the event is selected. An
     * edit that writes nothing leaves the status idle; a failed one reports why.
     */
    async runClassEventEdit(
      ctx: IClassLabelContext, edit: (target: ClassEventEditTarget) => Promise<ClassEditOutcome>,
      record?: ClassEventRecord
    ) {
      const station = self.sharedSeismogram?.station;
      const datasetId = self.classDatasetId;
      if (!self.canEditClassEvents || !station || !datasetId || self.classEditStatus.state === "saving") return;
      self.setClassEditStatus({ state: "saving" });
      let outcome: ClassEditOutcome;
      try {
        outcome = await edit({ ctx, datasetId, station: stationKeyFor(station) });
      } catch (err) {
        if (isAlive(self)) self.setClassEditStatus(editStatusForError(err));
        return;
      }
      if (!isAlive(self)) return;
      if (!outcome.changed) {
        self.setClassEditStatus({ state: "idle" });
        return;
      }
      const pending: PendingClassEdit = { record, recordId: outcome.recordId };
      self.startWaitingForClassEdit(pending);
      self.settleClassEdit();
      setTimeout(() => {
        if (isAlive(self) && self.pendingClassEdit === pending) self.settleClassEdit(true);
      }, kClassEditSettleTimeoutMs);
    }
  }))
  .actions(self => {
    let refreshCount = 0;
    let unsubscribe: (() => void) | undefined;
    /** The refresh key and context the current listener was started with. */
    let listeningFor: string | undefined;
    // Changes whenever listening starts or stops, so a start still waiting on Firestore can tell
    // that it was stopped meanwhile.
    let listenerGeneration = 0;

    function stopListening() {
      listenerGeneration++;
      listeningFor = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
    }

    function listen(ctx: IClassLabelContext, station: StationKey, range: TimeWindow) {
      const generation = ++listenerGeneration;
      ensureClassDataset(ctx)
        .then(defaultDatasetId => {
          if (generation !== listenerGeneration || !isAlive(self)) return;
          unsubscribe = subscribeToLabels(ctx, self.classDatasetId ?? defaultDatasetId, station, range,
            labels => { if (isAlive(self)) self.applyClassLabels(labels); },
            err => console.warn("Timeline: stopped listening for class labels", err));
        })
        .catch(err => console.warn("Timeline: can't listen for class labels", err));
    }

    return {
      /**
       * Keeps the events dataset up to date with the class's labels on this Timeline's station and
       * time range. Calls are counted, and listening stops once each has been matched by
       * `stopClassLabelRefresh`. Callers start it once `classLabelRefreshKey` is defined, and stop and
       * start it again when the key changes; a start with a new key or context moves the listener to
       * them. A Timeline with no dataset gets an empty class events dataset. Failures are logged; the
       * dataset then stays as it was saved.
       */
      startClassLabelRefresh(ctx: IClassLabelContext) {
        asBackground({ producerTileId: getTileModel(self)?.id });
        refreshCount++;

        const key = self.classLabelRefreshKey;
        const { station, startTime, endTime } = self.sharedSeismogram ?? {};
        if (!key || !station || !startTime || !endTime) return;
        const target = [key, ctx.firestoreRoot, ctx.userId, ctx.classHash].join(" ");
        if (target === listeningFor) return;
        stopListening();

        if (!self.sharedDataSet) {
          getSharedModelManager(self)?.addTileSharedModel(self,
            SharedDataSet.create({ dataSet: createClassEventsDataSet() }));
        }
        if (!self.classDatasetId) self.classDatasetId = datasetIdForClass(ctx.classHash);

        listeningFor = target;
        listen(ctx, stationKeyFor(station), { windowStart: startTime.toMillis(), windowEnd: endTime.toMillis() });
      },
      stopClassLabelRefresh() {
        if (refreshCount === 0) return;
        if (--refreshCount === 0) stopListening();
      },
      beforeDestroy() {
        stopListening();
      }
    };
  });

export interface TimelineContentModelType extends Instance<typeof TimelineContentModel> {}

export function isTimelineContentModel(model?: ITileContentModel): model is TimelineContentModelType {
  return model?.type === kTimelineTileType;
}
