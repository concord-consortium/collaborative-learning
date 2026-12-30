import { DateTime } from "luxon";
import { observable } from "mobx";
import { IJsonPatch, applyPatch, getSnapshot, onPatch } from "mobx-state-tree";
import {
  TimelineContentModel, kMinViewRangeSeconds, kNewEventViewSeconds, kNewEventWindowSeconds, kViewAnimationMs
} from "./timeline-content";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import { SharedDataSet } from "../../../models/shared/shared-data-set";
import { SharedSeismogram } from "../../shared-seismogram/shared-seismogram";
import { DataSet, addAttributeToDataSet, addCasesToDataSet } from "../../../models/data/data-set";
import { addStudentEvent } from "../../shared-seismogram/events-table";
import { kUnknownEventType } from "../timeline-types";

// Mock getSharedModelManager to return a fake shared model manager
jest.mock("../../../models/tiles/tile-environment", () => ({
  getSharedModelManager: jest.fn()
}));

const mockedGetSharedModelManager = getSharedModelManager as jest.MockedFunction<typeof getSharedModelManager>;

// Helper to create a SharedDataSet with events
function createEventsDataSet(events: Array<{ windowStart: string; windowEnd: string; eventType: string }>) {
  const dataSet = DataSet.create();
  addAttributeToDataSet(dataSet, { name: "windowStart" });
  addAttributeToDataSet(dataSet, { name: "windowEnd" });
  addAttributeToDataSet(dataSet, { name: "eventType" });
  addAttributeToDataSet(dataSet, { name: "confidence" });
  addCasesToDataSet(dataSet, events.map(e => ({ ...e, confidence: "0.9" })));
  return SharedDataSet.create({ dataSet });
}

describe("TimelineContent", () => {
  it("is always user resizable", () => {
    const content = TimelineContentModel.create();
    expect(content.isUserResizable).toBe(true);
  });

  it("exports a JSON string including persisted fields", () => {
    const content = TimelineContentModel.create({
      viewStartTimeISO: "2026-02-01T00:00:00.000Z",
      viewEndTimeISO: "2026-02-02T00:00:00.000Z",
      hiddenEventTypes: ["Noise"],
      selectedEventIndex: 3
    });
    const json = content.exportJson();
    expect(typeof json).toBe("string");
    expect(json.length).toBeGreaterThan(0);
    // The types switched off in the Event Key travel with the document, like the view range.
    expect(JSON.parse(json)).toEqual({
      type: "Timeline",
      viewStartTimeISO: "2026-02-01T00:00:00.000Z",
      viewEndTimeISO: "2026-02-02T00:00:00.000Z",
      hiddenEventTypes: ["Noise"],
      selectedEventIndex: 3
    });
  });
});

describe("zoom functionality", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-06T00:00:00.000Z");
  // 7 days = 604800 seconds
  const dataRangeSeconds = 604800;

  let content: ReturnType<typeof TimelineContentModel.create>;

  beforeEach(() => {
    const mockSharedSeismogram = {
      station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
      startTime: dataStart,
      endTime: dataEnd,
    };

    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => {
        if (type === SharedSeismogram) return [mockSharedSeismogram];
        return [];
      },
    } as any);

    content = TimelineContentModel.create();
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  it("fitToData sets view range to shared seismogram range", () => {
    content.fitToData();
    expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataEnd.toISO());
  });

  it("zoom(0.5) halves the time range around center", () => {
    content.fitToData();
    content.zoom(0.5);
    const range = content.viewRangeSeconds!;
    expect(range).toBeCloseTo(dataRangeSeconds * 0.5, 0);
    // Should be centered
    const center = content.viewStartTime!.plus({ seconds: range / 2 });
    const expectedCenter = dataStart.plus({ seconds: dataRangeSeconds / 2 });
    expect(Math.abs(center.diff(expectedCenter, "seconds").seconds)).toBeLessThan(1);
  });

  it("zoom(2) doubles the time range around center", () => {
    content.fitToData();
    content.zoom(0.5); // zoom in first
    const rangeAfterZoomIn = content.viewRangeSeconds!;
    content.zoom(2); // zoom back out
    const rangeAfterZoomOut = content.viewRangeSeconds!;
    expect(rangeAfterZoomOut).toBeCloseTo(rangeAfterZoomIn * 2, 0);
  });

  it("zoom(2) clamps to shared model range", () => {
    content.fitToData();
    content.zoom(2); // already at full range, should clamp
    expect(content.viewRangeSeconds).toBeCloseTo(dataRangeSeconds, 0);
    expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataEnd.toISO());
  });

  it("zoom(2) shifts from edge when clamped", () => {
    // Set view near the start edge
    const nearStart = dataStart;
    const nearStartEnd = dataStart.plus({ seconds: 1000 });
    content.setViewRange(nearStart, nearStartEnd);
    // Zoom out by 2x: target range = 2000s, centered at 500s from start
    // But center - 1000 = -500 which is before dataStart, so should shift right
    content.zoom(2);
    const range = content.viewRangeSeconds!;
    expect(range).toBeCloseTo(2000, 0);
    // Should be shifted so start is at dataStart
    expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataStart.plus({ seconds: 2000 }).toISO());
  });

  it("zoom(2) shifts from end edge when clamped", () => {
    const nearEnd = dataEnd.minus({ seconds: 1000 });
    content.setViewRange(nearEnd, dataEnd);
    content.zoom(2);
    expect(content.viewRangeSeconds!).toBeCloseTo(2000, 0);
    expect(content.viewEndTime?.toISO()).toBe(dataEnd.toISO());
    expect(content.viewStartTime?.toISO()).toBe(dataEnd.minus({ seconds: 2000 }).toISO());
  });

  it("zoom(0.5) respects minimum view range", () => {
    // Set a very small range, just above minimum
    content.setViewRange(dataStart, dataStart.plus({ seconds: kMinViewRangeSeconds + 1 }));
    // Zoom in repeatedly
    for (let i = 0; i < 20; i++) {
      content.zoom(0.5);
    }
    expect(content.viewRangeSeconds!).toBeCloseTo(kMinViewRangeSeconds, 0);
  });

  it("canZoomIn is false at minimum range", () => {
    content.setViewRange(dataStart, dataStart.plus({ seconds: kMinViewRangeSeconds }));
    expect(content.canZoomIn).toBe(false);
  });

  it("canZoomOut is false at full range", () => {
    content.fitToData();
    expect(content.canZoomOut).toBe(false);
  });

  it("fitToData resets to full range", () => {
    content.fitToData();
    content.zoom(0.5);
    expect(content.viewRangeSeconds).not.toBeCloseTo(dataRangeSeconds, 0);
    content.fitToData();
    expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataEnd.toISO());
  });

  it("canFitToData is false when already at full range", () => {
    content.fitToData();
    expect(content.canFitToData).toBe(false);
  });

  it("canFitToData is true when zoomed in", () => {
    content.fitToData();
    content.zoom(0.5);
    expect(content.canFitToData).toBe(true);
  });

  it("viewStartTime and viewEndTime are undefined when not set", () => {
    expect(content.viewStartTime).toBeUndefined();
    expect(content.viewEndTime).toBeUndefined();
  });

  it("persists view range as ISO strings", () => {
    content.setViewRange(dataStart, dataEnd);
    expect(content.viewStartTimeISO).toBe(dataStart.toISO());
    expect(content.viewEndTimeISO).toBe(dataEnd.toISO());
  });

  it("setViewRange ignores call when start is later than end", () => {
    content.setViewRange(dataStart, dataEnd);
    content.setViewRange(dataEnd, dataStart);
    // View range should remain unchanged
    expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataEnd.toISO());
  });

  it("zoom(0.5, time) centers the halved range on the given time", () => {
    content.fitToData();
    content.zoom(0.5, dataStart.plus({ days: 2 }));
    // 3.5 days centered on day 2
    expect(content.viewStartTime?.toISO()).toBe(dataStart.plus({ hours: 6 }).toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataStart.plus({ days: 3, hours: 18 }).toISO());
  });

  it("zoom(2, time) centers the doubled range on the given time", () => {
    content.setViewRange(dataStart.plus({ days: 1 }), dataStart.plus({ days: 2 }));
    content.zoom(2, dataStart.plus({ days: 4 }));
    expect(content.viewStartTime?.toISO()).toBe(dataStart.plus({ days: 3 }).toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataStart.plus({ days: 5 }).toISO());
  });

  it("zoom(0.5, time) near an edge keeps the view within the data", () => {
    content.fitToData();
    content.zoom(0.5, dataStart.plus({ hours: 12 }));
    expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataStart.plus({ days: 3, hours: 12 }).toISO());
  });

  it("zoom(0.5, time) at the minimum range re-centers on the given time", () => {
    content.setViewRange(dataStart.plus({ days: 1 }), dataStart.plus({ days: 1, seconds: kMinViewRangeSeconds }));
    content.zoom(0.5, dataStart.plus({ days: 3 }));
    expect(content.viewRangeSeconds).toBeCloseTo(kMinViewRangeSeconds, 3);
    expect(content.viewStartTime?.toISO())
      .toBe(dataStart.plus({ days: 3, seconds: -kMinViewRangeSeconds / 2 }).toISO());
  });
});

