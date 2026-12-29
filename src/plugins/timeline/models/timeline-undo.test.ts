import { DateTime } from "luxon";
import { Instance } from "mobx-state-tree";
import { createDocumentModel } from "../../../models/document/document";
import { ProblemDocument } from "../../../models/document/document-types";
import { TreeManager } from "../../../models/history/tree-manager";
import { expectEntryToBeComplete } from "../../../models/history/undo-store-test-utils";
import { addCasesToDataSet } from "../../../models/data/data-set";
import { addEventNumberColumn, kEventNumberAttrName } from "../../shared-seismogram/event-number-column";
import { isEventDeleted } from "../../shared-seismogram/events-table";
import { TimelineContentModelType } from "./timeline-content";

import "../../../models/shared/shared-data-set-registration";
import "../timeline-registration";

// The tile's component draws its graph with uPlot, which needs browser APIs jsdom lacks
jest.mock("../components/timeline-tile", () => ({ TimelineComponent: () => null }));

jest.mock("../../../models/document/log-document-event", () => ({
  logDocumentEvent: jest.fn()
}));

describe("Timeline view preview history", () => {
  const day = (n: number) => DateTime.fromISO("2026-02-01T00:00:00.000Z").plus({ hours: n * 24 });

  it("undoes a previewed gesture, and the fields it saved, in a single step", async () => {
    const document = createDocumentModel({
      type: ProblemDocument, uid: "1", key: "test", createdAt: 1, content: {}, visibility: "public"
    });
    const tileId = document.addTile("Timeline")!.tileId;
    const content = document.content!.getTile(tileId)!.content as TimelineContentModelType;
    content.setViewRange(day(1), day(2));
    document.treeMonitor!.enableMonitoring();
    const manager = document.treeManagerAPI as Instance<typeof TreeManager>;

    content.beginViewPreview();
    content.setViewRange(day(1.5), day(2.5));
    content.setViewRange(day(2), day(3));
    content.endViewPreview();
    await expectEntryToBeComplete(manager, 1);
    expect(content.viewStartTimeISO).toBe(day(2).toISO());
    expect(content.viewEndTimeISO).toBe(day(3).toISO());

    document.undoLastAction();
    await expectEntryToBeComplete(manager, 2);
    expect(content.viewStartTimeISO).toBe(day(1).toISO());
    expect(content.viewEndTimeISO).toBe(day(2).toISO());
  });
});

describe("Timeline event deletion history", () => {
  it("undoes a delete, flag, numbering and selection together, in one step, and redoes it", async () => {
    const document = createDocumentModel({
      type: ProblemDocument, uid: "1", key: "test", createdAt: 1, content: {}, visibility: "public"
    });
    const tileId = document.addTile("Timeline")!.tileId;
    const content = document.content!.getTile(tileId)!.content as TimelineContentModelType;
    const dataSet = content.getOrCreateEventsDataSet()!.dataSet;
    addCasesToDataSet(dataSet, [
      { eventType: "Earthquake", windowStart: "2026-02-01T01:00:00.000Z", windowEnd: "2026-02-01T01:01:00.000Z" },
      { eventType: "Noise", windowStart: "2026-02-01T02:00:00.000Z", windowEnd: "2026-02-01T02:01:00.000Z" }
    ]);
    addEventNumberColumn(dataSet);
    const numberAttr = dataSet.attrFromName(kEventNumberAttrName)!;
    const originalFormula = numberAttr.formula.display;
    content.setViewRange(DateTime.fromISO("2026-02-01T00:00:00.000Z"), DateTime.fromISO("2026-02-02T00:00:00.000Z"));
    content.selectEvent(0);
    document.treeMonitor!.enableMonitoring();
    const manager = document.treeManagerAPI as Instance<typeof TreeManager>;
    const firstId = dataSet.cases[0].__id__;

    content.deleteSelectedEvent([]);
    await expectEntryToBeComplete(manager, 1);
    expect(isEventDeleted(dataSet, firstId)).toBe(true);
    expect(content.events).toHaveLength(1);
    expect(numberAttr.formula.display).toContain("isMissing(deletedAt)");

    document.undoLastAction();
    await expectEntryToBeComplete(manager, 2);
    expect(isEventDeleted(dataSet, firstId)).toBe(false);
    expect(content.events).toHaveLength(2);
    expect(content.selectedEventIndex).toBe(0);
    expect(content.pickedEvent?.caseId).toBe(firstId);
    expect(numberAttr.formula.display).toBe(originalFormula);

    document.redoLastAction();
    await expectEntryToBeComplete(manager, 2);
    expect(isEventDeleted(dataSet, firstId)).toBe(true);
    expect(content.pickedEvent).toBeUndefined();
    expect(numberAttr.formula.display).toContain("isMissing(deletedAt)");
  });
});
