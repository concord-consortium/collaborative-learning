import { getSnapshot } from "mobx-state-tree";
import { addAttributeToDataSet, addCasesToDataSet, DataSet, IDataSet } from "../../models/data/data-set";
import { evaluateFormulas } from "../../models/formula/formula-test-harness";
import { SharedDataSet } from "../../models/shared/shared-data-set";
import { addEventNumberColumn, kEventNumberAttrName } from "./event-number-column";
import { addStudentEvent, deleteEvent } from "./events-table";

interface TestEvent { windowStart: string; windowEnd?: string; eventType?: string }

/** A shared dataset shaped like the Wave Runner's, numbered and evaluated as a document would be. */
function eventsDataSet(events: TestEvent[]) {
  const sharedDataSet = SharedDataSet.create();
  const dataSet: IDataSet = sharedDataSet.dataSet;
  ["eventType", "windowStart", "windowEnd", "confidence", "modelLabel"]
    .forEach(name => addAttributeToDataSet(dataSet, { name }));
  addCasesToDataSet(dataSet, events.map(evt => ({
    eventType: evt.eventType ?? "Earthquake",
    windowStart: evt.windowStart,
    windowEnd: evt.windowEnd ?? "2026-02-01T23:59:00.000Z"
  })));
  addEventNumberColumn(dataSet);
  evaluateFormulas(sharedDataSet);
  return dataSet;
}

/** An hour of the test day, as the Wave Runner writes it. */
const at = (hour: number, minute = 0) =>
  `2026-02-01T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`;

/** The event numbers, read back in the dataset's own case order. */
function numbers(dataSet: IDataSet) {
  const attr = dataSet.attrFromName(kEventNumberAttrName)!;
  return dataSet.cases.map(c => dataSet.getStrValue(c.__id__, attr.id));
}

describe("addEventNumberColumn", () => {
  it("adds the column first, so a linked table leads with it", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }]);
    expect(dataSet.attributes[0].name).toBe(kEventNumberAttrName);
  });

  // The formula is how the numbers stay right, not something the student wrote. Without this the
  // table grows an expression row across every column reading "= rank(windowStart, ...)".
  it("hides the column's formula, so a table shows it as ordinary data", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }]);
    expect(dataSet.attrFromName(kEventNumberAttrName)!.formulaHidden).toBe(true);
  });

  // It is saved with the document: reopening one must not bring the expression row back.
  it("keeps the formula hidden through a snapshot, and hides no other", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }]);

    const reloaded = DataSet.create(getSnapshot(dataSet));

    expect(reloaded.attrFromName(kEventNumberAttrName)!.formulaHidden).toBe(true);
    expect(reloaded.attrFromName("windowStart")!.formulaHidden).toBeUndefined();
  });

  it("leaves an existing column alone rather than adding a second or resetting its formula", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }]);
    dataSet.attrFromName(kEventNumberAttrName)!.setFormula("rank(windowEnd)");

    addEventNumberColumn(dataSet);

    expect(dataSet.attributes.filter(a => a.name === kEventNumberAttrName)).toHaveLength(1);
    expect(dataSet.attrFromName(kEventNumberAttrName)!.formula.display).toBe("rank(windowEnd)");
  });
});

