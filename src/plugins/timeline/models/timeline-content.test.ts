import { DateTime } from "luxon";
import { when } from "mobx";
import { IJsonPatch, Instance, applyPatch, getSnapshot, onPatch } from "mobx-state-tree";
import {
  TimelineContentModel, TimelineContentModelType, defaultTimelineContent, kClassEditSettleTimeoutMs,
  kMinViewRangeSeconds
} from "./timeline-content";
import { ClassEditOutcome, ClassEventRecord } from "../../../models/stores/seismic/class-event-edits";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import {
  kSharedDataSetType, SharedDataSet, SharedDataSetSnapshotType, getSharedDataSetSnapshotWithUpdatedIds,
  getUpdatedSharedDataSetIds
} from "../../../models/shared/shared-data-set";
import "../../../models/shared/shared-data-set-registration";
import {
  SharedSeismogram, SharedSeismogramType, kSharedSeismogramType
} from "../../shared-seismogram/shared-seismogram";
import "../../shared-seismogram/shared-seismogram-registration";
import { DataSet, IDataSet, addAttributeToDataSet, addCasesToDataSet } from "../../../models/data/data-set";
import { createDocumentModel } from "../../../models/document/document";
import { ProblemDocument } from "../../../models/document/document-types";
import { TreeManager } from "../../../models/history/tree-manager";
import { registerTileContentInfo } from "../../../models/tiles/tile-content-info";
import {
  ensureClassDataset, LabelConflictError, subscribeToLabels
} from "../../../models/stores/seismic/class-label-service";
import { ClassLabel, IClassLabelContext } from "../../../models/stores/seismic/class-labels";
import {
  addModelEventRows, applyLabelsToDataSet, createClassEventsDataSet, isClassEventsDataSet, kRecordIdAttrName,
  kSourceAttrName
} from "../../shared-seismogram/class-events-dataset";
import { kTimelineTileType } from "../timeline-types";

// Mock getSharedModelManager to return a fake shared model manager
jest.mock("../../../models/tiles/tile-environment", () => ({
  ...jest.requireActual("../../../models/tiles/tile-environment"),
  getSharedModelManager: jest.fn()
}));

jest.mock("../../../models/stores/seismic/class-label-service", () => ({
  LabelConflictError: jest.requireActual("../../../models/stores/seismic/class-label-service").LabelConflictError,
  ensureClassDataset: jest.fn(),
  subscribeToLabels: jest.fn(),
  addLabels: jest.fn(),
  updateLabel: jest.fn(),
  deleteLabel: jest.fn()
}));

jest.mock("../../../models/document/log-document-event", () => ({
  logDocumentEvent: jest.fn()
}));

registerTileContentInfo({
  type: kTimelineTileType,
  displayName: "Timeline",
  modelClass: TimelineContentModel,
  defaultContent: defaultTimelineContent
});

const mockedGetSharedModelManager = getSharedModelManager as jest.MockedFunction<typeof getSharedModelManager>;
const actualGetSharedModelManager =
  jest.requireActual("../../../models/tiles/tile-environment").getSharedModelManager;