describe("zoom with data shorter than the minimum view range", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = dataStart.plus({ seconds: kMinViewRangeSeconds / 2 });

  beforeEach(() => {
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => {
        if (type === SharedSeismogram) return [{ station: {}, startTime: dataStart, endTime: dataEnd }];
        return [];
      },
    } as any);
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  it("keeps the view within the data", () => {
    const content = TimelineContentModel.create();
    content.fitToData();
    content.zoom(0.5, dataStart.plus({ milliseconds: 250 }));
    expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataEnd.toISO());
  });
});

describe("pan functionality", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-06T00:00:00.000Z");

  let content: ReturnType<typeof TimelineContentModel.create>;

  beforeEach(() => {
    const mockSharedSeismogram = {
      station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
      startTime: dataStart,
      endTime: dataEnd,
    };

    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => {
        if (type === SharedSeismogram) return [mockSharedSeismogram];
        return [];
      },
    } as any);

    content = TimelineContentModel.create();
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  it("panBy shifts the view by the given number of seconds", () => {
    content.setViewRange(dataStart.plus({ days: 2 }), dataStart.plus({ days: 3 }));
    content.panBy(-3600);
    expect(content.viewStartTime?.toISO()).toBe(dataStart.plus({ days: 2, hours: -1 }).toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataStart.plus({ days: 3, hours: -1 }).toISO());
  });

  it("panBy stops at the start of the data without shrinking the view", () => {
    content.setViewRange(dataStart.plus({ hours: 1 }), dataStart.plus({ days: 1, hours: 1 }));
    content.panBy(-5 * 3600);
    expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataStart.plus({ days: 1 }).toISO());
  });

  it("panBy stops at the end of the data without shrinking the view", () => {
    content.setViewRange(dataEnd.minus({ days: 1, hours: 1 }), dataEnd.minus({ hours: 1 }));
    content.panBy(5 * 3600);
    expect(content.viewStartTime?.toISO()).toBe(dataEnd.minus({ days: 1 }).toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataEnd.toISO());
  });

  it("panLeft moves the view left by a quarter of its range", () => {
    content.setViewRange(dataStart.plus({ days: 2 }), dataStart.plus({ days: 3 }));
    content.panLeft();
    expect(content.viewStartTime?.toISO()).toBe(dataStart.plus({ days: 1, hours: 18 }).toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataStart.plus({ days: 2, hours: 18 }).toISO());
  });

  it("panRight moves the view right by a quarter of its range", () => {
    content.setViewRange(dataStart.plus({ days: 2 }), dataStart.plus({ days: 3 }));
    content.panRight();
    expect(content.viewStartTime?.toISO()).toBe(dataStart.plus({ days: 2, hours: 6 }).toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataStart.plus({ days: 3, hours: 6 }).toISO());
  });

  it("canPanLeft and canPanRight are false when there is no view", () => {
    expect(content.canPanLeft).toBe(false);
    expect(content.canPanRight).toBe(false);
  });

  it("canPanLeft and canPanRight are false at full range", () => {
    content.fitToData();
    expect(content.canPanLeft).toBe(false);
    expect(content.canPanRight).toBe(false);
  });

  it("canPanLeft is false at the start of the data and canPanRight is true", () => {
    content.setViewRange(dataStart, dataStart.plus({ days: 1 }));
    expect(content.canPanLeft).toBe(false);
    expect(content.canPanRight).toBe(true);
  });

  it("canPanRight is false at the end of the data and canPanLeft is true", () => {
    content.setViewRange(dataEnd.minus({ days: 1 }), dataEnd);
    expect(content.canPanLeft).toBe(true);
    expect(content.canPanRight).toBe(false);
  });

  it("canPanLeft and canPanRight are false once panning reaches each edge", () => {
    content.setViewRange(dataStart.plus({ days: 2 }), dataStart.plus({ days: 3 }));
    content.panBy(-10 * 24 * 3600);
    expect(content.canPanLeft).toBe(false);
    content.panBy(10 * 24 * 3600);
    expect(content.canPanRight).toBe(false);
  });
});

describe("view preview", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-06T00:00:00.000Z");
  const day = (n: number) => dataStart.plus({ days: n });

  let content: ReturnType<typeof TimelineContentModel.create>;
  let patches: IJsonPatch[];

  beforeEach(() => {
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) =>
        type === SharedSeismogram ? [{ startTime: dataStart, endTime: dataEnd }] : [],
    } as any);
    content = TimelineContentModel.create();
    content.setViewRange(day(2), day(3));
    patches = [];
    onPatch(content, patch => patches.push(patch));
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  it("shows view changes without saving them until the preview ends", () => {
    content.beginViewPreview();
    content.panBy(3600);
    content.panBy(3600);
    expect(content.viewStartTime?.toISO()).toBe(day(2).plus({ hours: 2 }).toISO());
    expect(content.viewStartTimeISO).toBe(day(2).toISO());
    expect(patches).toEqual([]);

    content.endViewPreview();
    expect(content.viewStartTimeISO).toBe(day(2).plus({ hours: 2 }).toISO());
    expect(content.viewEndTimeISO).toBe(day(3).plus({ hours: 2 }).toISO());
    expect(content.viewStartTime?.toISO()).toBe(day(2).plus({ hours: 2 }).toISO());
    expect(patches).toHaveLength(2);
  });

  it("saves nothing when a preview ends without a change", () => {
    content.beginViewPreview();
    content.panBy(3600);
    content.panBy(-3600);
    content.endViewPreview();
    expect(patches).toEqual([]);
  });

  it("saves overlapping previews together when the last one ends", () => {
    content.beginViewPreview();
    content.panBy(3600);
    content.beginViewPreview();
    expect(content.viewStartTime?.toISO()).toBe(day(2).plus({ hours: 1 }).toISO());
    content.panBy(3600);
    content.endViewPreview();
    content.panBy(3600);
    expect(patches).toEqual([]);

    content.endViewPreview();
    expect(content.viewStartTimeISO).toBe(day(2).plus({ hours: 3 }).toISO());
    expect(patches).toHaveLength(2);
  });

  it("ignores an end without a matching begin, and warns about it outside production", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => null);
    content.endViewPreview();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("endViewPreview"));
    warn.mockRestore();
    content.beginViewPreview();
    content.panBy(3600);
    expect(patches).toEqual([]);
    content.endViewPreview();
    expect(patches).toHaveLength(2);
  });

  it("discards the preview when the saved view changes before it ends", () => {
    content.beginViewPreview();
    content.panBy(3600);
    // e.g. an undo while dragging
    applyPatch(content, { op: "replace", path: "/viewStartTimeISO", value: day(1).toISO() });
    applyPatch(content, { op: "replace", path: "/viewEndTimeISO", value: day(2).toISO() });
    patches = [];

    content.endViewPreview();
    expect(patches).toEqual([]);
    expect(content.viewStartTime?.toISO()).toBe(day(1).toISO());
    expect(content.viewEndTime?.toISO()).toBe(day(2).toISO());
  });

  it("discards overlapping previews when the saved view changes before the last one ends", () => {
    content.beginViewPreview();
    content.panBy(3600);
    content.beginViewPreview();
    applyPatch(content, { op: "replace", path: "/viewStartTimeISO", value: day(1).toISO() });
    applyPatch(content, { op: "replace", path: "/viewEndTimeISO", value: day(2).toISO() });
    patches = [];
    content.endViewPreview();
    content.panBy(3600);

    content.endViewPreview();
    expect(patches).toEqual([]);
    expect(content.viewStartTime?.toISO()).toBe(day(1).toISO());
    expect(content.viewEndTime?.toISO()).toBe(day(2).toISO());
  });
});

