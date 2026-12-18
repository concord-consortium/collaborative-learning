import { encodeLocation } from "../../../../shared/seismic/station-addressing";
import {
  datasetIdForClass, isLiveLabel, isModelEventHidden, labelsPath, stationKeyFor, windowsOverlap, ClassLabel
} from "./class-labels";

describe("class label paths", () => {
  it("builds the dataset id and labels path", () => {
    expect(datasetIdForClass("abc")).toBe("class-abc");
    expect(labelsPath("/authed/learn_concord_org/", "class-abc"))
      .toBe("/authed/learn_concord_org/seismicDatasets/class-abc/labels");
  });
});

describe("stationKeyFor", () => {
  it("encodes the location", () => {
    const key = stationKeyFor({ network: "AK", station: "K204", location: "", channel: "BHZ" });
    expect(key).toEqual({ network: "AK", station: "K204", location: encodeLocation(""), channel: "BHZ" });
  });
});

describe("windowsOverlap", () => {
  it("treats windows as half-open", () => {
    expect(windowsOverlap({ windowStart: 0, windowEnd: 60000 }, { windowStart: 60000, windowEnd: 120000 })).toBe(false);
    expect(windowsOverlap({ windowStart: 0, windowEnd: 60000 }, { windowStart: 59999, windowEnd: 120000 })).toBe(true);
    expect(windowsOverlap({ windowStart: 0, windowEnd: 120000 }, { windowStart: 10, windowEnd: 20 })).toBe(true);
  });
});

describe("isLiveLabel", () => {
  const base = { deletedAt: null, deletedBy: null } as ClassLabel;
  it("is live unless deleted", () => {
    expect(isLiveLabel(base)).toBe(true);
    expect(isLiveLabel({ ...base, deletedBy: "u1" })).toBe(false);
    expect(isLiveLabel({ ...base, deletedAt: 5 })).toBe(false);
  });
});

describe("isModelEventHidden", () => {
  const event = { eventId: "e1", eventType: "quake", windowStart: 1000, windowEnd: 2000 };
  const label = (o: object) => ({
    eventType: "quake", kind: "isNot" as const, modelEventId: null, windowStart: 1500, windowEnd: 2500, ...o
  });

  it("is hidden by an overlapping isNot of the same type", () => {
    expect(isModelEventHidden(event, [label({})])).toBe(true);
  });
  it("is not hidden by an isNot of another type", () => {
    expect(isModelEventHidden(event, [label({ eventType: "noise" })])).toBe(false);
  });
  it("is not hidden by an isNot that only touches its end", () => {
    expect(isModelEventHidden(event, [label({ windowStart: 2000, windowEnd: 3000 })])).toBe(false);
  });
  it("is hidden by a label that references it, whatever its window", () => {
    const far = { windowStart: 90000, windowEnd: 91000, modelEventId: "e1" };
    expect(isModelEventHidden(event, [label({ ...far, kind: "is" })])).toBe(true);
    expect(isModelEventHidden(event, [label({ ...far, kind: "isNot" })])).toBe(true);
  });
  it("is not hidden by an overlapping is of the same type with no modelEventId", () => {
    expect(isModelEventHidden(event, [label({ kind: "is" })])).toBe(false);
  });
});
