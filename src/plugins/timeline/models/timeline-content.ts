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
import { IDataSet } from "../../../models/data/data-set";
import { TimelineEvent, eventColorWord, kTimelineTileType } from "../timeline-types";
import {
  addStudentEvent, createEventsDataSet, deleteEvent, getEventSource, isEventDeleted
} from "../../shared-seismogram/events-table";

export const kMinViewRangeSeconds = 2;
export const kNewEventViewSeconds = 360;
export const kViewAnimationMs = 600;
export const kNewEventWindowSeconds = 90;
export const kMinEventWindowSeconds = 0.5;

export function defaultTimelineContent(): TimelineContentModelType {
  return TimelineContentModel.create();
}

interface IPendingEvent {
  startMs: number;
  endMs: number;
  eventType?: string;
}

interface IPanOrigin {
  viewStartMs?: number;
  pending?: IPendingEvent;
}

function readEvents(ds: IDataSet | undefined): TimelineEvent[] {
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
    if (isEventDeleted(ds, c.__id__)) continue;
    const windowStart = DateTime.fromISO(ds.getStrValue(c.__id__, windowStartAttr.id));
    const windowEnd = DateTime.fromISO(ds.getStrValue(c.__id__, windowEndAttr.id));
    const eventType = ds.getStrValue(c.__id__, eventTypeAttr.id);
    if (windowStart.isValid && windowEnd.isValid && eventType) {
      const caseId = c.__id__;
      events.push({ caseId, index: 0, windowStart, windowEnd, eventType, source: getEventSource(ds, caseId) });
    }
  }
  return events;
}