describe("event views", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-06T00:00:00.000Z");

  let content: ReturnType<typeof TimelineContentModel.create>;
  let mockSharedDataSet: any;

  beforeEach(() => {
    const mockSharedSeismogram = {
      station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
      startTime: dataStart,
      endTime: dataEnd,
    };
    mockSharedDataSet = undefined;

    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => {
        if (type === SharedSeismogram) return [mockSharedSeismogram];
        if (type === SharedDataSet) return mockSharedDataSet ? [mockSharedDataSet] : [];
        return [];
      },
    } as any);

    content = TimelineContentModel.create();
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  describe("deleting events", () => {
    const minuteAt = (hour: number) => ({
      windowStart: `2026-02-01T0${hour}:00:00.000Z`, windowEnd: `2026-02-01T0${hour}:01:00.000Z`
    });
    beforeEach(() => {
      mockSharedDataSet = createEventsDataSet([
        { ...minuteAt(1), eventType: "Earthquake" },
        { ...minuteAt(2), eventType: "Noise" },
        { ...minuteAt(3), eventType: "Earthquake" }
      ]);
    });

    it("leaves nothing selected after a delete, with Prev and Next going on from where it was", () => {
      content.selectEvent(1);
      const deleted = content.deleteSelectedEvent([]);
      expect(deleted?.eventType).toBe("Noise");
      expect(content.events.map(e => e.eventType)).toEqual(["Earthquake", "Earthquake"]);
      expect(content.selectedCaseId).toBeUndefined();
      expect(content.nextEventToSelect([])?.windowStart.toMillis()).toBe(Date.parse(minuteAt(3).windowStart));
      expect(content.prevEventToSelect([])?.windowStart.toMillis()).toBe(Date.parse(minuteAt(1).windowStart));
    });

    // The model lays its windows end to end, so the view around a deleted one overlaps its neighbors.
    it("goes on from a deleted event between adjacent ones, not back to the one before", () => {
      mockSharedDataSet = createEventsDataSet([
        { windowStart: "2026-02-01T01:00:00.000Z", windowEnd: "2026-02-01T01:01:00.000Z", eventType: "Earthquake" },
        { windowStart: "2026-02-01T01:01:00.000Z", windowEnd: "2026-02-01T01:02:00.000Z", eventType: "Noise" },
        { windowStart: "2026-02-01T01:02:00.000Z", windowEnd: "2026-02-01T01:03:00.000Z", eventType: "Traffic" }
      ]);
      content.selectEvent(1);
      content.deleteSelectedEvent([]);
      expect(content.nextEventToSelect([])?.eventType).toBe("Traffic");
      expect(content.prevEventToSelect([])?.eventType).toBe("Earthquake");
      content.selectNextEvent([]);
      expect(content.pickedEvent?.eventType).toBe("Traffic");
    });

    it("goes on from a deleted event's place even when a linked table then removes an earlier row", () => {
      content.selectEvent(1);
      content.deleteSelectedEvent([]);
      mockSharedDataSet!.dataSet.removeCases([content.events[0].caseId]);
      expect(content.nextEventToSelect([])?.windowStart.toMillis()).toBe(Date.parse(minuteAt(3).windowStart));
      expect(content.prevEventToSelect([])).toBeUndefined();
    });

    it("starts Prev and Next from the view once it moves after a delete", () => {
      content.selectEvent(0);
      content.deleteSelectedEvent([]);
      content.setViewRange(DateTime.fromISO("2026-02-01T02:30:00.000Z"), DateTime.fromISO("2026-02-01T03:30:00.000Z"));
      expect(content.prevEventToSelect([])?.windowStart.toMillis()).toBe(Date.parse(minuteAt(3).windowStart));
    });

    describe("when the deleted event Prev and Next go on from doesn't stay deleted", () => {
      const sameStart = { windowStart: "2026-02-01T01:00:00.000Z", windowEnd: "2026-02-01T01:01:00.000Z" };
      let deletedId: string;
      beforeEach(() => {
        mockSharedDataSet = createEventsDataSet([
          { ...sameStart, eventType: "Earthquake" },
          { ...sameStart, eventType: "Noise" },
          { ...sameStart, eventType: "Traffic" }
        ]);
        content.selectEvent(1);
        deletedId = content.deleteSelectedEvent([])!.caseId;
        expect(content.nextEventToSelect([])?.eventType).toBe("Traffic");
        expect(content.prevEventToSelect([])?.eventType).toBe("Earthquake");
      });

      it("starts from the view once a linked table removes its row", () => {
        mockSharedDataSet!.dataSet.removeCases([deletedId]);
        expect(content.nextEventToSelect([])?.eventType).toBe("Earthquake");
        expect(content.prevEventToSelect([])?.eventType).toBe("Traffic");
      });

      // Undo restores the view by patches, not through setViewRange.
      it("starts from the view once the delete is undone", () => {
        mockSharedDataSet!.dataSet.setCaseValues([{ __id__: deletedId, deletedAt: "" }]);
        expect(content.events).toHaveLength(3);
        expect(content.nextEventToSelect([])?.eventType).toBe("Earthquake");
        expect(content.prevEventToSelect([])?.eventType).toBe("Traffic");
      });
    });

    it("deletes nothing if the selection moves to another event before the student confirms", () => {
      content.selectEvent(0);
      const confirmed = content.pickedEvent!.caseId;
      content.selectEvent(1);
      expect(content.deleteSelectedEvent([], confirmed)).toBeUndefined();
      expect(content.events).toHaveLength(3);
      expect(content.pickedEvent?.eventType).toBe("Noise");
    });

    // As when a student has given the deletedAt column a formula, which recomputes the flag away.
    it("keeps the selection and reports no delete when the flag doesn't hold", () => {
      jest.spyOn(mockSharedDataSet!.dataSet, "setCaseValues").mockImplementation(() => undefined);
      content.selectEvent(1);
      expect(content.deleteSelectedEvent([])).toBeUndefined();
      expect(content.selectedCaseId).toBe(content.events[1].caseId);
    });

    it("deletes nothing while the selected event is out of view", () => {
      content.selectEvent(1);
      content.setViewRange(DateTime.fromISO("2026-02-01T02:30:00.000Z"), DateTime.fromISO("2026-02-01T03:30:00.000Z"));
      expect(content.canDeleteSelectedEvent([])).toBe(false);
      expect(content.deleteSelectedEvent([])).toBeUndefined();
      expect(content.events).toHaveLength(3);
    });

    it("skips a type switched off in the pane when Next goes on after a delete", () => {
      content.selectEvent(0);
      content.deleteSelectedEvent(["Noise"]);
      content.selectNextEvent(["Noise"]);
      expect(content.selectedEvent?.windowStart.toMillis()).toBe(Date.parse(minuteAt(3).windowStart));
    });

    it("leaves deleted events out of the Event Key's types", () => {
      content.selectEvent(1);
      content.deleteSelectedEvent([]);
      expect(content.presentEventTypes).toEqual(["Earthquake", "Earthquake"]);
    });

    it("deletes nothing while an event is being created, or when the selected type is switched off", () => {
      content.selectEvent(1);
      expect(content.canDeleteSelectedEvent(["Noise"])).toBe(false);
      expect(content.deleteSelectedEvent(["Noise"])).toBeUndefined();
      content.startCreatingEvent();
      expect(content.canDeleteSelectedEvent([])).toBe(false);
      expect(content.events).toHaveLength(3);
    });

    it("finds the shown event under a time, the last drawn where windows overlap", () => {
      content.setViewRange(dataStart, dataEnd);
      const inNoise = DateTime.fromISO("2026-02-01T02:00:30.000Z");
      expect(content.eventAt(inNoise, [])?.eventType).toBe("Noise");
      expect(content.eventAt(inNoise, ["Noise"])).toBeUndefined();
      expect(content.eventAt(DateTime.fromISO("2026-02-01T02:30:00.000Z"), [])).toBeUndefined();
      mockSharedDataSet = createEventsDataSet([
        { windowStart: minuteAt(2).windowStart, windowEnd: "2026-02-01T02:10:00.000Z", eventType: "Noise" },
        { ...minuteAt(2), eventType: "Earthquake" }
      ]);
      expect(content.eventAt(inNoise, [])?.eventType).toBe("Earthquake");
    });
  });

  it("returns empty events when no shared dataset", () => {
    expect(content.events).toEqual([]);
  });

  it("parses events from shared dataset sorted by windowStart", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-01-30T12:00:00.000Z", windowEnd: "2026-01-30T13:00:00.000Z", eventType: "Noise" },
    ]);
    const events = content.events;
    expect(events).toHaveLength(2);
    // Should be sorted by windowStart
    expect(events[0].eventType).toBe("Noise");
    expect(events[1].eventType).toBe("Earthquake");
  });

  it("gives each type present its label's color word, whatever order it appears in", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-30T12:00:00.000Z", windowEnd: "2026-01-30T13:00:00.000Z", eventType: "Train" },
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Avalanche" },
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Train" },
    ]);
    expect(Array.from(content.eventTypeColorWords.entries())).toEqual([["Train", "yellow"], ["Avalanche", "default"]]);
  });

  it("selectedEventIndex defaults to 0", () => {
    expect(content.selectedEventIndex).toBe(0);
  });

  it("selectedEventLabel shows 'Event' when no events", () => {
    expect(content.selectedEventLabel).toBe("Event");
  });

  it("selectedEventLabel shows 'Event 1' when events exist", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
    ]);
    expect(content.selectedEventLabel).toBe("Event 1");
  });

  it("canSelectPrev is false when at first event", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
    ]);
    content.selectEvent(0);
    expect(content.canSelectPrev([])).toBe(false);
  });

  it("canSelectNext is true when more events exist", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Noise" },
    ]);
    expect(content.canSelectNext([])).toBe(true);
  });

  it("Prev, Next and View All leave an event being created, without saving it", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Noise" },
      { windowStart: "2026-02-02T00:00:00.000Z", windowEnd: "2026-02-02T01:00:00.000Z", eventType: "Noise" },
    ]);
    content.fitToData();
    content.selectEvent(1);
    const start = () => {
      content.startCreatingEvent();
      content.beginPendingEvent(DateTime.fromISO("2026-02-01T00:30:00.000Z"));
    };
    start();
    content.selectNextEvent([]);
    expect(content.selectedEventIndex).toBe(2);
    expect(content.isCreatingEvent).toBe(false);
    expect(content.pendingEvent).toBeUndefined();

    start();
    content.selectPrevEvent([]);
    expect(content.selectedEventIndex).toBe(1);
    expect(content.isCreatingEvent).toBe(false);

    start();
    content.fitToData();
    expect(content.isCreatingEvent).toBe(false);
    expect(content.pendingEvent).toBeUndefined();
    expect(content.viewStartTime?.toMillis()).toBe(content.dataStartTime?.toMillis());
    expect(content.events).toHaveLength(3);
  });

  it("selects an event only once the student picks one, and not after a delete or View All", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-02-01T01:00:00.000Z", windowEnd: "2026-02-01T01:01:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T02:00:00.000Z", windowEnd: "2026-02-01T02:01:00.000Z", eventType: "Noise" }
    ]);
    content.fitToData();
    expect(content.canDeleteSelectedEvent([])).toBe(false);
    content.selectEvent(0);
    expect(content.canDeleteSelectedEvent([])).toBe(true);
    content.fitToData();
    expect(content.canDeleteSelectedEvent([])).toBe(false);
    content.selectNextEvent([]);
    content.deleteSelectedEvent([]);
    expect(content.canDeleteSelectedEvent([])).toBe(false);
  });

  it("selectNextEvent increments selectedEventIndex", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Noise" },
    ]);
    content.selectEvent(0);
    content.selectNextEvent([]);
    expect(content.selectedEventIndex).toBe(1);
    expect(content.selectedEventLabel).toBe("Event 2");
  });

  describe("selecting events", () => {
    beforeEach(() => {
      mockSharedDataSet = createEventsDataSet([
        { windowStart: "2026-02-01T01:00:00.000Z", windowEnd: "2026-02-01T01:01:00.000Z", eventType: "Earthquake" },
        { windowStart: "2026-02-01T02:00:00.000Z", windowEnd: "2026-02-01T02:01:00.000Z", eventType: "Noise" },
        { windowStart: "2026-02-01T03:00:00.000Z", windowEnd: "2026-02-01T03:01:00.000Z", eventType: "Earthquake" }
      ]);
      content.fitToData();
    });

    it("counts the events, and numbers the selected one among them", () => {
      expect(content.eventPositionLabel).toBe("3 events");
      content.selectEvent(1);
      expect(content.eventPositionLabel).toBe("Event 2 of 3");
    });

    it("starts Next at the first event and Prev at the last, in the full view", () => {
      content.selectNextEvent([]);
      expect(content.selectedEventIndex).toBe(0);
      content.fitToData();
      content.selectPrevEvent([]);
      expect(content.selectedEventIndex).toBe(2);
    });

    it("keeps the selection on its event when a row is added elsewhere, and drops it with its own row", () => {
      content.selectEvent(1);
      addCasesToDataSet(mockSharedDataSet.dataSet, [
        { windowStart: "2026-02-01T00:30:00.000Z", windowEnd: "2026-02-01T00:31:00.000Z", eventType: "Noise" }
      ]);
      expect(content.pickedEvent?.windowStart.toMillis()).toBe(Date.parse("2026-02-01T02:00:00.000Z"));
      expect(content.eventPositionLabel).toBe("Event 3 of 4");
      // As when Undo takes back the save that selected it.
      mockSharedDataSet.dataSet.removeCases([content.pickedEvent!.caseId]);
      expect(content.pickedEvent).toBeUndefined();
      expect(content.canDeleteSelectedEvent([])).toBe(false);
      expect(content.eventPositionLabel).toBe("3 events");
    });

    it("starts Prev at an event on screen before one that started later but ended before the view", () => {
      mockSharedDataSet = createEventsDataSet([
        { windowStart: "2026-02-01T09:00:00.000Z", windowEnd: "2026-02-01T12:00:00.000Z", eventType: "Noise" },
        { windowStart: "2026-02-01T10:00:00.000Z", windowEnd: "2026-02-01T10:05:00.000Z", eventType: "Earthquake" }
      ]);
      content.setViewRange(DateTime.fromISO("2026-02-01T11:00:00.000Z"), DateTime.fromISO("2026-02-01T11:30:00.000Z"));
      expect(content.prevEventToSelect([])?.eventType).toBe("Noise");
      content.setViewRange(DateTime.fromISO("2026-02-01T12:30:00.000Z"), DateTime.fromISO("2026-02-01T13:00:00.000Z"));
      expect(content.prevEventToSelect([])?.eventType).toBe("Earthquake");
    });

    it("cancels an event being created on Next even when no event is left to go to", () => {
      content.selectEvent(2);
      content.startCreatingEvent();
      content.beginPendingEvent(DateTime.fromISO("2026-02-01T03:00:30.000Z"));
      content.selectNextEvent([]);
      expect(content.isCreatingEvent).toBe(false);
      expect(content.pendingEvent).toBeUndefined();
    });

    it("lets go of the selection on a zoom out, but not a zoom in", () => {
      content.selectEvent(1);
      content.zoom(0.5);
      expect(content.pickedEvent).toBeDefined();
      content.zoom(2);
      expect(content.pickedEvent).toBeUndefined();
      expect(content.eventPositionLabel).toBe("3 events");
    });
  });

  it("selectPrevEvent decrements selectedEventIndex", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Noise" },
    ]);
    content.fitToData();
    content.selectNextEvent([]);
    content.selectPrevEvent([]);
    expect(content.selectedEventIndex).toBe(0);
  });

  it("selectEvent adjusts view to show event with 25% padding", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Earthquake" },
    ]);
    content.fitToData();
    content.selectEvent(0);
    // Event is 1 hour = 3600 seconds. Padding = 900 seconds on each side.
    // View should be 3600 + 900 + 900 = 5400 seconds
    expect(content.viewRangeSeconds).toBeCloseTo(5400, 0);
  });

  it("selectEvent shows a very short event in the closest view, not a closer one", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-02-01T01:00:00.000Z", windowEnd: "2026-02-01T01:00:00.100Z", eventType: "Earthquake" },
    ]);
    content.fitToData();
    content.selectEvent(0);
    expect(content.viewRangeSeconds).toBe(kMinViewRangeSeconds);
    expect(content.viewStartTime!.toUTC().toISO()).toBe("2026-02-01T00:59:59.050Z");
    // So a new event's window, started there, is all on screen.
    content.startCreatingEvent();
    content.beginPendingEvent(content.viewStartTime!);
    expect(content.pendingEvent!.startMs).toBe(content.viewStartMs);
  });

  it("selectNextEvent adjusts view to show selected event", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Noise" },
    ]);
    content.fitToData();
    content.selectNextEvent([]);
    // Should adjust view to second event with padding
    const event = content.events[1];
    const duration = event.windowEnd.diff(event.windowStart, "seconds").seconds;
    const padding = duration * 0.25;
    expect(content.viewRangeSeconds).toBeCloseTo(duration + padding * 2, 0);
  });

  it("selectEvent clamps view to data bounds", () => {
    mockSharedDataSet = createEventsDataSet([
      // Event near the very start of data
      { windowStart: "2026-01-30T00:00:00.000Z", windowEnd: "2026-01-30T00:10:00.000Z", eventType: "Earthquake" },
    ]);
    content.fitToData();
    content.selectEvent(0);
    // Padding would push viewStart before dataStart — should clamp
    expect(content.viewStartTime!.toMillis()).toBeGreaterThanOrEqual(dataStart.toMillis());
  });

  it("selectEvent clamps index to valid range", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
    ]);
    content.selectEvent(5);
    expect(content.selectedEventIndex).toBe(0);
    content.selectEvent(-1);
    expect(content.selectedEventIndex).toBe(0);
  });

  it("returns visible events that overlap the view window", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-30T06:00:00.000Z", windowEnd: "2026-01-30T07:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T23:00:00.000Z", windowEnd: "2026-02-02T01:00:00.000Z", eventType: "Noise" },
      { windowStart: "2026-02-03T00:00:00.000Z", windowEnd: "2026-02-03T01:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-03T23:00:00.000Z", windowEnd: "2026-02-04T01:00:00.000Z", eventType: "Noise" },
      { windowStart: "2026-02-05T00:00:00.000Z", windowEnd: "2026-02-05T01:00:00.000Z", eventType: "Earthquake" },
    ]);
    // Set view to middle of data range
    content.setViewRange(
      DateTime.fromISO("2026-02-02T00:00:00.000Z"),
      DateTime.fromISO("2026-02-04T00:00:00.000Z")
    );
    const visible = content.visibleEvents;
    // Should include: event overlapping start edge, fully contained event, event overlapping end edge
    expect(visible).toHaveLength(3);
    expect(visible[0].windowStart.toUTC().toISO()).toBe("2026-02-01T23:00:00.000Z");
    expect(visible[1].windowStart.toUTC().toISO()).toBe("2026-02-03T00:00:00.000Z");
    expect(visible[2].windowStart.toUTC().toISO()).toBe("2026-02-03T23:00:00.000Z");
  });
});

