import {
  convertWaveRunnerTileSnapshot, getWaveRunnerTileVersion, kWaveRunnerStateVersion
} from "./wave-runner-conversion";

const kUrl = "https://models.example.com/v1/compact-v2/metadata.json";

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
