jest.mock("uplot", () => jest.fn().mockImplementation(() => ({
  setData: jest.fn(), setSize: jest.fn(), destroy: jest.fn()
})));

import { cloneDeep } from "lodash";
import { Instance } from "mobx-state-tree";
import { createDocumentModel } from "../../../models/document/document";
import { ProblemDocument } from "../../../models/document/document-types";
import { CDocument, TreeManager } from "../../../models/history/tree-manager";
import { expectEntryToBeComplete } from "../../../models/history/undo-store-test-utils";
import { PLACEHOLDER_MODEL_URL } from "../../../../shared/seismic/models/model-metadata";
import { WaveRunnerContentModelType } from "./wave-runner-content";
import {
  convertWaveRunnerTileSnapshot, getWaveRunnerTileVersion, kWaveRunnerStateVersion
} from "./wave-runner-conversion";
import fixture from "./fixtures/wave-runner-v1-history.json";
import "../../../models/shared/shared-data-set-registration";
import "../../shared-seismogram/shared-seismogram-registration";
import "../wave-runner-registration";

const kUrl = "https://models.example.com/v1/compact-v2/metadata.json";
const kModelAUrl = "https://models.example.com/v1/model-a/metadata.json";
const kModelBUrl = "https://models.example.com/v1/model-b/metadata.json";
const kTilePath = "/content/tileMap/t1";

const v1Tile = (content: Record<string, unknown> = {}) => ({
  id: "t1",
  content: { type: "WaveRunner", startDate: "2026-09-01", endDate: "2026-10-01", ...content }
});

describe("Wave Runner tile version", () => {
  it("reads content saved before the tile had a version as version 1", () => {
    expect(getWaveRunnerTileVersion(v1Tile())).toBe("1");
  });

  it("reads the saved version", () => {
    expect(getWaveRunnerTileVersion(v1Tile({ version: "2" }))).toBe("2");
  });
});

describe("convertWaveRunnerTileSnapshot", () => {
  it("turns a version 1 tile's selected model into a one-key map", () => {
    const tile = v1Tile({ selectedModelUrl: kUrl });
    const converted = convertWaveRunnerTileSnapshot(tile);

    expect(converted.content.version).toBe(kWaveRunnerStateVersion);
    expect(converted.content.selectedModelUrls).toEqual({ [kUrl]: true });
    expect("selectedModelUrl" in converted.content).toBe(false);
    // Everything else is carried over.
    expect(converted.id).toBe("t1");
    expect(converted.content.startDate).toBe("2026-09-01");
  });

  it("gives a version 1 tile with no model an empty map", () => {
    const converted = convertWaveRunnerTileSnapshot(v1Tile());
    expect(converted.content.version).toBe(kWaveRunnerStateVersion);
    expect(converted.content.selectedModelUrls).toEqual({});
  });

  it("does not modify the tile it is given", () => {
    const tile = v1Tile({ selectedModelUrl: kUrl });
    const before = JSON.stringify(tile);
    convertWaveRunnerTileSnapshot(tile);
    expect(JSON.stringify(tile)).toBe(before);
  });

  it("returns a current tile unchanged", () => {
    const tile = v1Tile({ version: "2", selectedModelUrls: { [kUrl]: true } });
    expect(convertWaveRunnerTileSnapshot(tile)).toBe(tile);
  });

  it("declines a version it does not know", () => {
    expect(convertWaveRunnerTileSnapshot(v1Tile({ version: "99" }))).toBeUndefined();
  });
});

describe("history playback across the version 1 to 2 conversion", () => {
  // A version 1 document with version 1 history, loaded and then edited. The edit records the
  // conversion entry and its own entry, so the history is: 2 old entries, conversion, edit.
  async function setupConvertedDocument() {
    const { content, entries } = cloneDeep(fixture);
    const document = createDocumentModel({ uid: "1", type: ProblemDocument, key: "doc1", content: content as any });
    const manager = document.treeManagerAPI as Instance<typeof TreeManager>;
    manager.setChangeDocument(CDocument.create({ history: entries as any }));
    manager.setNumHistoryEntriesApplied(entries.length);
    document.treeMonitor!.enableMonitoring();

    const tile = () => document.content!.tileMap.get("t1")!.content as WaveRunnerContentModelType;
    // The placeholder model's metadata is built in, so selecting it fetches nothing.
    tile().toggleModel(PLACEHOLDER_MODEL_URL);
    await expectEntryToBeComplete(manager, entries.length + 2);
    manager.setNumHistoryEntriesApplied(manager.document.history.length);
    return { manager, tile };
  }

  const selected = (tile: WaveRunnerContentModelType) => Array.from(tile.selectedModelUrls.keys()).sort();

  it("loads the version 1 tile with its model selected", async () => {
    const { manager, tile } = await setupConvertedDocument();
    expect(selected(tile())).toEqual([kModelBUrl, PLACEHOLDER_MODEL_URL].sort());
    expect(manager.document.history.some(entry => entry.isConversionEntry)).toBe(true);
  });

  it("plays back to the start and forward to the end", async () => {
    const { manager, tile } = await setupConvertedDocument();

    // [position, start date, selected models]. Position n is the state before entry n.
    const expected: Array<[number, string, string[]]> = [
      [3, "2026-09-01", [kModelBUrl]],                         // after the conversion entry
      [2, "2026-09-01", [kModelBUrl]],                         // before it: still model B
      [1, "2026-09-01", [kModelAUrl]],                         // before model B was chosen
      [0, "2026-08-01", [kModelAUrl]],                         // the start
      [4, "2026-09-01", [kModelBUrl, PLACEHOLDER_MODEL_URL]],  // the end
    ];
    for (const [position, startDate, urls] of expected) {
      await manager.goToHistoryEntryPosition(position);
      expect(manager.numHistoryEventsApplied).toBe(position);
      expect(tile().startDate).toBe(startDate);
      expect(selected(tile())).toEqual([...urls].sort());
    }
    expect(manager.historyPlaybackFailures).toEqual([]);
  });

  it("keeps each position's MST tile equal to its stored JSON converted", async () => {
    const { manager, tile } = await setupConvertedDocument();

    for (const position of [2, 1, 0, 1, 2, 3, 4]) {
      await manager.goToHistoryEntryPosition(position);
      const stored = manager.jsonHistoryCopy!.getJson(kTilePath);
      const converted = convertWaveRunnerTileSnapshot(cloneDeep(stored));
      expect(Object.keys(converted.content.selectedModelUrls).sort()).toEqual(selected(tile()));
      expect(converted.content.startDate).toBe(tile().startDate);
    }
    expect(manager.historyPlaybackFailures).toEqual([]);
  });
});