const mockedEnsureClassDataset = ensureClassDataset as jest.MockedFunction<typeof ensureClassDataset>;
const mockedSubscribeToLabels = subscribeToLabels as jest.MockedFunction<typeof subscribeToLabels>;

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

  it("assigns color words by order of first appearance in dataset", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-30T12:00:00.000Z", windowEnd: "2026-01-30T13:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Noise" },
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Earthquake" },
    ]);
    const colors = content.eventTypeColorWords;
    expect(colors.get("Earthquake")).toBe("blue");
    expect(colors.get("Noise")).toBe("orange");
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
    expect(content.canSelectPrev([])).toBe(false);
  });

  it("canSelectNext is true when more events exist", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Noise" },
    ]);
    expect(content.canSelectNext([])).toBe(true);
  });

  it("selectNextEvent increments selectedEventIndex", () => {
    mockSharedDataSet = createEventsDataSet([
      { windowStart: "2026-01-31T00:00:00.000Z", windowEnd: "2026-01-31T01:00:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T00:00:00.000Z", windowEnd: "2026-02-01T01:00:00.000Z", eventType: "Noise" },
    ]);
    content.fitToData();
    content.selectNextEvent([]);
    expect(content.selectedEventIndex).toBe(1);
    expect(content.selectedEventLabel).toBe("Event 2");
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

const kClassHash = "class-hash";
const kLabelContext: IClassLabelContext = {
  firestoreRoot: "/authed/portal/", userId: "student-1", classHash: kClassHash
};
const kRunStart = "2026-02-01T00:00:00.000Z";
const kRunEnd = "2026-02-02T00:00:00.000Z";
const kStation = { network: "AK", station: "K204", location: "", channel: "HNZ", label: "K204" };

const at = (time: string) => DateTime.fromISO(`2026-02-01T${time}Z`).toMillis();

function makeLabel(overrides: Partial<ClassLabel> & Pick<ClassLabel, "id">): ClassLabel {
  return {
    network: "AK", station: "K204", location: "--", channel: "HNZ",
    windowStart: at("01:00:00"), windowEnd: at("01:01:00"), eventType: "Earthquake", kind: "is",
    notes: "", labeledBy: "student-2", classHash: kClassHash, createdAt: 1,
    editedBy: null, editedAt: null, deletedBy: null, deletedAt: null, version: 1, modelEvent: null,
    ...overrides
  };
}

function makeModelEvent(eventId: string, start: string, end: string, eventType = "Earthquake") {
  return {
    eventId, modelId: "compact-v1", modelLabel: "Compact", windowStart: at(start), windowEnd: at(end),
    eventType, confidence: 0.9
  };
}

/** A copy of the dataset with new case ids, as copying a tile to another document makes. */
function copyOf(ds: IDataSet): IDataSet {
  const snapshot = getSnapshot(SharedDataSet.create({ dataSet: getSnapshot(ds) }));
  const copy = getSharedDataSetSnapshotWithUpdatedIds(snapshot, getUpdatedSharedDataSetIds(snapshot));
  return SharedDataSet.create(copy as SharedDataSetSnapshotType).dataSet;
}

describe("class event drawing", () => {
  let content: TimelineContentModelType;
  let dataSet: IDataSet;

  beforeEach(() => {
    dataSet = createClassEventsDataSet();
    const sharedDataSet = SharedDataSet.create({ dataSet });
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => type === SharedDataSet ? [sharedDataSet] : []
    } as any);
    content = TimelineContentModel.create();
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  it("leaves out an isNot label and the model events of its type that it overlaps", () => {
    addModelEventRows(dataSet, [
      makeModelEvent("quake-1", "01:00:00", "01:01:00"),
      makeModelEvent("quake-2", "01:01:00", "01:02:00"),
      makeModelEvent("noise-1", "01:00:30", "01:01:30", "Noise")
    ]);
    applyLabelsToDataSet(dataSet, [
      makeLabel({ id: "not-quake", kind: "isNot", windowStart: at("01:00:00"), windowEnd: at("01:01:00") })
    ]);

    // quake-2 only touches the label's end, and noise-1 is another type.
    expect(content.events.map(e => e.caseId)).toEqual(["noise-1", "quake-2"]);
    expect(content.events.map(e => e.source)).toEqual(["model", "model"]);
  });

  it("leaves out a model event that a label names, and draws the label in its place", () => {
    addModelEventRows(dataSet, [makeModelEvent("quake-1", "01:00:00", "01:01:00")]);
    applyLabelsToDataSet(dataSet, [
      makeLabel({ id: "confirmed", notes: "Big one", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } })
    ]);

    expect(content.events.map(e => [e.caseId, e.source])).toEqual([["confirmed", "class"]]);
  });

  it("still leaves out a named model event in a copy whose case ids are new", () => {
    addModelEventRows(dataSet, [makeModelEvent("quake-1", "01:00:00", "01:01:00")]);
    applyLabelsToDataSet(dataSet, [
      makeLabel({ id: "confirmed", notes: "Big one", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } })
    ]);
    const copy = SharedDataSet.create({ dataSet: getSnapshot(copyOf(dataSet)) });
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => type === SharedDataSet ? [copy] : []
    } as any);

    expect(copy.dataSet.cases.map(c => c.__id__)).not.toContain("quake-1");
    expect(content.events.map(e => e.source)).toEqual(["class"]);
  });

  it("matches a named model event by case id in a dataset without the record id column", () => {
    dataSet.removeAttribute(dataSet.attrFromName(kRecordIdAttrName)!.id);
    addModelEventRows(dataSet, [makeModelEvent("quake-1", "01:00:00", "01:01:00")]);
    applyLabelsToDataSet(dataSet, [
      makeLabel({ id: "confirmed", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } })
    ]);

    expect(content.events.map(e => [e.caseId, e.source])).toEqual([["confirmed", "class"]]);
  });

  it("draws an is label", () => {
    applyLabelsToDataSet(dataSet, [
      makeLabel({ id: "added", eventType: "Explosion", windowStart: at("02:00:00"), windowEnd: at("02:03:00") })
    ]);

    expect(content.events).toEqual([expect.objectContaining({
      index: 0, caseId: "added", source: "class", eventType: "Explosion",
      windowStart: DateTime.fromMillis(at("02:00:00")), windowEnd: DateTime.fromMillis(at("02:03:00"))
    })]);
  });

  it("draws every row of a dataset with no source column, each with its case id", () => {
    const shared = createEventsDataSet([
      { windowStart: "2026-02-01T01:00:00.000Z", windowEnd: "2026-02-01T01:01:00.000Z", eventType: "Earthquake" },
      { windowStart: "2026-02-01T01:00:30.000Z", windowEnd: "2026-02-01T01:01:30.000Z", eventType: "Earthquake" }
    ]);
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => type === SharedDataSet ? [shared] : []
    } as any);

    expect(content.events.map(e => e.caseId)).toEqual(shared.dataSet.cases.map(c => c.__id__));
    expect(content.events.map(e => e.source)).toEqual([undefined, undefined]);
  });
});

