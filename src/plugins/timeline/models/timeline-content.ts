import { getSnapshot, isAlive, types, Instance } from "mobx-state-tree";
import { DateTime, Duration } from "luxon";
import stringify from "json-stringify-pretty-compact";
import { ITileContentModel, TileContentModel } from "../../../models/tiles/tile-content";
import { ITileExportOptions } from "../../../models/tiles/tile-content-info";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import { getTileIdFromContent } from "../../../models/tiles/tile-model";
import { prefersReducedMotion } from "../../../utilities/dom-utils";
import { isValidDateTime } from "../../../utilities/luxon-utils";
import { SharedDataSet, SharedDataSetType } from "../../../models/shared/shared-data-set";
import { SharedSeismogram, SharedSeismogramType } from "../../shared-seismogram/shared-seismogram";
import { IDataSet, addCasesToDataSet } from "../../../models/data/data-set";
import {
  TimelineEvent, TimelineEventSource, eventColorWord, eventsOverlap, kTimelineTileType
} from "../timeline-types";
import { createStudentEventsDataSet, isStudentEventsDataSet, studentEventCase } from "./student-events";

export const kMinViewRangeSeconds = 2;
export const kNewEventViewSeconds = 360;
export const kViewAnimationMs = 600;
export const kNewEventWindowSeconds = 90;
export const kMinEventWindowSeconds = 1;

export function defaultTimelineContent(): TimelineContentModelType {
  return TimelineContentModel.create();
}

function readEvents(ds: IDataSet | undefined, source: TimelineEventSource): TimelineEvent[] {
  if (!ds) return [];
  const windowStartAttr = ds.attrFromName("windowStart");
  const windowEndAttr = ds.attrFromName("windowEnd");
  const eventTypeAttr = ds.attrFromName("eventType");
  if (!windowStartAttr || !windowEndAttr || !eventTypeAttr) {
    console.warn("Timeline: SharedDataSet missing required attribute(s)",
      { windowStart: !!windowStartAttr, windowEnd: !!windowEndAttr, eventType: !!eventTypeAttr });
    return [];
  }
  const events: TimelineEvent[] = [];
  for (const c of ds.cases) {
    const windowStart = DateTime.fromISO(ds.getStrValue(c.__id__, windowStartAttr.id));
    const windowEnd = DateTime.fromISO(ds.getStrValue(c.__id__, windowEndAttr.id));
    const eventType = ds.getStrValue(c.__id__, eventTypeAttr.id);
    if (windowStart.isValid && windowEnd.isValid && eventType) {
      events.push({ index: 0, windowStart, windowEnd, eventType, source });
    }
  }
  return events;
}