function typesInCaseOrder(ds: IDataSet | undefined): string[] {
  const attr = ds?.attrFromName("eventType");
  if (!ds || !attr) return [];
  return ds.cases.filter(c => !isEventDeleted(ds, c.__id__)).map(c => ds.getStrValue(c.__id__, attr.id));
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
    // `selectedEventIndex` is where the view was focused last; an event is selected only once the
    // student picks one, and until they zoom out or delete it, or the view is fit to the data. Held
    // by case id, so a row added or removed elsewhere can't move the selection onto another event,
    // and saved so that Undo brings it back with the view.
    selectedCaseId: types.maybe(types.string),
  })
  .volatile(self => ({
    hoverTime: undefined as DateTime | undefined,
    isPlacingMarker: false,
    isCreatingEvent: false,
    // The event being created, before Save Event; and the view to go back to if it is cancelled.
    pendingEvent: undefined as IPendingEvent | undefined,
    viewBeforePending: undefined as { startISO?: string, endISO?: string } | undefined,
    // The view shown while a preview is active, and the saved view it started from; see
    // `beginViewPreview`.
    viewPreview: undefined as {
      startISO?: string, endISO?: string, savedStartISO?: string, savedEndISO?: string
    } | undefined,
    viewPreviewDepth: 0,
    // A deleted event, for Prev and Next to go on from until the view moves. The view left around it
    // overlaps its neighbors, so starting from the view could step backward. Not its number, which
    // a row removed in a linked Table would shift: its row stays, flagged, so its place can be found.
    // Read through `stepFromEvent`, which drops it once that row is gone or no longer deleted.
    stepFrom: undefined as { caseId: string, startMs: number } | undefined,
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
    /** The events: the model's, from the Wave Runner, and the students' own. */
    get sharedDataSet(): SharedDataSetType | undefined {
      return self.sharedDataSets[0];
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
    /** The model's name, from its first event: a student's events are labeled "student". */
    get modelLabel(): string {
      const ds = self.sharedDataSet?.dataSet;
      const attr = ds?.attrFromName("modelLabel");
      const modelCase = ds?.cases.find(c => getEventSource(ds, c.__id__) === "model");
      return (attr && modelCase && ds?.getStrValue(modelCase.__id__, attr.id)) || "";
    },
    // A student event never hides a model event, even where they overlap: both are shown.
    get events(): TimelineEvent[] {
      const events = readEvents(self.sharedDataSet?.dataSet);
      events.sort((a, b) => a.windowStart.toMillis() - b.windowStart.toMillis());
      events.forEach((e, i) => e.index = i);
      return events;
    },
    get presentEventTypes(): string[] {
      return typesInCaseOrder(self.sharedDataSet?.dataSet);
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
    },
    get pickedEvent(): TimelineEvent | undefined {
      const caseId = self.selectedCaseId;
      return caseId ? self.events.find(e => e.caseId === caseId) : undefined;
    },
    // Undoing the delete, or removing its row in a linked Table, leaves `stepFrom` set with the view unmoved.
    get stepFromEvent() {
      const dataSet = self.sharedDataSet?.dataSet;
      const from = self.stepFrom;
      return from && dataSet && isEventDeleted(dataSet, from.caseId) ? from : undefined;
    }
  }))
  .views(self => ({
    /** Whether `event` comes after `stepFromEvent` in event order: by start, then by row, as `events` sorts. */
    isAfterStepFrom(event: TimelineEvent) {
      const from = self.stepFromEvent;
      if (!from) return false;
      const startMs = event.windowStart.toMillis();
      if (startMs !== from.startMs) return startMs > from.startMs;
      const rows = self.sharedDataSet?.dataSet.caseIDMap ?? {};
      return rows[event.caseId] > rows[from.caseId];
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
    // its index in the full list however many types are off. With nothing selected they start from
    // what is on screen: the first or last event in view, else the next one in event order beyond it.
    nextEventToSelect(hiddenEventTypes: string[]): TimelineEvent | undefined {
      const shown = self.shownEvents(hiddenEventTypes);
      const picked = self.pickedEvent;
      if (picked) return shown.find(e => e.index > picked.index);
      if (self.stepFromEvent) return shown.find(e => self.isAfterStepFrom(e));
      const { viewStartTime: start, viewEndTime: end } = self;
      if (!start || !end) return shown[0];
      return shown.find(e => e.windowStart < end && e.windowEnd > start) ?? shown.find(e => e.windowStart >= end);
    },
    prevEventToSelect(hiddenEventTypes: string[]): TimelineEvent | undefined {
      const shown = self.shownEvents(hiddenEventTypes);
      const picked = self.pickedEvent;
      if (picked) return shown.filter(e => e.index < picked.index).pop();
      if (self.stepFromEvent) return shown.filter(e => !self.isAfterStepFrom(e)).pop();
      const { viewStartTime: start, viewEndTime: end } = self;
      if (!start || !end) return shown[shown.length - 1];
      return shown.filter(e => e.windowStart < end && e.windowEnd > start).pop() ??
        shown.filter(e => e.windowEnd <= start).pop();
    },
    // The label keeps the selected event's number even when its type is switched off and nothing
    // is drawn for it. Clearing the selection instead would move the view out from under a reader
    // who only meant to filter the key.
    get selectedEventLabel() {
      if (self.events.length === 0) return "Event";
      return `Event ${(self.pickedEvent?.index ?? self.selectedEventIndex) + 1}`;
    },
    // Between Prev and Next. The total counts every event, shown or not, as the numbers do.
    get eventPositionLabel() {
      const count = self.events.length;
      const picked = self.pickedEvent;
      if (!picked) return count === 1 ? "1 event" : `${count} events`;
      return `Event ${picked.index + 1} of ${count}`;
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
    canSelectPrev(hiddenEventTypes: string[]) {
      return !!self.prevEventToSelect(hiddenEventTypes);
    },
    canSelectNext(hiddenEventTypes: string[]) {
      return !!self.nextEventToSelect(hiddenEventTypes);
    },
    // Only an event the student can see: a pan can take the selected event out of view.
    canDeleteSelectedEvent(hiddenEventTypes: string[]) {
      const event = self.pickedEvent;
      return !self.isCreatingEvent && !!event && !hiddenEventTypes.includes(event.eventType) &&
        self.visibleEvents.some(e => e.index === event.index);
    },
    /**
     * The drawn event whose window holds `time`, or ends less than `slopMs` before it; where windows
     * overlap, the last drawn, which is on top.
     */
    eventAt(time: DateTime, hiddenEventTypes: string[], slopMs = 0): TimelineEvent | undefined {
      const ms = time.toMillis();
      const hits = self.visibleEvents.filter(e => !hiddenEventTypes.includes(e.eventType) &&
        e.windowStart.toMillis() <= ms && ms <= e.windowEnd.toMillis() + slopMs);
      return hits[hits.length - 1];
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
      self.stepFrom = undefined;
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
       * Move the view to [start, end] over kViewAnimationMs. The range changes geometrically, eased,
       * about the one time that holds its place in the view, so a jump from days to minutes reads as
       * one zoom rather than a snap at the end. It runs as a view preview,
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
      /** Jump a running animation to its end, so that manual navigation starts from there. */
      settleViewAnimation() {
        if (frame === undefined || !target) return;
        cancelAnimationFrame(frame);
        const { start, end } = target;
        frame = undefined;
        target = undefined;
        self.setViewRange(start, end);
        self.endViewPreview();
      },
      /** Where the view is headed: the end of a running animation, or the saved view. */
      settledViewRange(): { startISO?: string, endISO?: string } {
        if (target) return { startISO: target.start.toISO() ?? undefined, endISO: target.end.toISO() ?? undefined };
        return { startISO: self.viewStartTimeISO, endISO: self.viewEndTimeISO };
      }
    };
  })
  .actions(self => ({
    zoomToSeconds(seconds: number, center: DateTime) {
      self.settleViewAnimation();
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
    /** `restoreView` is false when the caller is about to move the view itself. */
    cancelEventCreation(restoreView = true) {
      const saved = self.viewBeforePending;
      if (restoreView && saved?.startISO && saved.endISO) {
        const start = DateTime.fromISO(saved.startISO);
        const end = DateTime.fromISO(saved.endISO);
        const settled = self.settledViewRange();
        const moved = !settled.startISO || !settled.endISO ||
          +DateTime.fromISO(settled.startISO) !== +start || +DateTime.fromISO(settled.endISO) !== +end;
        // A kept view that was never moved has nowhere to go back to.
        if (moved) self.animateViewRange(start, end);
      }
      self.pendingEvent = undefined;
      self.viewBeforePending = undefined;
      self.isCreatingEvent = false;
    },
    /**
     * A pan takes a pending event's window along at the same place in the view, so a student can
     * slide it over the data to find where the event begins and ends. A scrub passes the view and
     * window as it began, so that scrubbing back to where it started restores a window that an edge
     * of the data had stopped.
     */
    panView(start: DateTime, end: DateTime, from?: IPanOrigin) {
      self.settleViewAnimation();
      const fromViewStartMs = from?.viewStartMs ?? self.viewStartMs;
      const pending = from?.pending ?? self.pendingEvent;
      const shiftMs = fromViewStartMs === undefined ? 0 : start.toMillis() - fromViewStartMs;
      self.setViewRange(start, end);
      if (!self.pendingEvent || !pending || !self.dataStartTime || !self.dataEndTime) return;
      const widthMs = pending.endMs - pending.startMs;
      const startMs = Math.max(self.dataStartTime.toMillis(),
        Math.min(pending.startMs + shiftMs, self.dataEndTime.toMillis() - widthMs));
      if (startMs === self.pendingEvent.startMs) return;
      self.pendingEvent = { ...self.pendingEvent, startMs, endMs: startMs + widthMs };
    },
    /** The view and pending window to measure a scrub's pan from. */
    panOrigin(): IPanOrigin {
      self.settleViewAnimation();
      return { viewStartMs: self.viewStartMs, pending: self.pendingEvent && { ...self.pendingEvent } };
    },
    focusEvent() {
      self.settleViewAnimation();
      const event = self.selectedEvent;
      if (!event) return;
      const durationSeconds = event.windowEnd.diff(event.windowStart, "seconds").seconds;
      // A very short event gets the closest view there is, not a closer one.
      if (durationSeconds * 1.5 < kMinViewRangeSeconds) {
        const middle = event.windowStart.plus({ seconds: durationSeconds / 2 });
        const range = self.zoomedRange(kMinViewRangeSeconds, middle);
        if (range) self.setViewRange(range.start, range.end);
        return;
      }
      // Adjust view to show the event with 25% padding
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
      self.settleViewAnimation();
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
      self.settleViewAnimation();
      if (!self.viewStartTime || self.viewRangeSeconds == null) return;
      // Zooming out lets go of the selected event, as View All does: deleting is for an event in close-up.
      if (factor > 1) self.selectedCaseId = undefined;
      center ??= self.viewStartTime.plus({ seconds: self.viewRangeSeconds / 2 });
      self.zoomToSeconds(self.viewRangeSeconds * factor, center);
    },
    // A view of 6 minutes or less keeps its detail: the window takes the share of it that 90 seconds
    // takes of 6 minutes, instead of the view zooming out to 6 minutes.
    beginPendingEvent(center: DateTime) {
      const { dataStartTime, dataEndTime } = self;
      if (!dataStartTime || !dataEndTime) return;
      const settled = self.settledViewRange();
      self.viewBeforePending = settled;
      const settledSeconds = settled.startISO && settled.endISO
        ? DateTime.fromISO(settled.endISO).diff(DateTime.fromISO(settled.startISO), "seconds").seconds
        : undefined;
      let windowSeconds = kNewEventWindowSeconds;
      let centerMs = center.toMillis();
      if (settledSeconds !== undefined && settledSeconds <= kNewEventViewSeconds) {
        windowSeconds = Math.max(settledSeconds * kNewEventWindowSeconds / kNewEventViewSeconds,
          kMinEventWindowSeconds);
        // The view stays put, so a click near its side moves the window in until it is all on screen.
        const halfWindowMs = windowSeconds * 500;
        const viewStartMs = DateTime.fromISO(settled.startISO!).toMillis();
        const viewEndMs = DateTime.fromISO(settled.endISO!).toMillis();
        centerMs = Math.min(Math.max(centerMs, viewStartMs + halfWindowMs), viewEndMs - halfWindowMs);
      } else {
        const range = self.zoomedRange(kNewEventViewSeconds, center);
        if (range) self.animateViewRange(range.start, range.end);
      }
      const dataStartMs = dataStartTime.toMillis();
      const dataEndMs = dataEndTime.toMillis();
      const halfMs = windowSeconds * 500;
      let startMs = Math.max(centerMs - halfMs, dataStartMs);
      let endMs = Math.min(centerMs + halfMs, dataEndMs);
      // Cut short by an edge of the data, it grows on the other side to the minimum.
      const minMs = kMinEventWindowSeconds * 1000;
      if (endMs - startMs < minMs) {
        if (startMs === dataStartMs) endMs = Math.min(startMs + minMs, dataEndMs);
        else startMs = Math.max(endMs - minMs, dataStartMs);
      }
      self.pendingEvent = { startMs, endMs };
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
    // Leaving an unsaved event behind, as Prev, Next and the event labels do.
    fitToData() {
      if (self.isCreatingEvent) self.cancelEventCreation(false);
      self.selectedCaseId = undefined;
      self.settleViewAnimation();
      if (self.dataStartTime && self.dataEndTime) {
        self.setViewRange(self.dataStartTime, self.dataEndTime);
      }
    },
    selectEvent(index: number) {
      const events = self.events;
      if (events.length === 0) return;
      if (self.isCreatingEvent) self.cancelEventCreation(false);
      self.selectedEventIndex = Math.max(0, Math.min(index, events.length - 1));
      self.selectedCaseId = events[self.selectedEventIndex].caseId;
      self.focusEvent();
    }
  }))
  .actions(self => ({
    panLeft() {
      self.settleViewAnimation();
      if (self.viewRangeSeconds != null) self.panBy(-self.viewRangeSeconds / 4);
    },
    panRight() {
      self.settleViewAnimation();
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
    // The target is found before an unsaved event is cancelled, from the view as drawn, as whether
    // the button is enabled is. Moving on cancels an unsaved event even if no target is left.
    selectNextEvent(hiddenEventTypes: string[]) {
      const next = self.nextEventToSelect(hiddenEventTypes);
      if (self.isCreatingEvent) self.cancelEventCreation(false);
      if (next) self.selectEvent(next.index);
    },
    selectPrevEvent(hiddenEventTypes: string[]) {
      const prev = self.prevEventToSelect(hiddenEventTypes);
      if (self.isCreatingEvent) self.cancelEventCreation(false);
      if (prev) self.selectEvent(prev.index);
    },
    /** A Timeline made before the Wave Runner has run has no table until a student saves an event. */
    getOrCreateEventsDataSet(): SharedDataSetType | undefined {
      if (self.sharedDataSet) return self.sharedDataSet;
      const smm = getSharedModelManager(self);
      if (!smm?.isReady) return undefined;
      const sharedDataSet = SharedDataSet.create({
        providerId: getTileIdFromContent(self), dataSet: createEventsDataSet()
      });
      smm.addTileSharedModel(self, sharedDataSet);
      return sharedDataSet as SharedDataSetType;
    }
  }))
  .actions(self => ({
    /** Whether the event was saved: it needs a type, and a table with the columns the Timeline reads. */
    saveStudentEvent(): boolean {
      const pending = self.pendingEvent;
      if (!pending?.eventType) return false;
      const dataSet = self.getOrCreateEventsDataSet()?.dataSet;
      if (!dataSet) return false;
      const caseId = addStudentEvent(dataSet, {
        windowStartMs: pending.startMs, windowEndMs: pending.endMs, eventType: pending.eventType,
        createdAtMs: Date.now()
      });
      if (!caseId) return false;
      const saved = self.events.find(e => e.caseId === caseId);
      if (saved) {
        self.selectedEventIndex = saved.index;
        self.selectedCaseId = saved.caseId;
      }
      self.pendingEvent = undefined;
      self.viewBeforePending = undefined;
      self.isCreatingEvent = false;
      return true;
    },
    /**
     * The event deleted, if any. Nothing is selected after; Prev and Next go on from where it was.
     * `caseId` is the event the student confirmed, which in a group document a teammate can have
     * selected away from since.
     */
    deleteSelectedEvent(hiddenEventTypes: string[], caseId?: string): TimelineEvent | undefined {
      const dataSet = self.sharedDataSet?.dataSet;
      const event = self.pickedEvent;
      if (!dataSet || !event || !self.canDeleteSelectedEvent(hiddenEventTypes)) return undefined;
      if (caseId !== undefined && caseId !== event.caseId) return undefined;
      deleteEvent(dataSet, event.caseId, Date.now());
      // A formula a student gave the deletedAt column recomputes the flag away.
      if (!isEventDeleted(dataSet, event.caseId)) return undefined;
      self.selectedCaseId = undefined;
      self.stepFrom = { caseId: event.caseId, startMs: event.windowStart.toMillis() };
      return event;
    }
  }));

export interface TimelineContentModelType extends Instance<typeof TimelineContentModel> {}

export function isTimelineContentModel(model?: ITileContentModel): model is TimelineContentModelType {
  return model?.type === kTimelineTileType;
}