describe("class label refresh", () => {
  const kTileId = "timeline1";
  let onLabels: ((labels: ClassLabel[]) => void) | undefined;
  let onError: ((err: Error) => void) | undefined;
  let unsubscribe: jest.Mock;

  // Lets ensureClassDataset's promise settle.
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));

  function setupTimeline(options: { dataSet?: IDataSet, seismogram?: boolean, selectedEventIndex?: number } = {}) {
    const { dataSet, seismogram = true, selectedEventIndex } = options;
    const sharedModelMap: Record<string, any> = {};
    if (seismogram) {
      sharedModelMap.seismogram = {
        sharedModel: {
          id: "seismogram", type: kSharedSeismogramType, station: kStation, startTimeISO: kRunStart, endTimeISO: kRunEnd
        },
        tiles: [kTileId]
      };
    }
    if (dataSet) {
      sharedModelMap.events = {
        sharedModel: { id: "events", type: kSharedDataSetType, dataSet: getSnapshot(dataSet) },
        tiles: [kTileId]
      };
    }
    const document = createDocumentModel({
      uid: "student-1", type: ProblemDocument, key: "test",
      content: {
        sharedModelMap,
        tileMap: { [kTileId]: { id: kTileId, content: { type: kTimelineTileType, selectedEventIndex } } }
      } as any
    });
    document.treeMonitor!.enableMonitoring();
    const manager = document.treeManagerAPI as Instance<typeof TreeManager>;
    const content = document.content!.tileMap.get(kTileId)!.content as TimelineContentModelType;
    const linkedSeismogram = document.content!.sharedModelMap.get("seismogram")?.sharedModel as
      SharedSeismogramType | undefined;
    return { document, manager, content, seismogram: linkedSeismogram };
  }

  function makeRunDataSet() {
    const dataSet = createClassEventsDataSet();
    addModelEventRows(dataSet, [makeModelEvent("quake-1", "01:00:00", "01:01:00")]);
    return dataSet;
  }

  function labelRowIds(content: TimelineContentModelType) {
    const ds = content.sharedDataSet!.dataSet;
    const sourceId = ds.attrFromName(kSourceAttrName)!.id;
    return ds.cases.filter(c => ds.getValue(c.__id__, sourceId) === "class").map(c => c.__id__);
  }

  function refreshEntries(manager: Instance<typeof TreeManager>) {
    return manager.document.history.filter(entry => entry.action?.endsWith("/applyClassLabels"));
  }

  async function waitForRefreshEntries(manager: Instance<typeof TreeManager>, count: number) {
    await when(() => refreshEntries(manager).length >= count
      && refreshEntries(manager).every(entry => entry.state === "complete"), { timeout: 1000 });
  }

  beforeEach(() => {
    mockedGetSharedModelManager.mockImplementation(actualGetSharedModelManager);
    mockedEnsureClassDataset.mockReset();
    mockedEnsureClassDataset.mockImplementation(async ctx => `class-${ctx.classHash}`);
    unsubscribe = jest.fn();
    onLabels = undefined;
    onError = undefined;
    mockedSubscribeToLabels.mockReset();
    mockedSubscribeToLabels.mockImplementation((_ctx, _datasetId, _station, _range, _onLabels, _onError) => {
      onLabels = _onLabels;
      onError = _onError;
      return unsubscribe;
    });
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  it("listens for the labels on the Timeline's station and range", async () => {
    const { content } = setupTimeline({ dataSet: makeRunDataSet() });
    content.startClassLabelRefresh(kLabelContext);
    await settle();

    expect(mockedEnsureClassDataset).toHaveBeenCalledWith(kLabelContext);
    expect(mockedSubscribeToLabels).toHaveBeenCalledWith(
      kLabelContext, "class-class-hash", { network: "AK", station: "K204", location: "--", channel: "HNZ" },
      { windowStart: Date.parse(kRunStart), windowEnd: Date.parse(kRunEnd) },
      expect.any(Function), expect.any(Function));
    expect(content.classDatasetId).toBe("class-class-hash");
  });

  it("adds and removes label rows in background entries, and records nothing for an unchanged snapshot",
  async () => {
    const { manager, content } = setupTimeline({ dataSet: makeRunDataSet() });
    content.startClassLabelRefresh(kLabelContext);
    await settle();
    const label = makeLabel({ id: "not-quake", kind: "isNot" });

    onLabels!([label]);
    expect(labelRowIds(content)).toEqual(["not-quake"]);
    expect(content.events).toEqual([]);
    await waitForRefreshEntries(manager, 1);

    // The same labels again leave no entry.
    onLabels!([{ ...label }]);
    await settle();
    expect(refreshEntries(manager)).toHaveLength(1);

    onLabels!([]);
    expect(labelRowIds(content)).toEqual([]);
    expect(content.events.map(e => e.caseId)).toEqual(["quake-1"]);
    await waitForRefreshEntries(manager, 2);

    const entries = refreshEntries(manager);
    expect(entries).toHaveLength(2);
    entries.forEach(entry => {
      expect(entry.background).toBe(true);
      expect(entry.undoable).toBe(false);
      expect(entry.producerTileId).toBe(kTileId);
    });
    expect(manager.undoStore.canUndo).toBe(false);
  });

  it("keeps the selection on its event when a label is added before it, in the same background entry",
  async () => {
    const dataSet = createClassEventsDataSet();
    addModelEventRows(dataSet, [
      makeModelEvent("quake-1", "01:00:00", "01:01:00"), makeModelEvent("quake-2", "03:00:00", "03:01:00")
    ]);
    const { manager, content } = setupTimeline({ dataSet, selectedEventIndex: 1 });
    content.startClassLabelRefresh(kLabelContext);
    await settle();
    expect(content.selectedEvent?.recordId).toBe("quake-2");

    onLabels!([makeLabel({ id: "added", windowStart: at("02:00:00"), windowEnd: at("02:01:00") })]);
    expect(content.events.map(e => e.recordId)).toEqual(["quake-1", "added", "quake-2"]);
    expect(content.selectedEventIndex).toBe(2);
    expect(content.selectedEvent?.recordId).toBe("quake-2");

    await waitForRefreshEntries(manager, 1);
    const entries = refreshEntries(manager);
    expect(entries).toHaveLength(1);
    expect(entries[0].undoable).toBe(false);
    expect(manager.undoStore.canUndo).toBe(false);
  });

  it("leaves the selected index alone when a label hides the selected event", async () => {
    const dataSet = createClassEventsDataSet();
    addModelEventRows(dataSet, [
      makeModelEvent("quake-1", "01:00:00", "01:01:00"), makeModelEvent("quake-2", "03:00:00", "03:01:00")
    ]);
    const { content } = setupTimeline({ dataSet, selectedEventIndex: 1 });
    content.startClassLabelRefresh(kLabelContext);
    await settle();

    onLabels!([makeLabel({ id: "not-quake", kind: "isNot", windowStart: at("03:00:00"), windowEnd: at("03:01:00") })]);
    expect(content.events.map(e => e.recordId)).toEqual(["quake-1"]);
    expect(content.selectedEventIndex).toBe(1);
    expect(content.selectedEvent?.recordId).toBe("quake-1");
  });

  it("never listens when its dataset is an editable one with no source column", async () => {
    const dataSet = DataSet.create();
    addAttributeToDataSet(dataSet, { name: "windowStart" });
    addAttributeToDataSet(dataSet, { name: "windowEnd" });
    addAttributeToDataSet(dataSet, { name: "eventType" });
    const { content } = setupTimeline({ dataSet });
    content.startClassLabelRefresh(kLabelContext);
    await settle();

    expect(mockedEnsureClassDataset).not.toHaveBeenCalled();
    expect(mockedSubscribeToLabels).not.toHaveBeenCalled();
    expect(content.classDatasetId).toBeUndefined();
    expect(isClassEventsDataSet(content.sharedDataSet?.dataSet)).toBe(false);
  });

  it("never listens without a seismogram to give it a station and range", async () => {
    const { content } = setupTimeline({ seismogram: false });
    content.startClassLabelRefresh(kLabelContext);
    await settle();

    expect(mockedSubscribeToLabels).not.toHaveBeenCalled();
    expect(content.sharedDataSet).toBeUndefined();
    expect(content.classDatasetId).toBeUndefined();
  });

  it("creates a read-only class events dataset when it has none, in a background entry", async () => {
    const { manager, content } = setupTimeline();
    content.startClassLabelRefresh(kLabelContext);

    expect(isClassEventsDataSet(content.sharedDataSet?.dataSet)).toBe(true);
    expect(content.sharedDataSet?.dataSet.readOnly).toBe(true);
    expect(content.classDatasetId).toBe("class-class-hash");
    const isStart = (e: { action?: string }) => !!e.action?.endsWith("/startClassLabelRefresh");
    await when(() => manager.document.history.some(e => isStart(e) && e.state === "complete"), { timeout: 1000 });
    const entry = manager.document.history.find(isStart)!;
    expect(entry.background).toBe(true);
    expect(entry.undoable).toBe(false);

    await settle();
    onLabels!([makeLabel({ id: "added" })]);
    expect(content.events.map(e => e.caseId)).toEqual(["added"]);
  });

  it("has a refresh key only once it has what the refresh needs", () => {
    expect(setupTimeline({ seismogram: false }).content.classLabelRefreshKey).toBeUndefined();

    const editable = DataSet.create();
    addAttributeToDataSet(editable, { name: "windowStart" });
    expect(setupTimeline({ dataSet: editable }).content.classLabelRefreshKey).toBeUndefined();

    const { content, seismogram } = setupTimeline();
    const key = content.classLabelRefreshKey;
    expect(key).toBeDefined();
    seismogram!.setTimeRange("2026-02-03T00:00:00.000Z", "2026-02-04T00:00:00.000Z");
    expect(content.classLabelRefreshKey).toBeDefined();
    expect(content.classLabelRefreshKey).not.toBe(key);
  });

  it("moves the listener to a new range when started again", async () => {
    const { content, seismogram } = setupTimeline({ dataSet: makeRunDataSet() });
    content.startClassLabelRefresh(kLabelContext);
    await settle();
    expect(mockedSubscribeToLabels).toHaveBeenCalledTimes(1);

    // Another pane may start again with the new range before this one has stopped.
    seismogram!.setTimeRange("2026-02-03T00:00:00.000Z", "2026-02-04T00:00:00.000Z");
    content.startClassLabelRefresh(kLabelContext);
    await settle();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(mockedSubscribeToLabels).toHaveBeenCalledTimes(2);
    expect(mockedSubscribeToLabels.mock.calls[1][3]).toEqual(
      { windowStart: Date.parse("2026-02-03T00:00:00.000Z"), windowEnd: Date.parse("2026-02-04T00:00:00.000Z") });

    // Both starts still have to be stopped.
    content.stopClassLabelRefresh();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    content.stopClassLabelRefresh();
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });

  it("keeps listening until every start has been stopped", async () => {
    const { content } = setupTimeline({ dataSet: makeRunDataSet() });
    content.startClassLabelRefresh(kLabelContext);
    content.startClassLabelRefresh(kLabelContext);
    await settle();
    expect(mockedSubscribeToLabels).toHaveBeenCalledTimes(1);

    content.stopClassLabelRefresh();
    expect(unsubscribe).not.toHaveBeenCalled();
    content.stopClassLabelRefresh();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("never listens when stopped before the class dataset is ready", async () => {
    let resolveDataset: (id: string) => void = () => undefined;
    mockedEnsureClassDataset.mockImplementationOnce(() => new Promise(resolve => { resolveDataset = resolve; }));
    const { content } = setupTimeline({ dataSet: makeRunDataSet() });
    content.startClassLabelRefresh(kLabelContext);
    content.stopClassLabelRefresh();
    resolveDataset("class-class-hash");
    await settle();

    expect(mockedSubscribeToLabels).not.toHaveBeenCalled();
  });

  it("stops listening when the tile is deleted", async () => {
    const { document, content } = setupTimeline({ dataSet: makeRunDataSet() });
    content.startClassLabelRefresh(kLabelContext);
    await settle();

    document.content!.deleteTile(kTileId);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("warns and keeps the saved rows when the class dataset can't be reached", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockedEnsureClassDataset.mockRejectedValueOnce(new Error("permission denied"));
    const dataSet = makeRunDataSet();
    applyLabelsToDataSet(dataSet, [makeLabel({ id: "saved", windowStart: at("03:00:00"), windowEnd: at("03:01:00") })]);
    const { content } = setupTimeline({ dataSet });
    content.startClassLabelRefresh(kLabelContext);
    await settle();

    expect(mockedSubscribeToLabels).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("class labels"), expect.any(Error));
    expect(content.events.map(e => e.caseId)).toEqual(["quake-1", "saved"]);
    warn.mockRestore();
  });

  it("warns and keeps the saved rows when listening fails", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const { content } = setupTimeline({ dataSet: makeRunDataSet() });
    content.startClassLabelRefresh(kLabelContext);
    await settle();
    onLabels!([makeLabel({ id: "added", windowStart: at("03:00:00"), windowEnd: at("03:01:00") })]);

    expect(() => onError!(new Error("offline"))).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("class labels"), expect.any(Error));
    expect(content.events.map(e => e.caseId)).toEqual(["quake-1", "added"]);
    warn.mockRestore();
  });

  describe("class event edits", () => {
    function deferred<T>() {
      let resolve!: (value: T) => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    }

    const wrote = (recordId: string | undefined): ClassEditOutcome => ({ recordId, changed: true });
    const quake1: ClassEventRecord = {
      source: "model", modelId: "compact-v1", eventId: "quake-1", eventType: "Earthquake",
      windowStart: at("01:00:00"), windowEnd: at("01:01:00")
    };

    async function editableTimeline(labels: ClassLabel[] = []) {
      const timeline = setupTimeline({ dataSet: makeRunDataSet() });
      timeline.content.startClassLabelRefresh(kLabelContext);
      await settle();
      if (labels.length) onLabels!(labels);
      return timeline;
    }

    it("hands an edit the Timeline's dataset and station", async () => {
      const { content } = await editableTimeline();
      const edit = jest.fn(async () => ({ recordId: "quake-1", changed: false }));
      await content.runClassEventEdit(kLabelContext, edit, quake1);
      expect(edit).toHaveBeenCalledWith({
        ctx: kLabelContext, datasetId: "class-class-hash",
        station: { network: "AK", station: "K204", location: "--", channel: "HNZ" }
      });
    });

    it("stays saving until the refresh shows the edit, then reports saved", async () => {
      const { content } = await editableTimeline();
      const write = deferred<ClassEditOutcome>();
      const run = content.runClassEventEdit(kLabelContext, () => write.promise, quake1);
      expect(content.classEditStatus).toEqual({ state: "saving" });
      write.resolve(wrote("L9"));
      await run;
      expect(content.classEditStatus).toEqual({ state: "saving" });
      onLabels!([makeLabel({ id: "L9", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } })]);
      expect(content.classEditStatus).toEqual({ state: "saved" });
    });

    it("settles from the refresh without a child action warning", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        const { content } = await editableTimeline();
        await content.runClassEventEdit(kLabelContext, async () => wrote("L9"), quake1);
        onLabels!([makeLabel({ id: "L9", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } })]);
        expect(content.classEditStatus).toEqual({ state: "saved" });
        expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("called by a child action"));
      } finally {
        warn.mockRestore();
      }
    });

    it("a label update stays saving until the copy shows a newer version", async () => {
      const label = makeLabel({ id: "L1", windowStart: at("05:00:00"), windowEnd: at("05:01:00") });
      const { content } = await editableTimeline([label]);
      const record = content.classEventRecord(content.events.find(e => e.recordId === "L1")!)!;
      await content.runClassEventEdit(kLabelContext, async () => wrote("L1"), record);
      onLabels!([{ ...label, notes: "another student's change at the same version" }]);
      expect(content.classEditStatus).toEqual({ state: "saving" });
      onLabels!([{ ...label, notes: "mine", version: 2 }]);
      expect(content.classEditStatus).toEqual({ state: "saved" });
    });

    it("a delete stays saving until the copy drops the label", async () => {
      const label = makeLabel({ id: "L1", windowStart: at("05:00:00"), windowEnd: at("05:01:00") });
      const { content } = await editableTimeline([label]);
      const record = content.classEventRecord(content.events.find(e => e.recordId === "L1")!)!;
      await content.runClassEventEdit(kLabelContext, async () => wrote(undefined), record);
      expect(content.classEditStatus).toEqual({ state: "saving" });
      onLabels!([]);
      expect(content.classEditStatus).toEqual({ state: "saved" });
    });

    it("deleting a model event stays saving until the model event is hidden", async () => {
      const { content } = await editableTimeline();
      await content.runClassEventEdit(kLabelContext, async () => wrote(undefined), quake1);
      expect(content.classEditStatus).toEqual({ state: "saving" });
      onLabels!([makeLabel({ id: "not", kind: "isNot", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } })]);
      expect(content.classEditStatus).toEqual({ state: "saved" });
    });

    it("settles at once when the refresh arrives before the write resolves", async () => {
      const { content } = await editableTimeline();
      const write = deferred<ClassEditOutcome>();
      const run = content.runClassEventEdit(kLabelContext, () => write.promise);
      onLabels!([makeLabel({ id: "added", windowStart: at("05:00:00"), windowEnd: at("05:01:00") })]);
      write.resolve(wrote("added"));
      await run;
      expect(content.classEditStatus).toEqual({ state: "saved" });
      expect(content.selectedEvent?.recordId).toBe("added");
    });

    it("reports saved anyway when the refresh never shows the edit", async () => {
      const { content } = await editableTimeline();
      jest.useFakeTimers();
      try {
        await content.runClassEventEdit(kLabelContext, async () => wrote("L9"), quake1);
        expect(content.classEditStatus).toEqual({ state: "saving" });
        jest.advanceTimersByTime(kClassEditSettleTimeoutMs);
        expect(content.classEditStatus).toEqual({ state: "saved" });
      } finally {
        jest.useRealTimers();
      }
    });

    it("an edit that changes nothing reports idle", async () => {
      const { content } = await editableTimeline();
      await content.runClassEventEdit(kLabelContext, async () => ({ recordId: "quake-1", changed: false }), quake1);
      expect(content.classEditStatus).toEqual({ state: "idle" });
    });

    it("runClassEventEdit reports a conflict", async () => {
      const { content } = await editableTimeline();
      await content.runClassEventEdit(kLabelContext, async () => { throw new LabelConflictError("changed", "7"); });
      expect(content.classEditStatus).toEqual({ state: "conflict", reason: "changed", by: "7" });
    });

    it("runClassEventEdit ignores a second edit while saving", async () => {
      const { content } = await editableTimeline();
      await content.runClassEventEdit(kLabelContext, async () => wrote("L9"), quake1);
      const second = jest.fn(async () => wrote("L10"));
      await content.runClassEventEdit(kLabelContext, second);
      expect(second).not.toHaveBeenCalled();
    });

    it("runClassEventEdit does nothing without a class events dataset", async () => {
      const dataSet = DataSet.create();
      ["windowStart", "windowEnd", "eventType"].forEach(name => addAttributeToDataSet(dataSet, { name }));
      const { content } = setupTimeline({ dataSet });
      const edit = jest.fn(async () => wrote("L9"));
      expect(content.canEditClassEvents).toBe(false);
      await content.runClassEventEdit(kLabelContext, edit);
      expect(edit).not.toHaveBeenCalled();
      expect(content.classEditStatus).toEqual({ state: "idle" });
    });

    it("the selection follows the record an edit returns", async () => {
      const { content } = await editableTimeline();
      expect(content.selectedEvent?.recordId).toBe("quake-1");
      await content.runClassEventEdit(kLabelContext, async () => wrote("L9"), quake1);
      onLabels!([
        makeLabel({ id: "early", windowStart: at("00:10:00"), windowEnd: at("00:11:00") }),
        makeLabel({ id: "L9", eventType: "Manmade", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } })
      ]);
      expect(content.events.map(e => e.recordId)).toEqual(["early", "L9"]);
      expect(content.selectedEvent?.recordId).toBe("L9");
    });

    it("selecting another event while saving keeps that selection", async () => {
      const label = makeLabel({ id: "other", windowStart: at("05:00:00"), windowEnd: at("05:01:00") });
      const { content } = await editableTimeline([label]);
      await content.runClassEventEdit(kLabelContext, async () => wrote("L9"), quake1);
      content.selectEvent(content.events.findIndex(e => e.recordId === "other"));
      onLabels!([label, makeLabel({ id: "L9", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } })]);
      expect(content.selectedEvent?.recordId).toBe("other");
    });

    it("forgets the record to select once the edit has settled", async () => {
      const { content } = await editableTimeline();
      const l9 = makeLabel({ id: "L9", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } });
      const other = makeLabel({ id: "other", windowStart: at("05:00:00"), windowEnd: at("05:01:00") });
      await content.runClassEventEdit(kLabelContext, async () => wrote("L9"), quake1);
      onLabels!([l9, other]);
      content.selectEvent(content.events.findIndex(e => e.recordId === "other"));
      onLabels!([l9, other, makeLabel({ id: "late", windowStart: at("07:00:00"), windowEnd: at("07:01:00") })]);
      expect(content.selectedEvent?.recordId).toBe("other");
    });

    it("edits are not on the undo stack", async () => {
      const { content, manager } = await editableTimeline();
      await content.runClassEventEdit(kLabelContext, async () => wrote("L9"), quake1);
      onLabels!([makeLabel({ id: "L9", modelEvent: { modelId: "compact-v1", eventId: "quake-1" } })]);
      await waitForRefreshEntries(manager, 1);
      expect(manager.undoStore.canUndo).toBe(false);
    });

    it("reads the record behind a drawn event", async () => {
      const { content } = await editableTimeline();
      expect(content.classEventRecord(content.events[0])).toEqual(expect.objectContaining({
        source: "model", modelId: "compact-v1", eventId: "quake-1"
      }));
    });

    it("offers the dataset's event types and the standard ones", async () => {
      const { content } = await editableTimeline([
        makeLabel({ id: "truck", eventType: "Truck", windowStart: at("05:00:00"), windowEnd: at("05:01:00") })
      ]);
      expect(content.classEventTypes).toEqual(["Earthquake", "Manmade", "Truck", "Unknown"]);
    });
  });
});
