import {
  createStudentEventsDataSet, isStudentEventsDataSet, kStudentEventsDataSetName, studentEventCase
} from "./student-events";
import { addAttributeToDataSet, addCasesToDataSet, DataSet } from "../../../models/data/data-set";

describe("Student Events table", () => {
  it("is named and has the event database's columns", () => {
    const ds = createStudentEventsDataSet();
    expect(ds.name).toBe(kStudentEventsDataSetName);
    expect(ds.attributes.map(a => a.name)).toEqual([
      "windowStart", "windowEnd", "eventType", "station", "location", "channel",
      "source", "createdBy", "createdAt"
    ]);
  });

  it("encodes a row as the event database does", () => {
    const ds = createStudentEventsDataSet();
    addCasesToDataSet(ds, [studentEventCase({
      windowStartMs: Date.UTC(2026, 1, 1, 0, 0, 0),
      windowEndMs: Date.UTC(2026, 1, 1, 0, 1, 30),
      eventType: "Noise",
      station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
      createdBy: "student-uid",
      createdAtMs: Date.UTC(2026, 11, 18, 12, 0, 0)
    })]);
    const id = ds.cases[0].__id__;
    const value = (name: string) => ds.getStrValue(id, ds.attrFromName(name)!.id);
    expect(value("windowStart")).toBe("2026-02-01T00:00:00.000Z");
    expect(value("windowEnd")).toBe("2026-02-01T00:01:30.000Z");
    expect(value("eventType")).toBe("Noise");
    expect(value("station")).toBe("AK_K204");
    expect(value("location")).toBe("--");
    expect(value("channel")).toBe("HNZ");
    expect(value("source")).toBe("student");
    expect(value("createdBy")).toBe("student-uid");
    expect(value("createdAt")).toBe("2026-12-18T12:00:00.000Z");
  });

  it("is told from the model's table by its columns, not its name", () => {
    const renamed = createStudentEventsDataSet();
    renamed.setName("Student Events 2");
    expect(isStudentEventsDataSet(renamed)).toBe(true);

    const modelTable = DataSet.create({ name: kStudentEventsDataSetName });
    ["windowStart", "windowEnd", "eventType", "confidence", "modelLabel", "Event Number"]
      .forEach(name => addAttributeToDataSet(modelTable, { name }));
    expect(isStudentEventsDataSet(modelTable)).toBe(false);
  });
});
