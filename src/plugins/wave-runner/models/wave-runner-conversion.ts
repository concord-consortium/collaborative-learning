// Plain functions on JSON, with no MST or store imports: document load and history playback call
// them outside MST. See docs/tile-schema-changes.md.

/**
 * Version 1 (no `version` property) held one model in `selectedModelUrl`.
 * Version 2 holds any number in `selectedModelUrls`, a map from metadata URL to `true`.
 */
export const kWaveRunnerStateVersion = "2";

export function getWaveRunnerTileVersion(tile: any): string {
  return tile?.content?.version ?? "1";
}

export function convertWaveRunnerTileSnapshot(tile: any) {
  if (!tile?.content) return tile;

  const version = getWaveRunnerTileVersion(tile);
  if (version === kWaveRunnerStateVersion) return tile;

  if (version !== "1") return undefined;

  const { selectedModelUrl, ...others } = tile.content;
  return {
    ...tile,
    content: {
      ...others,
      version: kWaveRunnerStateVersion,
      selectedModelUrls: selectedModelUrl ? { [selectedModelUrl]: true } : {}
    }
  };
}
