import { addAttributeToDataSet, addCasesToDataSet, DataSet } from "../../models/data/data-set";
import { kEventNumberAttrName } from "./event-number-column";
import { addStudentEvent, createEventsDataSet, deleteEvent, getEventSource, isEventDeleted } from "./events-table";

const fields = {
  windowStartMs: Date.UTC(2026, 1, 1, 0, 0, 0),
  windowEndMs: Date.UTC(2026, 1, 1, 0, 1, 30),
  eventType: "Noise",
  createdAtMs: Date.UTC(2026, 11, 18, 12, 0, 0)
};

describe("events table", () => {
  it("adds a student event as a row labeled \"student\", with no author", () => {
    const ds = createEventsDataSet();
    addStudentEvent(ds, fields);
    const id = ds.cases[0].__id__;
    const value = (name: string) => ds.getStrValue(id, ds.attrFromName(name)!.id);
    expect(value("windowStart")).toBe("2026-02-01T00:00:00.000Z");
    expect(value("windowEnd")).toBe("2026-02-01T00:01:30.000Z");
    expect(value("eventType")).toBe("Noise");
    expect(value("modelLabel")).toBe("student");
    expect(ds.attrFromName("createdBy")).toBeUndefined();
    expect(value("createdAt")).toBe("2026-12-18T12:00:00.000Z");
    expect(getEventSource(ds, id)).toBe("student");
    expect(ds.attrFromName(kEventNumberAttrName)).toBeDefined();
  });

  it("adds the student columns to a table made before they existed", () => {
    const ds = DataSet.create();
    ["eventType", "windowStart", "windowEnd", "confidence", "modelLabel"]
      .forEach(name => addAttributeToDataSet(ds, { name }));
    addCasesToDataSet(ds, [{ eventType: "Earthquake", windowStart: "2026-02-01T01:00:00Z",
      windowEnd: "2026-02-01T01:01:00Z" }]);
    addStudentEvent(ds, fields);
    expect(ds.attrFromName("createdAt")).toBeDefined();
    expect(ds.cases.map(c => getEventSource(ds, c.__id__))).toEqual(["model", "student"]);
  });

  it("flags a deleted row with when it was deleted, keeping the row", () => {
    const ds = createEventsDataSet();
    const id = addStudentEvent(ds, fields)!;
    expect(ds.attrFromName("deletedAt")).toBeUndefined();
    expect(isEventDeleted(ds, id)).toBe(false);

    deleteEvent(ds, id, Date.UTC(2026, 11, 24, 9, 0, 0));

    expect(ds.cases).toHaveLength(1);
    expect(ds.getStrValue(id, ds.attrFromName("deletedAt")!.id)).toBe("2026-12-24T09:00:00.000Z");
    expect(isEventDeleted(ds, id)).toBe(true);
  });

  it("flags a model event the same way", () => {
    const ds = createEventsDataSet();
    addCasesToDataSet(ds, [{ eventType: "Earthquake", windowStart: "2026-02-01T01:00:00Z",
      windowEnd: "2026-02-01T01:01:00Z", modelLabel: "SeismicML" }]);
    const id = ds.cases[0].__id__;
    deleteEvent(ds, id, Date.UTC(2026, 11, 24));
    expect(isEventDeleted(ds, id)).toBe(true);
    expect(getEventSource(ds, id)).toBe("model");
  });
});
