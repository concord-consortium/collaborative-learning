import { getSnapshot } from "mobx-state-tree";
import { addAttributeToDataSet, addCasesToDataSet, DataSet, IDataSet } from "../../models/data/data-set";
import {
  SharedDataSet, SharedDataSetSnapshotType, getSharedDataSetSnapshotWithUpdatedIds, getUpdatedSharedDataSetIds
} from "../../models/shared/shared-data-set";
import { ClassLabel } from "../../models/stores/seismic/class-labels";
import {
  addModelEventRows, applyLabelsToDataSet, createClassEventsDataSet, getClassEventRecord, isClassEventsDataSet,
  kKindAttrName, kLabelVersionAttrName, kModelEventIdAttrName, kModelIdAttrName, kNotesAttrName, kRecordIdAttrName,
  kSourceAttrName, ModelEventRow
} from "./class-events-dataset";

function label(id: string, overrides: Partial<ClassLabel> = {}): ClassLabel {
  return {
    id, network: "N", station: "S", location: "--", channel: "C",
    windowStart: 1000, windowEnd: 2000, eventType: "earthquake", kind: "is", notes: "n",
    labeledBy: "u", classHash: "c", createdAt: 1, editedBy: null, editedAt: null,
    deletedBy: null, deletedAt: null, version: 1, modelEvent: null,
    ...overrides
  };
}

const modelRow = (eventId: string): ModelEventRow => ({
  eventId, modelId: "m1", modelLabel: "Model 1", windowStart: 0, windowEnd: 500, eventType: "noise", confidence: 0.9
});

function cell(ds: ReturnType<typeof createClassEventsDataSet>, caseId: string, name: string) {
  return ds.getValue(caseId, ds.attrFromName(name)!.id);
}

/** A copy of the dataset with new case ids, as copying a tile to another document makes. */
function copyOf(ds: IDataSet): IDataSet {
  const snapshot = getSnapshot(SharedDataSet.create({ dataSet: getSnapshot(ds) }));
  const copy = getSharedDataSetSnapshotWithUpdatedIds(snapshot, getUpdatedSharedDataSetIds(snapshot));
  return SharedDataSet.create(copy as SharedDataSetSnapshotType).dataSet;
}

describe("createClassEventsDataSet", () => {
  it("is read-only with the columns in order and the bookkeeping columns hidden", () => {
    const ds = createClassEventsDataSet();
    expect(ds.readOnly).toBe(true);
    expect(ds.attributes.map(a => a.name)).toEqual([
      "Event Number", "eventType", "windowStart", "windowEnd", "source", "kind", "notes", "confidence",
      "modelLabel", "modelId", "labelVersion", "modelEventId", "recordId"
    ]);
    const hidden = ds.attributes.filter(a => a.hidden).map(a => a.name);
    expect(hidden).toEqual([kModelIdAttrName, kLabelVersionAttrName, kModelEventIdAttrName, kRecordIdAttrName]);
  });
});

describe("isClassEventsDataSet", () => {
  it("is true for the created dataset", () => {
    expect(isClassEventsDataSet(createClassEventsDataSet())).toBe(true);
    expect(isClassEventsDataSet(undefined)).toBe(false);
  });

  it("is false when not read-only, or read-only without a source column", () => {
    const names = ["eventType", kSourceAttrName, kKindAttrName];
    const writable = DataSet.create({ attributes: names.map(name => ({ name })) });
    expect(isClassEventsDataSet(writable)).toBe(false);
    const noSource = DataSet.create({ attributes: [{ name: "eventType" }] });
    noSource.setReadOnly(true);
    expect(isClassEventsDataSet(noSource)).toBe(false);
  });
});

describe("addModelEventRows", () => {
  it("uses the event id as the case id and marks the rows as model rows", () => {
    const ds = createClassEventsDataSet();
    addModelEventRows(ds, [modelRow("e1"), modelRow("e2")]);
    expect(ds.cases.map(c => c.__id__)).toEqual(["e1", "e2"]);
    expect(cell(ds, "e1", kSourceAttrName)).toBe("model");
    expect(cell(ds, "e1", "windowStart")).toBe(new Date(0).toISOString());
    expect(cell(ds, "e1", "modelId")).toBe("m1");
    expect(cell(ds, "e1", kRecordIdAttrName)).toBe("e1");
    expect(cell(ds, "e1", kKindAttrName)).toBe("");
  });
});