function typesInCaseOrder(ds: IDataSet | undefined): string[] {
  const attr = ds?.attrFromName("eventType");
  if (!ds || !attr) return [];
  return ds.cases.map(c => ds.getStrValue(c.__id__, attr.id));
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
  })
  .volatile(self => ({
    hoverTime: undefined as DateTime | undefined,
    isPlacingMarker: false,
    isCreatingEvent: false,
    // The event being created, before Save Event; and the view to go back to if it is cancelled.
    pendingEvent: undefined as { startMs: number, endMs: number, eventType?: string } | undefined,
    viewBeforePending: undefined as { startISO?: string, endISO?: string } | undefined,
    // The view shown while a preview is active, and the saved view it started from; see
    // `beginViewPreview`.
    viewPreview: undefined as {
      startISO?: string, endISO?: string, savedStartISO?: string, savedEndISO?: string
    } | undefined,
    viewPreviewDepth: 0,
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
    get sharedDataSets() {
      const smm = getSharedModelManager(self);
      return (smm?.getTileSharedModelsByType(self, SharedDataSet) ?? []) as SharedDataSetType[];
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
    /** The model's events, from the Wave Runner. */
    get sharedDataSet(): SharedDataSetType | undefined {
      return self.sharedDataSets.find(sds => !isStudentEventsDataSet(sds.dataSet));
    },
    get studentEventsDataSet(): SharedDataSetType | undefined {
      return self.sharedDataSets.find(sds => isStudentEventsDataSet(sds.dataSet));
    },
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
    }
  }))
  .views(self => ({
    get modelLabel(): string {
      const ds = self.sharedDataSet?.dataSet;
      if (!ds) return "";
      const attr = ds.attrFromName("modelLabel");
      if (!attr || ds.cases.length === 0) return "";
      return ds.getStrValue(ds.cases[0].__id__, attr.id) ?? "";
    },
    // A student event replaces any model event it overlaps: the student is saying what that
    // stretch of signal really is.
    get events(): TimelineEvent[] {
      const student = readEvents(self.studentEventsDataSet?.dataSet, "student");
      const model = readEvents(self.sharedDataSet?.dataSet, "model")
        .filter(m => !student.some(s => eventsOverlap(s, m)));
      const events = [...model, ...student];
      events.sort((a, b) => a.windowStart.toMillis() - b.windowStart.toMillis());
      events.forEach((e, i) => e.index = i);
      return events;
    },
    get presentEventTypes(): string[] {
      return [...typesInCaseOrder(self.sharedDataSet?.dataSet),
              ...typesInCaseOrder(self.studentEventsDataSet?.dataSet)];
    }
  }))
  .views(self => ({
    get eventTypeColorWords(): Map<string, string> {
      return new Map(self.presentEventTypes.filter(Boolean).map(type => [type, eventColorWord(type)]));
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
    // Off while an event is being created: selecting another event moves the view away from it.
    canSelectPrev(hiddenEventTypes: string[]) {
      if (self.isCreatingEvent) return false;
      return self.shownEvents(hiddenEventTypes).some(e => e.index < self.selectedEventIndex);
    },
    canSelectNext(hiddenEventTypes: string[]) {
      if (self.isCreatingEvent) return false;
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
    },
    /** The view showing `seconds` of data centered on `center`, shifted as needed to stay within the data. */
    zoomedRange(seconds: number, center: DateTime): { start: DateTime, end: DateTime } | undefined {
      if (!self.dataStartTime || !self.dataEndTime || self.dataRangeSeconds == null) return undefined;
      // Clamp to [kMinViewRangeSeconds, self.dataRangeSeconds], with the data range winning when
      // the data is shorter than the minimum
      const newRange = Math.min(Math.max(seconds, kMinViewRangeSeconds), self.dataRangeSeconds);
      let start = center.minus({ seconds: newRange / 2 });
      let end = center.plus({ seconds: newRange / 2 });
      if (start < self.dataStartTime) {
        start = self.dataStartTime;
        end = start.plus({ seconds: newRange });
      }
      if (end > self.dataEndTime) {
        end = self.dataEndTime;
        start = end.minus({ seconds: newRange });
      }
      return { start, end };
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
  .actions(self => {
    let frame: number | undefined;
    let target: { start: DateTime, end: DateTime } | undefined;
    return {
      /**
       * Move the view to [start, end] over kViewAnimationMs. The range changes by a constant ratio
       * per frame about the one time that holds its place in the view, so a jump from days to
       * minutes reads as one steady zoom rather than a snap at the end. It runs as a view preview,
       * so it is saved and undone as one change; a second call takes over the running one's preview.
       */
      animateViewRange(start: DateTime, end: DateTime) {
        const { viewStartMs: fromStart, viewRangeMs: fromRange } = self;
        const toStart = start.toMillis();
        const toRange = end.toMillis() - toStart;
        if (fromStart === undefined || !fromRange || !(toRange > 0)) return;
        const running = frame !== undefined;
        if (running) cancelAnimationFrame(frame!);
        frame = undefined;
        target = undefined;
        if (prefersReducedMotion()) {
          self.setViewRange(start, end);
          if (running) self.endViewPreview();
          return;
        }
        if (!running) self.beginViewPreview();
        target = { start, end };
        const ratio = toRange / fromRange;
        // Solving start(t) = anchor - (anchor - fromStart) * range(t) / fromRange at t = 1. With no
        // change of scale there is no such time, and the view simply pans.
        const anchor = Math.abs(Math.log(ratio)) < 1e-9
          ? undefined
          : (toStart * fromRange - fromStart * toRange) / (fromRange - toRange);
        const began = performance.now();
        const step = () => {
          if (!isAlive(self)) return;
          const t = Math.min(1, (performance.now() - began) / kViewAnimationMs);
          if (t < 1) {
            const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
            const range = fromRange * ratio ** eased;
            const startMs = anchor === undefined
              ? fromStart + (toStart - fromStart) * eased
              : anchor - (anchor - fromStart) * range / fromRange;
            self.setViewRange(DateTime.fromMillis(startMs), DateTime.fromMillis(startMs + range));
            frame = requestAnimationFrame(step);
          } else {
            frame = undefined;
            target = undefined;
            self.setViewRange(start, end);
            self.endViewPreview();
          }
        };
        frame = requestAnimationFrame(step);
      },
      /** Where the view is headed: the end of a running animation, or the view itself. */
      settledViewRange(): { startISO?: string, endISO?: string } {
        if (target) return { startISO: target.start.toISO() ?? undefined, endISO: target.end.toISO() ?? undefined };
        return { startISO: self.viewStartTimeISO, endISO: self.viewEndTimeISO };
      }
    };
  })
  .actions(self => ({
    fitToData() {
      if (self.dataStartTime && self.dataEndTime) {
        self.setViewRange(self.dataStartTime, self.dataEndTime);
      }
    },
    zoomToSeconds(seconds: number, center: DateTime) {
      const range = self.zoomedRange(seconds, center);
      if (range) self.setViewRange(range.start, range.end);
    },
    setPendingEventWindow(startMs: number, endMs: number) {
      if (!self.pendingEvent || !self.dataStartTime || !self.dataEndTime) return;
      const start = Math.max(startMs, self.dataStartTime.toMillis());
      const end = Math.min(endMs, self.dataEndTime.toMillis());
      if (end - start < kMinEventWindowSeconds * 1000) return;
      self.pendingEvent = { ...self.pendingEvent, startMs: start, endMs: end };
    },
    setPendingEventType(eventType: string) {
      if (self.pendingEvent) self.pendingEvent = { ...self.pendingEvent, eventType };
    },
    cancelEventCreation() {
      const saved = self.viewBeforePending;
      if (saved?.startISO && saved.endISO) {
        self.animateViewRange(DateTime.fromISO(saved.startISO), DateTime.fromISO(saved.endISO));
      }
      self.pendingEvent = undefined;
      self.viewBeforePending = undefined;
      self.isCreatingEvent = false;
    },
    /**
     * A pan takes a pending event's window along at the same place in the view, so a student can
     * slide it over the data to find where the event begins and ends.
     */
    panView(start: DateTime, end: DateTime) {
      const shiftMs = self.viewStartMs === undefined ? 0 : start.toMillis() - self.viewStartMs;
      self.setViewRange(start, end);
      const pending = self.pendingEvent;
      if (!pending || !shiftMs || !self.dataStartTime || !self.dataEndTime) return;
      const widthMs = pending.endMs - pending.startMs;
      const startMs = Math.max(self.dataStartTime.toMillis(),
        Math.min(pending.startMs + shiftMs, self.dataEndTime.toMillis() - widthMs));
      self.pendingEvent = { ...pending, startMs, endMs: startMs + widthMs };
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
    /** Shift the view by `seconds` (negative is left), stopping at the edges of the data. */
    panBy(seconds: number) {
      if (!self.viewStartTime || self.viewRangeSeconds == null) return;
      if (!self.dataStartTime || !self.dataEndTime) return;

      const range = self.viewRangeSeconds;
      let newStart = self.viewStartTime.plus({ seconds });
      const latestStart = self.dataEndTime.minus({ seconds: range });
      if (newStart > latestStart) newStart = latestStart;
      if (newStart < self.dataStartTime) newStart = self.dataStartTime;

      self.panView(newStart, newStart.plus({ seconds: range }));
    },
    /** Scale the view range by `factor`, centered on `center` (default: the center of the view). */
    zoom(factor: number, center?: DateTime) {
      if (!self.viewStartTime || self.viewRangeSeconds == null) return;
      center ??= self.viewStartTime.plus({ seconds: self.viewRangeSeconds / 2 });
      self.zoomToSeconds(self.viewRangeSeconds * factor, center);
    },
    beginPendingEvent(center: DateTime) {
      if (!self.dataStartTime || !self.dataEndTime) return;
      self.viewBeforePending = self.settledViewRange();
      const range = self.zoomedRange(kNewEventViewSeconds, center);
      if (range) self.animateViewRange(range.start, range.end);
      const halfMs = kNewEventWindowSeconds * 500;
      self.pendingEvent = {
        startMs: Math.max(center.toMillis() - halfMs, self.dataStartTime.toMillis()),
        endMs: Math.min(center.toMillis() + halfMs, self.dataEndTime.toMillis())
      };
    },
    startCreatingEvent() {
      self.stopPlacingMarker();
      self.isCreatingEvent = true;
    },
    // A click on the plot can only mean one of marker placement or event creation.
    startPlacingMarker() {
      if (self.isCreatingEvent) self.cancelEventCreation();
      self.isPlacingMarker = true;
    },
    selectEvent(index: number) {
      const events = self.events;
      if (events.length === 0) return;
      self.selectedEventIndex = Math.max(0, Math.min(index, events.length - 1));
      self.focusEvent();
    }
  }))
  .actions(self => ({
    panLeft() {
      if (self.viewRangeSeconds != null) self.panBy(-self.viewRangeSeconds / 4);
    },
    panRight() {
      if (self.viewRangeSeconds != null) self.panBy(self.viewRangeSeconds / 4);
    },
    toggleEventType(eventType: string) {
      if (self.hiddenEventTypes.includes(eventType)) {
        // Every match, not the first: a hand-edited document could hold the type twice.
        self.hiddenEventTypes.replace(self.hiddenEventTypes.filter(t => t !== eventType));
      } else {
        self.hiddenEventTypes.push(eventType);
      }
    },
    selectNextEvent(hiddenEventTypes: string[]) {
      if (!self.canSelectNext(hiddenEventTypes)) return;
      const next = self.shownEvents(hiddenEventTypes).find(e => e.index > self.selectedEventIndex);
      if (next) self.selectEvent(next.index);
    },
    selectPrevEvent(hiddenEventTypes: string[]) {
      if (!self.canSelectPrev(hiddenEventTypes)) return;
      const shownBefore = self.shownEvents(hiddenEventTypes).filter(e => e.index < self.selectedEventIndex);
      const prev = shownBefore[shownBefore.length - 1];
      if (prev) self.selectEvent(prev.index);
    },
    getOrCreateStudentEventsDataSet(): SharedDataSetType | undefined {
      if (self.studentEventsDataSet) return self.studentEventsDataSet;
      const smm = getSharedModelManager(self);
      if (!smm?.isReady) return undefined;
      const sharedDataSet = SharedDataSet.create({
        providerId: getTileIdFromContent(self), dataSet: createStudentEventsDataSet()
      });
      smm.addTileSharedModel(self, sharedDataSet);
      return sharedDataSet as SharedDataSetType;
    }
  }))
  .actions(self => ({
    /** Whether the event was saved: it needs a type, a station and a table to go in. */
    saveStudentEvent(createdBy: string): boolean {
      const pending = self.pendingEvent;
      const station = self.sharedSeismogram?.station;
      if (!pending?.eventType || !station) return false;
      const dataSet = self.getOrCreateStudentEventsDataSet()?.dataSet;
      if (!dataSet) return false;
      addCasesToDataSet(dataSet, [studentEventCase({
        windowStartMs: pending.startMs, windowEndMs: pending.endMs, eventType: pending.eventType,
        station, createdBy, createdAtMs: Date.now()
      })]);
      const saved = self.events.find(e => e.source === "student"
        && e.windowStart.toMillis() === pending.startMs && e.windowEnd.toMillis() === pending.endMs);
      if (saved) self.selectedEventIndex = saved.index;
      self.pendingEvent = undefined;
      self.viewBeforePending = undefined;
      self.isCreatingEvent = false;
      return true;
    }
  }));

export interface TimelineContentModelType extends Instance<typeof TimelineContentModel> {}

export function isTimelineContentModel(model?: ITileContentModel): model is TimelineContentModelType {
  return model?.type === kTimelineTileType;
}