describe("time markers", () => {
  const viewStart = DateTime.fromISO("2026-02-01T00:00:00.000Z");
  const viewEnd = DateTime.fromISO("2026-02-02T00:00:00.000Z");

  it("hoverTime and markerTime default to undefined", () => {
    const content = TimelineContentModel.create();
    expect(content.hoverTime).toBeUndefined();
    expect(content.markerTime).toBeUndefined();
  });

  it("setHoverTime and clearHoverTime update hoverTime", () => {
    const content = TimelineContentModel.create();
    const time = DateTime.fromISO("2026-02-01T12:00:00.000Z");
    content.setHoverTime(time);
    expect(content.hoverTime?.toISO()).toBe(time.toISO());
    content.clearHoverTime();
    expect(content.hoverTime).toBeUndefined();
  });

  it("setMarkerTime and clearMarkerTime update markerTime", () => {
    const content = TimelineContentModel.create();
    const time = DateTime.fromISO("2026-02-01T12:00:00.000Z");
    content.setMarkerTime(time);
    expect(content.markerTime?.toISO()).toBe(time.toISO());
    content.clearMarkerTime();
    expect(content.markerTime).toBeUndefined();
  });

  it("timeToViewPct returns undefined when there is no view range", () => {
    const content = TimelineContentModel.create();
    expect(content.timeToViewPct(viewStart)).toBeUndefined();
  });

  it("timeToViewPct maps times within the view range to 0-100", () => {
    const content = TimelineContentModel.create();
    content.setViewRange(viewStart, viewEnd);
    expect(content.timeToViewPct(viewStart)).toBe(0);
    expect(content.timeToViewPct(viewEnd)).toBe(100);
    expect(content.timeToViewPct(viewStart.plus({ hours: 6 }))).toBe(25);
  });

  it("timeToViewPct maps times outside the view range to <0 or >100", () => {
    const content = TimelineContentModel.create();
    content.setViewRange(viewStart, viewEnd);
    expect(content.timeToViewPct(viewStart.minus({ hours: 6 }))).toBe(-25);
    expect(content.timeToViewPct(viewEnd.plus({ hours: 12 }))).toBe(150);
  });
});