describe("applyLabelsToDataSet", () => {
  it("adds label rows keyed by label id", () => {
    const ds = createClassEventsDataSet();
    expect(applyLabelsToDataSet(ds, [label("a"), label("b", { modelEvent: { modelId: "m1", eventId: "e1" } })]))
      .toBe(true);
    expect(ds.cases.map(c => c.__id__)).toEqual(["a", "b"]);
    expect(cell(ds, "a", kSourceAttrName)).toBe("class");
    expect(cell(ds, "a", kKindAttrName)).toBe("is");
    expect(cell(ds, "a", kNotesAttrName)).toBe("n");
    expect(cell(ds, "a", "windowEnd")).toBe(new Date(2000).toISOString());
    expect(cell(ds, "a", "confidence")).toBe("");
    expect(cell(ds, "a", "modelLabel")).toBe("");
    expect(cell(ds, "a", kModelEventIdAttrName)).toBe("");
    expect(cell(ds, "b", kModelEventIdAttrName)).toBe("e1");
    expect(cell(ds, "a", kRecordIdAttrName)).toBe("a");
    expect(cell(ds, "b", kRecordIdAttrName)).toBe("b");
  });

  it("updates a changed row in place and returns false when nothing changed", () => {
    const ds = createClassEventsDataSet();
    applyLabelsToDataSet(ds, [label("a"), label("b")]);
    expect(applyLabelsToDataSet(ds, [label("a"), label("b")])).toBe(false);

    expect(applyLabelsToDataSet(ds, [label("a", { windowEnd: 3000, version: 2 }), label("b")])).toBe(true);
    expect(ds.cases.map(c => c.__id__)).toEqual(["a", "b"]);
    expect(cell(ds, "a", "windowEnd")).toBe(new Date(3000).toISOString());
    expect(cell(ds, "a", kLabelVersionAttrName)).toBe(2);
  });

  it("removes rows for labels that are gone or deleted and keeps every model row", () => {
    const ds = createClassEventsDataSet();
    addModelEventRows(ds, [modelRow("e1"), modelRow("e2")]);
    applyLabelsToDataSet(ds, [label("a"), label("b")]);
    expect(applyLabelsToDataSet(ds, [label("a")])).toBe(true);
    expect(ds.cases.map(c => c.__id__)).toEqual(["e1", "e2", "a"]);

    expect(applyLabelsToDataSet(ds, [label("a", { deletedAt: 5, deletedBy: "u", version: 2 })])).toBe(true);
    expect(ds.cases.map(c => c.__id__)).toEqual(["e1", "e2"]);
  });

  it("matches rows to labels by record id in a copy whose case ids are new", () => {
    const ds = createClassEventsDataSet();
    addModelEventRows(ds, [modelRow("e1")]);
    applyLabelsToDataSet(ds, [label("a"), label("b")]);
    const copy = copyOf(ds);
    const [modelCaseId, aCaseId] = copy.cases.map(c => c.__id__);
    expect(copy.cases.map(c => c.__id__)).not.toContain("a");
    expect(cell(copy, aCaseId, kRecordIdAttrName)).toBe("a");

    expect(applyLabelsToDataSet(copy, [label("a"), label("b")])).toBe(false);

    // "a" changes in place, keeping its case id; "b" is gone; "c" is new.
    expect(applyLabelsToDataSet(copy, [label("a", { windowEnd: 3000, version: 2 }), label("c")])).toBe(true);
    expect(copy.cases.map(c => c.__id__)).toEqual([modelCaseId, aCaseId, "c"]);
    expect(cell(copy, aCaseId, "windowEnd")).toBe(new Date(3000).toISOString());
    expect(cell(copy, aCaseId, kLabelVersionAttrName)).toBe(2);
  });

  it("matches rows to labels by case id in a dataset without the record id column", () => {
    const ds = createClassEventsDataSet();
    ds.removeAttribute(ds.attrFromName(kRecordIdAttrName)!.id);
    addModelEventRows(ds, [modelRow("e1")]);
    applyLabelsToDataSet(ds, [label("a"), label("b")]);
    expect(ds.cases.map(c => c.__id__)).toEqual(["e1", "a", "b"]);
    expect(applyLabelsToDataSet(ds, [label("a"), label("b")])).toBe(false);

    expect(applyLabelsToDataSet(ds, [label("a", { windowEnd: 3000, version: 2 })])).toBe(true);
    expect(ds.cases.map(c => c.__id__)).toEqual(["e1", "a"]);
    expect(cell(ds, "a", "windowEnd")).toBe(new Date(3000).toISOString());
  });
});

describe("getClassEventRecord", () => {
  it("reads a model row as the model event it was made from", () => {
    const ds = createClassEventsDataSet();
    addModelEventRows(ds, [modelRow("e1")]);
    expect(getClassEventRecord(ds, "e1")).toEqual({
      source: "model", modelId: "m1", eventId: "e1", eventType: "noise", windowStart: 0, windowEnd: 500
    });
  });

  it("reads a label row as its label, version and notes included", () => {
    const ds = createClassEventsDataSet();
    applyLabelsToDataSet(ds, [label("a", { version: 4, notes: "truck" })]);
    expect(getClassEventRecord(ds, "a")).toEqual({
      source: "class", labelId: "a", version: 4, eventType: "earthquake", windowStart: 1000, windowEnd: 2000,
      notes: "truck"
    });
  });

  it("reads the label id from the record id column in a copy with new case ids", () => {
    const copy = copyOf((() => {
      const ds = createClassEventsDataSet();
      applyLabelsToDataSet(ds, [label("a")]);
      return ds;
    })());
    expect(getClassEventRecord(copy, copy.cases[0].__id__)).toEqual(expect.objectContaining({ labelId: "a" }));
  });

  it("returns undefined for a row with no source", () => {
    const ds = DataSet.create();
    ["windowStart", "windowEnd", "eventType"].forEach(name => addAttributeToDataSet(ds, { name }));
    addCasesToDataSet(ds, [{ __id__: "x", windowStart: "2026-01-01T00:00:00Z", windowEnd: "2026-01-01T00:01:00Z",
      eventType: "Earthquake" }]);
    expect(getClassEventRecord(ds, "x")).toBeUndefined();
  });
});