describe("the Event Number column", () => {
  it("numbers by time order, not the order the events were recorded", () => {
    expect(numbers(eventsDataSet([{ windowStart: at(5) }, { windowStart: at(1) }, { windowStart: at(3) }])))
      .toEqual(["3", "1", "2"]);
  });

  // The Timeline requires a valid start, a valid end and a type. A case it skips must not take a
  // number, or every event the student can see after it would be numbered one too high.
  it.each([
    ["no event type", { windowStart: at(0, 30), eventType: "" }],
    ["a blank windowEnd", { windowStart: at(0, 30), windowEnd: "" }],
    ["an unparseable windowEnd", { windowStart: at(0, 30), windowEnd: "lunchtime" }],
    ["an unparseable windowStart", { windowStart: "sometime", windowEnd: at(1) }],
    // A number is not a time, though rank() alone would happily sort it.
    ["a numeric windowStart", { windowStart: "3", windowEnd: at(1) }]
  ])("gives no number to an event the Timeline skips for %s", (_label, skipped: TestEvent) => {
    expect(numbers(eventsDataSet([{ windowStart: at(2) }, skipped]))).toEqual(["1", ""]);
  });

  it("numbers a tied pair consecutively in case order, as the Timeline does", () => {
    expect(numbers(eventsDataSet([{ windowStart: at(3) }, { windowStart: at(3) }, { windowStart: at(1) }])))
      .toEqual(["2", "3", "1"]);
  });

  it("closes the gap when a linked table deletes an earlier event", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }, { windowStart: at(3) }, { windowStart: at(5) }]);
    dataSet.removeCases([dataSet.cases[0].__id__]);
    expect(numbers(dataSet)).toEqual(["1", "2"]);
  });

  it("renumbers when a linked table re-times an event past another", () => {
    const dataSet = eventsDataSet([{ windowStart: at(5) }, { windowStart: at(3) }]);
    const startAttrId = dataSet.attrFromName("windowStart")!.id;
    dataSet.setCanonicalCaseValues([{ __id__: dataSet.cases[0].__id__, [startAttrId]: at(2) }]);
    expect(numbers(dataSet)).toEqual(["1", "2"]);
  });

  // The Data Card writes straight to the dataset, bypassing every guard a tile could put up.
  it("recomputes a number written over it from outside", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }, { windowStart: at(3) }]);
    const numberAttrId = dataSet.attrFromName(kEventNumberAttrName)!.id;
    dataSet.setCanonicalCaseValues([{ __id__: dataSet.cases[0].__id__, [numberAttrId]: 99 }]);
    expect(numbers(dataSet)).toEqual(["1", "2"]);
  });

  // The Timeline numbers only the events it draws, and it draws no deleted one.
  it("leaves a deleted event unnumbered and closes up the numbers after it", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }, { windowStart: at(2) }, { windowStart: at(3) }]);
    deleteEvent(dataSet, dataSet.cases[1].__id__, Date.UTC(2026, 11, 24));
    expect(numbers(dataSet)).toEqual(["1", "", "2"]);
  });

  it("skips deleted events when it numbers a table that already has some", () => {
    const sharedDataSet = SharedDataSet.create();
    const dataSet: IDataSet = sharedDataSet.dataSet;
    ["eventType", "windowStart", "windowEnd", "deletedAt"].forEach(name => addAttributeToDataSet(dataSet, { name }));
    addCasesToDataSet(dataSet, [
      { eventType: "Earthquake", windowStart: at(1), windowEnd: at(1, 30), deletedAt: "2026-12-24T00:00:00.000Z" },
      { eventType: "Noise", windowStart: at(2), windowEnd: at(2, 30), deletedAt: "" }
    ]);
    addEventNumberColumn(dataSet);
    evaluateFormulas(sharedDataSet);
    expect(numbers(dataSet)).toEqual(["", "1"]);
  });

  it("skips deleted events when a linked Table added the deletedAt column before any delete", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }, { windowStart: at(2) }]);
    addAttributeToDataSet(dataSet, { name: "deletedAt" });
    deleteEvent(dataSet, dataSet.cases[0].__id__, Date.UTC(2026, 11, 24));
    expect(numbers(dataSet)).toEqual(["", "1"]);
  });

  // A row added once the column exists has no deletedAt value at all, not an empty one.
  it("numbers an event added after a delete", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }, { windowStart: at(3) }]);
    deleteEvent(dataSet, dataSet.cases[0].__id__, Date.UTC(2026, 11, 24));
    addStudentEvent(dataSet, {
      windowStartMs: Date.parse(at(2)), windowEndMs: Date.parse(at(2, 30)), eventType: "Noise", createdAtMs: 0
    });
    expect(numbers(dataSet)).toEqual(["", "2", "1"]);
  });

  it("follows a column renamed after a delete", () => {
    const dataSet = eventsDataSet([{ windowStart: at(3) }, { windowStart: at(1) }, { windowStart: at(2) }]);
    deleteEvent(dataSet, dataSet.cases[2].__id__, Date.UTC(2026, 11, 24));
    dataSet.setAttributeName(dataSet.attrFromName("windowStart")!.id, "start");
    expect(dataSet.attrFromName(kEventNumberAttrName)!.formula.display).toContain("rank(start,");
    expect(numbers(dataSet)).toEqual(["2", "1", ""]);
  });

  it("leaves a formula someone has changed alone when the first event is deleted", () => {
    const dataSet = eventsDataSet([{ windowStart: at(1) }]);
    dataSet.attrFromName(kEventNumberAttrName)!.setFormula("rank(windowEnd)");
    deleteEvent(dataSet, dataSet.cases[0].__id__, Date.UTC(2026, 11, 24));
    expect(dataSet.attrFromName(kEventNumberAttrName)!.formula.display).toBe("rank(windowEnd)");
  });
});