describe("marker placement mode", () => {
  it("starts off and toggles on", () => {
    const content = TimelineContentModel.create({});
    expect(content.isPlacingMarker).toBe(false);

    content.startPlacingMarker();
    expect(content.isPlacingMarker).toBe(true);

    content.stopPlacingMarker();
    expect(content.isPlacingMarker).toBe(false);
  });

  // A half-finished placement is not something to reload into.
  it("is not saved in the document", () => {
    const content = TimelineContentModel.create({});
    content.startPlacingMarker();

    expect(JSON.parse(content.exportJson())).not.toHaveProperty("isPlacingMarker");
  });

  // Placing is one gesture, not a mode the student then has to turn off.
  it("stops placing once a marker is set", () => {
    const content = TimelineContentModel.create({});
    content.startPlacingMarker();
    content.setMarkerTime(DateTime.fromISO("2026-02-01T12:00:00.000Z"));

    expect(content.isPlacingMarker).toBe(false);
  });

  it("drops the hover preview when the mode ends", () => {
    const content = TimelineContentModel.create({});
    content.startPlacingMarker();
    content.setHoverTime(DateTime.fromISO("2026-02-01T12:00:00.000Z"));

    content.stopPlacingMarker();
    expect(content.hoverTime).toBeUndefined();
  });
});

describe("isMarkerInData", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-06T00:00:00.000Z");

  function contentWithData(withSeismogram = true) {
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) =>
        withSeismogram && type === SharedSeismogram
          ? [{ station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
               startTime: dataStart, endTime: dataEnd }]
          : [],
    } as any);
    return TimelineContentModel.create();
  }

  afterEach(() => mockedGetSharedModelManager.mockReset());

  it.each([
    ["inside the data", dataStart.plus({ days: 1 }), true],
    ["on the first instant of the data", dataStart, true],
    ["on the last instant of the data", dataEnd, true],
    ["before the data", dataStart.minus({ days: 1 }), false],
    ["after the data", dataEnd.plus({ days: 1 }), false]
  ])("is %s", (_label, time, expected) => {
    const content = contentWithData();
    content.setMarkerTime(time);
    expect(content.isMarkerInData).toBe(expected);
  });

  it("is false when there is no marker", () => {
    expect(contentWithData().isMarkerInData).toBe(false);
  });

  it("is false before any data has loaded", () => {
    const content = contentWithData(false);
    content.setMarkerTime(dataStart.plus({ days: 1 }));
    expect(content.isMarkerInData).toBe(false);
  });
});

describe("marker persistence", () => {
  const markerISO = "2026-02-01T12:00:00.000Z";

  it("round-trips the marker through a snapshot", () => {
    const content = TimelineContentModel.create({});
    content.setMarkerTime(DateTime.fromISO(markerISO, { zone: "utc" }));

    const reloaded = TimelineContentModel.create(getSnapshot(content));
    expect(reloaded.markerTime?.toISO()).toBe(content.markerTime?.toISO());
  });

  // The marker is the student's own work, so it travels with the document.
  it("includes the marker in the exported document", () => {
    const content = TimelineContentModel.create({});
    content.setMarkerTime(DateTime.fromISO(markerISO, { zone: "utc" }));

    expect(JSON.parse(content.exportJson())).toHaveProperty("markerTimeISO", markerISO);
  });

  it("clears the marker out of the exported document", () => {
    const content = TimelineContentModel.create({});
    content.setMarkerTime(DateTime.fromISO(markerISO, { zone: "utc" }));
    content.clearMarkerTime();

    expect(JSON.parse(content.exportJson())).not.toHaveProperty("markerTimeISO");
  });
});

describe("viewPctToTime", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-06T00:00:00.000Z");

  let content: ReturnType<typeof TimelineContentModel.create>;

  beforeEach(() => {
    const mockSharedSeismogram = {
      station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
      startTime: dataStart,
      endTime: dataEnd,
    };

    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => {
        if (type === SharedSeismogram) return [mockSharedSeismogram];
        return [];
      },
    } as any);

    content = TimelineContentModel.create();
    content.fitToData();
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  it("is the inverse of timeToViewPct", () => {
    const time = dataStart.plus({ days: 3, hours: 12 });
    const pct = content.timeToViewPct(time);

    expect(pct).toBeDefined();
    expect(content.viewPctToTime(pct!)?.toMillis()).toBe(time.toMillis());
  });

  it("clamps to the loaded data range", () => {
    expect(content.viewPctToTime(-500)?.toMillis()).toBe(content.dataStartTime?.toMillis());
    expect(content.viewPctToTime(500)?.toMillis()).toBe(content.dataEndTime?.toMillis());
  });

  it("returns undefined with no view set", () => {
    expect(TimelineContentModel.create({}).viewPctToTime(50)).toBeUndefined();
  });
});

