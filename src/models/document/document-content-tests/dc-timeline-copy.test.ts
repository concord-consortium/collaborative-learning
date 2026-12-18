// The Timeline registers views that load uPlot, which needs a canvas jsdom doesn't have.
jest.mock("uplot", () => jest.fn());

import { registerTileTypes } from "../../../register-tile-types";
import { specAppConfig } from "../../stores/spec-app-config";
import { createDocumentModelWithEnv } from "../document";
import { ProblemDocument } from "../document-types";
import { TimelineContentModelType } from "../../../plugins/timeline/models/timeline-content";
import { addStudentEvent } from "../../../plugins/shared-seismogram/events-table";
import "../../shared/shared-data-set-registration";

// The copy paths log copy events, which need a Logger context these model tests don't set up.
jest.mock("../../tiles/log/log-tile-copy-event", () => ({
  logTileCopyEvent: () => undefined
}));
jest.mock("../../tiles/log/log-tile-document-event", () => ({
  logTileDocumentEvent: (_event: any, _params: any, runBeforeContainerLogging?: () => void) => {
    runBeforeContainerLogging?.();
  }
}));
jest.mock("../log-document-event", () => ({
  logDocumentEvent: () => undefined
}));

describe("DocumentContentModel -- copying a Timeline tile --", () => {
  beforeAll(() => registerTileTypes(["Timeline"]));

  it("gives the copy its own events table, holding the student's events", () => {
    const document = createDocumentModelWithEnv(specAppConfig(), {
      type: ProblemDocument, uid: "1", key: "test", createdAt: 1, content: {}, visibility: "public"
    });
    const content = document.content!;
    const sourceId = document.addTile("timeline")!.tileId;
    const source = content.getTile(sourceId)!.content as TimelineContentModelType;
    const events = source.getOrCreateEventsDataSet()!;
    expect(events.providerId).toBe(sourceId);
    addStudentEvent(events.dataSet, {
      windowStartMs: Date.UTC(2026, 1, 1, 0, 0, 0), windowEndMs: Date.UTC(2026, 1, 1, 0, 1, 30),
      eventType: "Noise", createdBy: "uid", createdAtMs: 0
    });

    content.duplicateTiles(content.getDragTileItems([sourceId]));

    const [copyId] = content.getTilesOfType("Timeline").filter(id => id !== sourceId);
    const copy = content.getTile(copyId)!.content as TimelineContentModelType;
    expect(copy.sharedDataSet).toBeDefined();
    expect(copy.sharedDataSet).not.toBe(events);
    expect(copy.events.map(e => [e.eventType, e.source])).toEqual([["Noise", "student"]]);
    expect(copy.sharedDataSet!.providerId).toBe(copyId);
  });
});