describe("hiding event types", () => {
  it("hides no types by default", () => {
    expect(TimelineContentModel.create().hiddenEventTypes.slice()).toEqual([]);
  });

  it("toggles a type off and on again", () => {
    const content = TimelineContentModel.create();
    content.toggleEventType("Earthquake");
    expect(content.hiddenEventTypes.slice()).toEqual(["Earthquake"]);
    content.toggleEventType("Earthquake");
    expect(content.hiddenEventTypes.slice()).toEqual([]);
  });

  // A hand-edited document could hold the type twice; one click should still show it again.
  it("removes every copy of a duplicated type", () => {
    const content = TimelineContentModel.create({ hiddenEventTypes: ["Noise", "Noise"] });
    content.toggleEventType("Noise");
    expect(content.hiddenEventTypes.slice()).toEqual([]);
  });

  it("keeps a hidden type through a save and reload", () => {
    const content = TimelineContentModel.create();
    content.toggleEventType("Earthquake");
    const reloaded = TimelineContentModel.create(getSnapshot(content));
    expect(reloaded.hiddenEventTypes.slice()).toEqual(["Earthquake"]);
  });
});

describe("navigating with types hidden", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-06T00:00:00.000Z");

  let content: ReturnType<typeof TimelineContentModel.create>;

  beforeEach(() => {
    const mockSharedSeismogram = {
      station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
      startTime: dataStart,
      endTime: dataEnd,
    };
    // Six events an hour apart, types A B A C A B, so hiding B leaves indices 0, 2, 3, 4.
    const mockSharedDataSet = createEventsDataSet(
      ["A", "B", "A", "C", "A", "B"].map((eventType, i) => ({
        windowStart: dataStart.plus({ hours: i + 1 }).toISO()!,
        windowEnd: dataStart.plus({ hours: i + 1, minutes: 30 }).toISO()!,
        eventType
      }))
    );
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => {
        if (type === SharedSeismogram) return [mockSharedSeismogram];
        if (type === SharedDataSet) return [mockSharedDataSet];
        return [];
      },
    } as any);
    content = TimelineContentModel.create();
    // Wide enough to hold every event, so visibleEvents is never clipped by the view.
    content.setViewRange(dataStart, dataEnd);
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  it("skips hidden events going forward", () => {
    content.selectEvent(0);
    content.selectNextEvent(["B"]);
    expect(content.selectedEventIndex).toBe(2);
  });

  it("skips hidden events going back", () => {
    content.selectEvent(2);
    content.selectPrevEvent(["B"]);
    expect(content.selectedEventIndex).toBe(0);
  });

  it("does not renumber the events that remain", () => {
    content.selectEvent(2);
    expect(content.selectedEventLabel).toBe("Event 3");
  });

  it("leaves the selection alone when its own type is hidden", () => {
    content.selectEvent(1);
    expect(content.selectedEventIndex).toBe(1);
    expect(content.selectedEventLabel).toBe("Event 2");
  });

  it("walks on from a selection whose own type is hidden", () => {
    content.selectEvent(1);
    // Only the C at index 3 is left, so stepping by one would land on the hidden index 2.
    expect(content.canSelectNext(["A", "B"])).toBe(true);
    content.selectNextEvent(["A", "B"]);
    expect(content.selectedEventIndex).toBe(3);
  });

  it("disables both Prev and Next when every type is hidden", () => {
    expect(content.canSelectPrev(["A", "B", "C"])).toBe(false);
    expect(content.canSelectNext(["A", "B", "C"])).toBe(false);
  });

  it("leaves a hidden event out of visibleEvents", () => {
    expect(content.shownEvents(["B"]).map(e => e.index)).toEqual([0, 2, 3, 4]);
  });
});

const kStation = { network: "AK", station: "K204", location: "", channel: "HNZ" };

type StudentEventSpec = { start: string; end: string; eventType: string };

/** A model's events table to which a student has added events. */
function withStudentEvents(table: ReturnType<typeof createEventsDataSet>, events: StudentEventSpec[]) {
  events.forEach(e => addStudentEvent(table.dataSet, {
    windowStartMs: Date.parse(e.start), windowEndMs: Date.parse(e.end), eventType: e.eventType,
    createdAtMs: 0
  }));
  return table;
}

function withDataSets(...dataSets: any[]) {
  mockedGetSharedModelManager.mockReturnValue({
    isReady: true,
    getTileSharedModelsByType: (_self: any, type: any) => type === SharedDataSet ? dataSets : [],
  } as any);
}

describe("student events", () => {
  afterEach(() => mockedGetSharedModelManager.mockReset());

  const modelTable = () => createEventsDataSet([
    { windowStart: "2026-02-01T00:00:00Z", windowEnd: "2026-02-01T00:01:00Z", eventType: "Earthquake" },
    { windowStart: "2026-02-01T01:00:00Z", windowEnd: "2026-02-01T01:01:00Z", eventType: "Earthquake" },
  ]);

  it("numbers student and model events together in time order", () => {
    withDataSets(withStudentEvents(modelTable(), [
      { start: "2026-02-01T00:30:00Z", end: "2026-02-01T00:31:30Z", eventType: "Noise" }
    ]));
    const content = TimelineContentModel.create();
    expect(content.events.map(e => [e.index, e.eventType, e.source])).toEqual([
      [0, "Earthquake", "model"], [1, "Noise", "student"], [2, "Earthquake", "model"]
    ]);
  });

  it("keeps a model event that a student event overlaps", () => {
    withDataSets(withStudentEvents(modelTable(), [
      { start: "2026-02-01T00:00:30Z", end: "2026-02-01T00:02:00Z", eventType: kUnknownEventType }
    ]));
    const content = TimelineContentModel.create();
    expect(content.events.map(e => e.source)).toEqual(["model", "student", "model"]);
  });

  it("lists the model's types, then the student's, Unknown among them", () => {
    withDataSets(withStudentEvents(modelTable(), [
      { start: "2026-02-01T00:30:00Z", end: "2026-02-01T00:31:00Z", eventType: "Noise" },
      { start: "2026-02-01T00:40:00Z", end: "2026-02-01T00:41:00Z", eventType: kUnknownEventType }
    ]));
    const content = TimelineContentModel.create();
    expect(Array.from(content.eventTypeColorWords.entries())).toEqual([
      ["Earthquake", "blue"], ["Noise", "orange"], [kUnknownEventType, "default"]
    ]);
  });

  it("takes the model's name from its own events, never a student's", () => {
    const table = withStudentEvents(createEventsDataSet([]), [
      { start: "2026-02-01T00:30:00Z", end: "2026-02-01T00:31:00Z", eventType: "Noise" }
    ]);
    withDataSets(table);
    const content = TimelineContentModel.create();
    expect(content.modelLabel).toBe("");

    addCasesToDataSet(table.dataSet, [{ eventType: "Earthquake", windowStart: "2026-02-01T01:00:00Z",
      windowEnd: "2026-02-01T01:01:00Z", modelLabel: "Seismic CNN" }]);
    expect(content.modelLabel).toBe("Seismic CNN");
  });

  it("lists only the types that have events", () => {
    withDataSets(modelTable());
    const content = TimelineContentModel.create();
    expect(content.eventTypeColorWords.has("Noise")).toBe(false);
  });
});

describe("creating an event", () => {
  const dataStart = DateTime.fromISO("2026-02-01T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-02T00:00:00.000Z");
  let content: ReturnType<typeof TimelineContentModel.create>;

  beforeEach(() => {
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => type === SharedSeismogram
        ? [{ station: kStation, startTime: dataStart, endTime: dataEnd }] : [],
    } as any);
    content = TimelineContentModel.create();
    content.fitToData();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    mockedGetSharedModelManager.mockReset();
  });
  const finishAnimation = () => jest.advanceTimersByTime(kViewAnimationMs + 50);

  it("arming turns marker placement off, and placing a marker disarms it", () => {
    content.startPlacingMarker();
    content.startCreatingEvent();
    expect(content.isPlacingMarker).toBe(false);
    expect(content.isCreatingEvent).toBe(true);
    content.startPlacingMarker();
    expect(content.isCreatingEvent).toBe(false);
  });

  it("a click zooms to 6 minutes around it and opens a 90-second window", () => {
    const click = DateTime.fromISO("2026-02-01T12:00:00.000Z");
    content.startCreatingEvent();
    content.beginPendingEvent(click);
    finishAnimation();
    expect(content.viewRangeSeconds).toBe(kNewEventViewSeconds);
    expect(content.viewStartTime!.toMillis() + kNewEventViewSeconds * 500).toBe(click.toMillis());
    expect(content.pendingEvent).toEqual({
      startMs: click.toMillis() - kNewEventWindowSeconds * 500,
      endMs: click.toMillis() + kNewEventWindowSeconds * 500
    });
  });

  it("keeps a view of 6 minutes or less, with a window a quarter of it", () => {
    const click = DateTime.fromISO("2026-02-01T12:00:00.000Z");
    content.zoomToSeconds(120, click);
    const { viewStartMs } = content;
    content.startCreatingEvent();
    content.beginPendingEvent(click);
    finishAnimation();
    expect(content.viewRangeSeconds).toBe(120);
    expect(content.viewStartMs).toBe(viewStartMs);
    expect(content.pendingEvent).toEqual({ startMs: click.toMillis() - 15_000, endMs: click.toMillis() + 15_000 });
  });

  // Where a first event leaves the view, so where a second one starts.
  it("keeps a view of exactly 6 minutes", () => {
    const middle = DateTime.fromISO("2026-02-01T12:00:00.000Z");
    content.zoomToSeconds(kNewEventViewSeconds, middle);
    const { viewStartMs } = content;
    const click = middle.plus({ seconds: 60 });
    content.startCreatingEvent();
    content.beginPendingEvent(click);
    finishAnimation();
    expect(content.viewStartMs).toBe(viewStartMs);
    expect(content.pendingEvent).toEqual({ startMs: click.toMillis() - 45_000, endMs: click.toMillis() + 45_000 });
  });

  it("moves the window in from either side of a view it keeps, so all of it is on screen", () => {
    const click = DateTime.fromISO("2026-02-01T12:00:00.000Z");
    content.zoomToSeconds(120, click);
    const viewStartMs = content.viewStartMs!;
    content.startCreatingEvent();
    content.beginPendingEvent(DateTime.fromMillis(viewStartMs + 1000));
    expect(content.pendingEvent).toEqual({ startMs: viewStartMs, endMs: viewStartMs + 30_000 });
    content.beginPendingEvent(DateTime.fromMillis(viewStartMs + 119_000));
    expect(content.pendingEvent).toEqual({ startMs: viewStartMs + 90_000, endMs: viewStartMs + 120_000 });
  });

  it("never opens a window shorter than half a second, however close the view", () => {
    content.setViewRange(dataStart, dataStart.plus({ seconds: 1 }));
    content.startCreatingEvent();
    content.beginPendingEvent(dataStart.plus({ seconds: 0.5 }));
    expect(content.pendingEvent).toEqual({ startMs: dataStart.toMillis() + 250, endMs: dataStart.toMillis() + 750 });
  });

  it("grows a window that an edge of the data cuts short to half a second, on its other side", () => {
    content.startCreatingEvent();
    content.beginPendingEvent(dataStart.minus({ seconds: 44.8 }));
    expect(content.pendingEvent).toEqual({ startMs: dataStart.toMillis(), endMs: dataStart.toMillis() + 500 });
    content.fitToData();
    content.startCreatingEvent();
    content.beginPendingEvent(dataEnd.plus({ seconds: 44.8 }));
    expect(content.pendingEvent).toEqual({ startMs: dataEnd.toMillis() - 500, endMs: dataEnd.toMillis() });
  });

  it("cancel after a start that kept the view leaves the view where it was", () => {
    const click = DateTime.fromISO("2026-02-01T12:00:00.000Z");
    content.zoomToSeconds(120, click);
    const { viewStartMs } = content;
    content.startCreatingEvent();
    content.beginPendingEvent(click);
    const { viewStartTimeISO } = content;
    content.cancelEventCreation();
    // Nothing to animate, and nothing rewritten.
    expect(jest.getTimerCount()).toBe(0);
    expect(content.viewStartTimeISO).toBe(viewStartTimeISO);
    expect(content.viewStartMs).toBe(viewStartMs);
    expect(content.viewRangeSeconds).toBe(120);
  });

  it("keeps the window inside the data near its edge", () => {
    content.startCreatingEvent();
    content.beginPendingEvent(dataStart.plus({ seconds: 10 }));
    expect(content.pendingEvent!.startMs).toBe(dataStart.toMillis());
  });

  it("refuses a window shorter than half a second or out of order", () => {
    content.startCreatingEvent();
    content.beginPendingEvent(DateTime.fromISO("2026-02-01T12:00:00.000Z"));
    const before = { ...content.pendingEvent };
    const s = content.pendingEvent!.startMs;
    content.setPendingEventWindow(s, s + 400);
    content.setPendingEventWindow(s + 10_000, s);
    expect(content.pendingEvent).toEqual(before);
  });

  it("cancel discards the event and restores the view", () => {
    const { viewStartTimeISO, viewEndTimeISO } = content;
    content.startCreatingEvent();
    content.beginPendingEvent(DateTime.fromISO("2026-02-01T12:00:00.000Z"));
    finishAnimation();
    content.cancelEventCreation();
    finishAnimation();
    expect(content.pendingEvent).toBeUndefined();
    expect(content.isCreatingEvent).toBe(false);
    expect(content.viewStartTime?.toMillis()).toBe(DateTime.fromISO(viewStartTimeISO!).toMillis());
    expect(content.viewEndTime?.toMillis()).toBe(DateTime.fromISO(viewEndTimeISO!).toMillis());
  });

  it("a pan or zoom during the zoom to the event starts from where that zoom ends", () => {
    const click = DateTime.fromISO("2026-02-01T12:00:00.000Z");
    content.startCreatingEvent();
    content.beginPendingEvent(click);
    jest.advanceTimersByTime(kViewAnimationMs / 2);
    content.panRight();
    finishAnimation();
    const shiftMs = kNewEventViewSeconds * 1000 / 4;
    expect(content.viewRangeSeconds).toBe(kNewEventViewSeconds);
    expect(content.viewStartMs).toBe(click.toMillis() - kNewEventViewSeconds * 500 + shiftMs);
    expect(content.pendingEvent!.startMs).toBe(click.toMillis() - kNewEventWindowSeconds * 500 + shiftMs);

    content.cancelEventCreation();
    jest.advanceTimersByTime(kViewAnimationMs / 2);
    content.zoom(0.5);
    finishAnimation();
    expect(content.viewRangeSeconds).toBe(24 * 3600 / 2);
  });

  describe("panning with the event open", () => {
    const click = DateTime.fromISO("2026-02-01T12:00:00.000Z");
    beforeEach(() => {
      content.startCreatingEvent();
      content.beginPendingEvent(click);
      finishAnimation();
    });

    it("carries the window along, keeping its place in the view and its width", () => {
      const { startMs, endMs } = content.pendingEvent!;
      content.panRight();
      const shiftMs = kNewEventViewSeconds * 1000 / 4;
      expect(content.pendingEvent).toEqual({ startMs: startMs + shiftMs, endMs: endMs + shiftMs });

      const viewStart = content.viewStartMs!;
      content.panView(DateTime.fromMillis(viewStart - 60_000), DateTime.fromMillis(viewStart + 300_000));
      expect(content.pendingEvent).toEqual({ startMs: startMs + shiftMs - 60_000, endMs: endMs + shiftMs - 60_000 });
    });

    it("keeps the chosen type", () => {
      content.setPendingEventType("Train");
      content.panLeft();
      expect(content.pendingEvent!.eventType).toBe("Train");
    });

    it("stops with the view at the edge of the data", () => {
      const widthMs = content.pendingEvent!.endMs - content.pendingEvent!.startMs;
      content.panBy(-24 * 3600);
      expect(content.viewStartMs).toBe(dataStart.toMillis());
      expect(content.pendingEvent!.endMs - content.pendingEvent!.startMs).toBe(widthMs);
      expect(content.pendingEvent!.startMs).toBeGreaterThanOrEqual(dataStart.toMillis());
    });

    it("restores a window that the data's edge stopped, when a scrub comes back", () => {
      // Zoomed in until the window starts left of the view, so a scrub to the start stops it early.
      content.zoom(0.125);
      const pending = { ...content.pendingEvent };
      const { viewStartMs, viewEndMs } = content;
      const origin = content.panOrigin();
      const range = content.viewRangeMs!;
      content.panView(dataStart, dataStart.plus({ milliseconds: range }), origin);
      expect(content.pendingEvent!.startMs).toBe(dataStart.toMillis());
      content.panView(DateTime.fromMillis(viewStartMs!), DateTime.fromMillis(viewEndMs!), origin);
      expect(content.pendingEvent).toEqual(pending);
    });

    it("stops the window at the end of the data", () => {
      const widthMs = content.pendingEvent!.endMs - content.pendingEvent!.startMs;
      const lateStart = dataEnd.minus({ seconds: 60 });
      content.panView(lateStart, lateStart.plus({ seconds: kNewEventViewSeconds }));
      expect(content.pendingEvent!.endMs).toBe(dataEnd.toMillis());
      expect(content.pendingEvent!.endMs - content.pendingEvent!.startMs).toBe(widthMs);
    });

    it("stays put on a zoom", () => {
      const pending = { ...content.pendingEvent };
      content.zoom(2);
      expect(content.pendingEvent).toEqual(pending);
    });
  });

  describe("the zoom to the new event", () => {
    const click = DateTime.fromISO("2026-02-01T06:00:00.000Z");

    it("passes through the scales between as one zoom about a single fixed time", () => {
      const fromStart = content.viewStartMs!;
      const fromRange = content.viewRangeMs!;
      const toRange = kNewEventViewSeconds * 1000;
      const toStart = click.toMillis() - toRange / 2;
      // The time at the same place in the view before and after.
      const fixed = (toStart * fromRange - fromStart * toRange) / (fromRange - toRange);
      content.startCreatingEvent();
      content.beginPendingEvent(click);
      jest.advanceTimersByTime(kViewAnimationMs / 2);
      expect(content.viewRangeMs!).toBeLessThan(fromRange);
      expect(content.viewRangeMs!).toBeGreaterThan(toRange);
      const placeNow = (fixed - content.viewStartMs!) / content.viewRangeMs!;
      expect(placeNow).toBeCloseTo((fixed - fromStart) / fromRange, 6);
    });

    it("saves only the view it ends on", () => {
      const { viewStartTimeISO } = content;
      content.startCreatingEvent();
      content.beginPendingEvent(click);
      jest.advanceTimersByTime(kViewAnimationMs / 2);
      expect(content.viewStartTimeISO).toBe(viewStartTimeISO);
      finishAnimation();
      expect(content.viewRangeSeconds).toBe(kNewEventViewSeconds);
      expect(DateTime.fromISO(content.viewStartTimeISO!).toMillis()).toBe(content.viewStartMs);
    });

    it("cancelled midway, goes back to the view the student started from", () => {
      const { viewStartTimeISO, viewEndTimeISO } = content;
      content.startCreatingEvent();
      content.beginPendingEvent(click);
      jest.advanceTimersByTime(kViewAnimationMs / 2);
      content.cancelEventCreation();
      finishAnimation();
      expect(content.viewStartMs).toBe(DateTime.fromISO(viewStartTimeISO!).toMillis());
      expect(content.viewEndMs).toBe(DateTime.fromISO(viewEndTimeISO!).toMillis());
    });

    it("jumps straight there for someone who asks for reduced motion", () => {
      const matchMedia = window.matchMedia;
      window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as any;
      try {
        content.startCreatingEvent();
        content.beginPendingEvent(click);
        expect(content.viewRangeSeconds).toBe(kNewEventViewSeconds);
      } finally {
        window.matchMedia = matchMedia;
      }
    });
  });

  describe("saveStudentEvent", () => {
    let linked: any[];
    let model: ReturnType<typeof createEventsDataSet>;

    beforeEach(() => {
      model = createEventsDataSet([
        { windowStart: "2026-02-01T06:00:00Z", windowEnd: "2026-02-01T06:01:00Z", eventType: "Earthquake" },
        { windowStart: "2026-02-01T18:00:00Z", windowEnd: "2026-02-01T18:01:00Z", eventType: "Earthquake" },
      ]);
      // Observable, as the real manager's shared model map is, so views see an added table.
      linked = observable.array([model]);
      mockedGetSharedModelManager.mockReturnValue({
        isReady: true,
        addTileSharedModel: (_self: any, sm: any) => linked.push(sm),
        getTileSharedModelsByType: (_self: any, type: any) => type === SharedSeismogram
          ? [{ station: kStation, startTime: dataStart, endTime: dataEnd }]
          : type === SharedDataSet ? linked : [],
      } as any);
      content = TimelineContentModel.create();
      content.fitToData();
      content.startCreatingEvent();
      content.beginPendingEvent(DateTime.fromISO("2026-02-01T12:00:00.000Z"));
    });

    it("does nothing until a type is chosen", () => {
      expect(content.saveStudentEvent()).toBe(false);
      expect(linked).toHaveLength(1);
      expect(content.pendingEvent).toBeDefined();
    });

    // So that a table, data card or graph made from the Timeline shows every event.
    it("adds the event to the model's events table", () => {
      content.setPendingEventType("Noise");
      expect(content.saveStudentEvent()).toBe(true);
      expect(linked).toHaveLength(1);
      expect(model.dataSet.cases).toHaveLength(3);
    });

    it("makes an events table, once, when the Timeline has none", () => {
      linked.splice(0);
      content.setPendingEventType("Noise");
      content.saveStudentEvent();
      content.startCreatingEvent();
      content.beginPendingEvent(DateTime.fromISO("2026-02-01T20:00:00.000Z"));
      content.setPendingEventType(kUnknownEventType);
      content.saveStudentEvent();
      expect(linked).toHaveLength(1);
      expect(content.events.map(e => [e.eventType, e.source])).toEqual([
        ["Noise", "student"], [kUnknownEventType, "student"]
      ]);
    });

    it("reports no save, and keeps the event, when there is no table to add it to", () => {
      mockedGetSharedModelManager.mockReturnValue({
        isReady: false,
        getTileSharedModelsByType: (_self: any, type: any) => type === SharedSeismogram
          ? [{ station: kStation, startTime: dataStart, endTime: dataEnd }] : [],
      } as any);
      content.setPendingEventType("Noise");
      expect(content.saveStudentEvent()).toBe(false);
      expect(content.pendingEvent).toBeDefined();
    });

    it("numbers the new event in time order, selects it, and ends creation", () => {
      content.setPendingEventType("Noise");
      content.saveStudentEvent();
      expect(content.events.map(e => e.eventType)).toEqual(["Earthquake", "Noise", "Earthquake"]);
      expect(content.selectedEventLabel).toBe("Event 2");
      expect(content.isCreatingEvent).toBe(false);
      expect(content.pendingEvent).toBeUndefined();
    });

    it("selects the saved event, not an earlier one with the same window", () => {
      content.setPendingEventType("Noise");
      content.saveStudentEvent();
      content.startCreatingEvent();
      content.beginPendingEvent(DateTime.fromISO("2026-02-01T12:00:00.000Z"));
      content.setPendingEventType("Traffic");
      content.saveStudentEvent();
      expect(content.selectedEvent?.eventType).toBe("Traffic");
      expect(content.pickedEvent?.eventType).toBe("Traffic");
    });

    it("selects the saved event when its window has fractions of a millisecond", () => {
      const { startMs, endMs } = content.pendingEvent!;
      content.setPendingEventWindow(startMs + 0.5, endMs + 0.25);
      content.setPendingEventType("Noise");
      content.saveStudentEvent();
      expect(content.selectedEvent?.eventType).toBe("Noise");
    });

    it("refuses, keeping the event, when the table has lost a column the Timeline reads", () => {
      model.dataSet.removeAttribute(model.dataSet.attrFromName("eventType")!.id);
      content.setPendingEventType("Noise");
      expect(content.saveStudentEvent()).toBe(false);
      expect(content.pendingEvent).toBeDefined();
      expect(model.dataSet.cases).toHaveLength(2);
    });

    it("selects the saved event, not an earlier one that starts at the same time", () => {
      content.setPendingEventType("Noise");
      content.saveStudentEvent();
      content.startCreatingEvent();
      content.beginPendingEvent(DateTime.fromISO("2026-02-01T12:00:00.000Z"));
      const { startMs, endMs } = content.pendingEvent!;
      content.setPendingEventWindow(startMs, endMs - 10_000);
      content.setPendingEventType("Traffic");
      content.saveStudentEvent();
      expect(content.selectedEvent?.eventType).toBe("Traffic");
    });
  });
});
