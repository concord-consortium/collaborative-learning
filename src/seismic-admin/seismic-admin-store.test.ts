import { FINEST_LEVEL } from "../../shared/seismic/envelopes/envelope-config";
import { coverageKey, SeismicAdminStore } from "./seismic-admin-store";
import { saveFilters } from "./utils/admin-persistence";
import { dayIndex, dayRange, SECONDS_PER_DAY, utcDay } from "../../shared/seismic/seismic-day";
import { getTileIndicesForViewport } from "../../shared/seismic/envelopes/tile-addressing";
import { getStationChannelPrefix } from "../../shared/seismic/station-addressing";
import { makeTileUploads } from "../models/stores/seismic/seismic-coverage-test-fakes";

/** A cache holding files for the given days, all written at `writtenAt`: by default, long after the days ended. */
function fakeCache(cached: number[] = [], writtenAt = utcDay(2026, 6, 1)) {
  return {
    listStations: jest.fn(async () => [{ network: "AK", station: "K204", channel: "HNZ" }]),
    dayWrittenAt: jest.fn(async (_station: unknown, day: number) => cached.includes(day) ? writtenAt : null),
    stationRawBytes: jest.fn(async () => 1234),
    deleteDaysInRange: jest.fn(async () => {}),
  };
}

// Tiles spanning far beyond any range these tests use -> every day classifies as covered.
const allTiles = () =>
  makeTileUploads(getTileIndicesForViewport(utcDay(2025, 12, 1), utcDay(2026, 3, 1), FINEST_LEVEL));

beforeEach(() => window.localStorage.clear());

it("loads stations from OPFS and computes per-station stats for the range", async () => {
  const d30 = dayIndex(utcDay(2026, 1, 30));
  const store = new SeismicAdminStore({ cache: fakeCache([d30]) as any });
  store.setRange("2026-01-30", "2026-02-01");   // 3 days: 30, 31, 1
  await store.refresh();
  const key = [...store.stations.keys()][0];
  expect(store.statsFor(key).cachedDays?.has(d30)).toBe(true);
  expect(store.statsFor(key).bytes).toBe(1234);
  expect(store.statsFor(key).missingCount).toBe(2);
});

it("counts a day as missing when its file was written less than a week after the day ended", async () => {
  const d30 = dayIndex(utcDay(2026, 1, 30));
  // Jan 30 ends at the start of Jan 31, so a file of it is settled from the start of Feb 7.
  const store = new SeismicAdminStore({ cache: fakeCache([d30], utcDay(2026, 2, 7) - 1) as any });
  store.setRange("2026-01-30", "2026-02-01");   // 3 days: 30, 31, 1
  await store.refresh();
  const key = [...store.stations.keys()][0];
  expect(store.statsFor(key).cachedDays?.has(d30)).toBe(true);
  expect(store.statsFor(key).missingCount).toBe(3);
  // The total for all selected stations counts the file too.
  expect(store.allStats).toMatchObject({ cachedCount: 1, missingCount: 3 });
});

it("deletes a station's days in range via the cache", async () => {
  const cache = fakeCache([dayIndex(utcDay(2026, 1, 30))]);
  const store = new SeismicAdminStore({ cache: cache as any });
  store.setRange("2026-01-30", "2026-02-02");
  await store.refresh();
  await store.deleteRaw([...store.stations.keys()][0]);
  expect(cache.deleteDaysInRange).toHaveBeenCalled();
});

it("downloads selected stations sequentially", async () => {
  const runner = jest.fn(async () => {});
  const stations = [{ network: "AK", station: "K204", location: "", channel: "HNZ", label: "x" }];
  const store = new SeismicAdminStore({ cache: fakeCache() as any, stations, downloadStation: runner });
  store.setRange("2026-01-30", "2026-02-02");
  await store.refresh();
  await store.downloadAllSelected();
  expect(runner).toHaveBeenCalledTimes(1);
});

describe("download feedback", () => {
  const stations = [{ network: "AK", station: "RC01", location: "", channel: "BHZ", label: "Rabbit Creek" }];

  it("reports day progress for a single station, then completion", async () => {
    const seen: string[] = [];
    const downloadStation = jest.fn(async (_s: any, _a: number, _b: number, onProgress?: any) => {
      onProgress?.({ completed: 0, total: 3 });
      seen.push(store.feedback);
      onProgress?.({ completed: 2, total: 3 });
      seen.push(store.feedback);
    });
    const store = new SeismicAdminStore({ cache: fakeCache() as any, stations, downloadStation });
    await store.refresh();

    await store.downloadStation([...store.stations.keys()].find(k => k.includes("RC01"))!);
    expect(seen).toEqual([
      "Downloading day 0 of 3 for Rabbit Creek",
      "Downloading day 2 of 3 for Rabbit Creek",
    ]);
    expect(store.feedback).toBe("Finished downloading data for Rabbit Creek.");
  });

  it("prefixes each station's progress when downloading all selected", async () => {
    const seen: string[] = [];
    const downloadStation = jest.fn(async (_s: any, _a: number, _b: number, onProgress?: any) => {
      onProgress?.({ completed: 1, total: 2 });
      seen.push(store.feedback);
    });
    const store = new SeismicAdminStore({ cache: fakeCache() as any, stations, downloadStation });
    await store.refresh();

    await store.downloadAllSelected();
    // K204 (from OPFS) and RC01 (from the catalog) are both selected.
    expect(seen).toEqual([
      "Station 1 of 2 — Downloading day 1 of 2 for AK K204 HNZ",
      "Station 2 of 2 — Downloading day 1 of 2 for Rabbit Creek",
    ]);
    expect(store.feedback).toBe("Finished downloading data for 2 stations.");
  });

  it("is idle before any download", () => {
    const store = new SeismicAdminStore({ cache: fakeCache() as any });
    expect(store.feedback).toBe("");
  });
});

describe("live stats updates", () => {
  const d30 = dayIndex(utcDay(2026, 1, 30));

  /** Snapshot the mutable stats entry, since it's updated in place. */
  const snapshot = (store: SeismicAdminStore, key: string) => {
    const s = store.statsFor(key);
    return { days: s.cachedDays?.size, bytes: s.bytes, missing: s.missingCount };
  };

  it("folds each downloaded day into the station's stats as it lands", async () => {
    const seen: any[] = [];
    let key = "";
    const downloadStation = jest.fn(async (_s: any, _a: number, _b: number, onProgress?: any) => {
      onProgress?.({ completed: 1, total: 3, day: d30, bytes: 500 });
      seen.push(snapshot(store, key));
      // A repeated day must not double-count bytes or drive missingCount negative.
      onProgress?.({ completed: 1, total: 3, day: d30, bytes: 500 });
      seen.push(snapshot(store, key));
    });
    const store = new SeismicAdminStore({ cache: fakeCache() as any, downloadStation });
    store.setRange("2026-01-30", "2026-02-01");   // 3 days, none cached
    await store.refresh();
    key = [...store.stations.keys()][0];

    await store.downloadStation(key);
    // starts at 0 cached / 1234 bytes / 3 missing, then the one day lands
    expect(seen[0]).toEqual({ days: 1, bytes: 1734, missing: 2 });
    expect(seen[1]).toEqual({ days: 1, bytes: 1734, missing: 2 });
  });

  it("ignores a day for a station with no stats loaded", () => {
    const store = new SeismicAdminStore({ cache: fakeCache() as any });
    expect(() => store.markDayCached("AK_NONE/BHZ", d30, 500)).not.toThrow();
  });
});

describe("persisted filters", () => {
  it("restores the saved range and selection", async () => {
    saveFilters({ startDate: "2026-01-30", endDate: "2026-02-02", selectedStations: [] });
    const store = new SeismicAdminStore({ cache: fakeCache() as any });
    expect(store.startDate).toBe("2026-01-30");
    expect(store.endDate).toBe("2026-02-02");

    // An explicitly-empty saved selection must survive refresh's select-all default.
    await store.refresh();
    expect(store.selectedStations.size).toBe(0);
  });

  it("selects every station when nothing was ever saved", async () => {
    const store = new SeismicAdminStore({ cache: fakeCache() as any });
    await store.refresh();
    expect(store.selectedStations.size).toBe(1);
  });

  it("drops a saved station that no longer exists", async () => {
    saveFilters({ selectedStations: ["AK_GONE_BHZ"] });
    const store = new SeismicAdminStore({ cache: fakeCache() as any });
    await store.refresh();
    expect(store.selectedStations.size).toBe(0);
  });

  it("persists the range and selection as they change", async () => {
    const store = new SeismicAdminStore({ cache: fakeCache() as any });
    await store.refresh();
    const key = [...store.stations.keys()][0];
    store.setRange("2026-01-30", "2026-02-02");
    store.toggleStation(key);

    // A fresh store reads back what the first one wrote.
    const reloaded = new SeismicAdminStore({ cache: fakeCache() as any });
    expect(reloaded.startDate).toBe("2026-01-30");
    expect(reloaded.selectedStations.has(key)).toBe(false);
  });
});

describe("model selection", () => {
  const twoModels = [
    { label: "Compact", metadataUrl: "https://x/compact.json" },
    { label: "Large", metadataUrl: "https://x/large.json" },
  ];

  it("selects all models by default and toggles/persists selection", () => {
    const store = new SeismicAdminStore({ cache: fakeCache() as any, models: twoModels });
    expect([...store.selectedModels]).toEqual(twoModels.map(m => m.metadataUrl));
    expect(store.selectedModelList).toEqual(twoModels);

    store.toggleModel(twoModels[0].metadataUrl);
    expect(store.selectedModels.has(twoModels[0].metadataUrl)).toBe(false);
    expect(store.selectedModelList).toEqual([twoModels[1]]);

    // A fresh store reads back what the first one wrote.
    const reloaded = new SeismicAdminStore({ cache: fakeCache() as any, models: twoModels });
    expect([...reloaded.selectedModels]).toEqual([twoModels[1].metadataUrl]);

    // Toggling back on persists too.
    store.toggleModel(twoModels[0].metadataUrl);
    expect(store.selectedModels.has(twoModels[0].metadataUrl)).toBe(true);
  });

  it("restores a saved model selection, pruning unknown urls, without re-selecting all", () => {
    saveFilters({ selectedModels: [twoModels[0].metadataUrl, "https://x/gone.json"] });
    const store = new SeismicAdminStore({ cache: fakeCache() as any, models: twoModels });
    expect([...store.selectedModels]).toEqual([twoModels[0].metadataUrl]);
  });

  it("keeps an explicitly-empty saved model selection empty", () => {
    saveFilters({ selectedModels: [] });
    const store = new SeismicAdminStore({ cache: fakeCache() as any, models: twoModels });
    expect(store.selectedModels.size).toBe(0);
  });

  it("ensureModelMetadata fetches once per url, caches, and records errors", async () => {
    const metadata = { id: "compact-v1" } as any;
    const fetchMetadata = jest.fn().mockResolvedValueOnce(metadata);
    const store = new SeismicAdminStore({ cache: fakeCache() as any, models: twoModels, fetchMetadata });

    // The observable map wraps stored objects, so compare by value; the call
    // count below is what proves the second read came from the cache.
    expect(await store.ensureModelMetadata(twoModels[0].metadataUrl)).toEqual(metadata);
    expect(await store.ensureModelMetadata(twoModels[0].metadataUrl)).toEqual(metadata);
    expect(fetchMetadata).toHaveBeenCalledTimes(1);

    fetchMetadata.mockRejectedValueOnce(new Error("nope"));
    expect(await store.ensureModelMetadata(twoModels[1].metadataUrl)).toBeUndefined();
    // The error is cached: no re-fetch on the second ask.
    expect(await store.ensureModelMetadata(twoModels[1].metadataUrl)).toBeUndefined();
    expect(fetchMetadata).toHaveBeenCalledTimes(2);
  });

  it("refresh clears cached metadata errors so they retry, keeping successes cached", async () => {
    const metadata = { id: "compact-v1" } as any;
    const fetchMetadata = jest.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(metadata);
    const store = new SeismicAdminStore({ cache: fakeCache() as any, models: twoModels, fetchMetadata });

    // A transient failure is cached as an error...
    expect(await store.ensureModelMetadata(twoModels[0].metadataUrl)).toBeUndefined();
    // ...until the next refresh, which becomes the retry path.
    await store.refresh();
    expect(await store.ensureModelMetadata(twoModels[0].metadataUrl)).toEqual(metadata);
    expect(fetchMetadata).toHaveBeenCalledTimes(2);

    // A successful entry stays cached across refresh: no third fetch.
    await store.refresh();
    expect(await store.ensureModelMetadata(twoModels[0].metadataUrl)).toEqual(metadata);
    expect(fetchMetadata).toHaveBeenCalledTimes(2);
  });
});

describe("coverage stats", () => {
  const rc01 = { network: "AK", station: "RC01", location: "", channel: "BHZ", label: "Rabbit Creek" };
  const rc02 = { network: "AK", station: "RC02", location: "", channel: "BHZ", label: "Rabbit Creek 2" };
  const model = { label: "Compact", metadataUrl: "https://x/compact.json" };
  const metadata = { id: "compact-v1" } as any;
  const rc01Key = getStationChannelPrefix(rc01);
  const rc02Key = getStationChannelPrefix(rc02);
  const day0 = utcDay(2026, 1, 1)!;

  /** A cache with no OPFS stations, so the store's stations come only from deps. */
  const emptyCache = () => ({
    listStations: jest.fn(async () => []),
    dayWrittenAt: jest.fn(async () => null),
    stationRawBytes: jest.fn(async () => 0),
    deleteDaysInRange: jest.fn(async () => {}),
  });

  function makeCoverageStore(overrides: any = {}) {
    const eventService = {
      getUncoveredRanges: jest.fn(async (_s: any, _m: string, _r: any, _nowSec?: number) =>
        [] as Array<{ start: number; end: number }>),
      loadEvents: jest.fn(async (_s: any, _m: string, _r: any, _nowSec?: number) => [] as any[]),
    };
    const fetchMetadata = jest.fn(async () => metadata);
    const store = new SeismicAdminStore({
      cache: emptyCache() as any, stations: [rc01], models: [model],
      fetchMetadata, eventService,
      listEnvelopeTiles: jest.fn(async () => allTiles()),
      ...overrides,
    });
    return { store, eventService, fetchMetadata };
  }

  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  it("loadCoverageStats stores loaded dayStates and eventCount under stationKey|modelUrl", async () => {
    const { store, eventService } = makeCoverageStore();
    eventService.loadEvents.mockResolvedValue([{ windowStart: 1 }, { windowStart: 2 }] as any);
    store.setAuthReady();
    store.setRange("2026-01-01", "2026-01-03");
    await store.loadCoverageStats(rc01, model.metadataUrl);

    const stats = store.modelCoverage.get(coverageKey(rc01Key, model.metadataUrl));
    expect(stats?.state).toBe("loaded");
    expect(stats?.eventCount).toBe(2);
    expect(stats?.dayStates?.size).toBe(3);
    expect([...stats!.dayStates!.values()]).toEqual(["covered", "covered", "covered"]);
  });

  it("passes the endDate-inclusive range to the event service", async () => {
    const { store, eventService } = makeCoverageStore();
    store.setAuthReady();
    store.setRange("2026-01-01", "2026-01-03");
    await store.loadCoverageStats(rc01, model.metadataUrl);

    // endDate is inclusive: the range extends through the end of Jan 3 UTC.
    const range = { start: utcDay(2026, 1, 1), end: utcDay(2026, 1, 4) };
    // Both are given the same time.
    const nowSec = eventService.getUncoveredRanges.mock.calls[0][3];
    expect(nowSec).toEqual(expect.any(Number));
    expect(eventService.getUncoveredRanges).toHaveBeenCalledWith(rc01, "compact-v1", range, nowSec);
    expect(eventService.loadEvents).toHaveBeenCalledWith(rc01, "compact-v1", range, nowSec);
  });

  it("records an error state when the event service rejects", async () => {
    const { store, eventService } = makeCoverageStore();
    eventService.getUncoveredRanges.mockRejectedValue(new Error("offline"));
    store.setAuthReady();
    await store.loadCoverageStats(rc01, model.metadataUrl);

    expect(store.modelCoverage.get(coverageKey(rc01Key, model.metadataUrl))).toEqual({ state: "error" });
  });

  it("records an error state when metadata fails to load", async () => {
    const { store, eventService, fetchMetadata } = makeCoverageStore();
    fetchMetadata.mockRejectedValue(new Error("nope"));
    store.setAuthReady();
    await store.loadCoverageStats(rc01, model.metadataUrl);

    expect(store.modelCoverage.get(coverageKey(rc01Key, model.metadataUrl))).toEqual({ state: "error" });
    expect(eventService.getUncoveredRanges).not.toHaveBeenCalled();
  });

  it("does nothing before authReady", async () => {
    const { store, eventService } = makeCoverageStore();
    await store.loadCoverageStats(rc01, model.metadataUrl);

    expect(store.modelCoverage.size).toBe(0);
    expect(eventService.getUncoveredRanges).not.toHaveBeenCalled();
  });

  it("setAuthReady triggers a coverage load for selected station × model pairs", async () => {
    const { store, eventService } = makeCoverageStore({ stations: [rc01, rc02] });
    await store.refresh();
    expect(store.selectedStations.size).toBe(2);

    store.setAuthReady();
    await flush();
    expect(eventService.getUncoveredRanges).toHaveBeenCalledTimes(2);
    expect(store.modelCoverage.get(coverageKey(rc01Key, model.metadataUrl))?.state).toBe("loaded");
    expect(store.modelCoverage.get(coverageKey(rc02Key, model.metadataUrl))?.state).toBe("loaded");

    // Becoming un-ready must not trigger another load.
    eventService.getUncoveredRanges.mockClear();
    store.setAuthReady(false);
    await flush();
    expect(eventService.getUncoveredRanges).not.toHaveBeenCalled();
  });

  it("coverageFor returns pending for unknown keys", () => {
    const { store } = makeCoverageStore();
    expect(store.coverageFor("AK_NONE/BHZ", model.metadataUrl)).toEqual({ state: "pending" });
  });

  describe("isFullyCovered", () => {
    it("is true when every selected pair is loaded with all days covered", async () => {
      const { store } = makeCoverageStore();
      store.setRange("2026-01-01", "2026-01-03");
      await store.refresh();
      store.setAuthReady();
      await flush();
      expect(store.isFullyCovered()).toBe(true);
      expect(store.isFullyCovered(rc01Key)).toBe(true);
    });

    it("is false when any pair is partial, pending, or error", async () => {
      // partial: a sub-day gap
      const partial = makeCoverageStore();
      partial.eventService.getUncoveredRanges.mockResolvedValue([{ start: day0 + 600, end: day0 + 1200 }]);
      partial.store.setRange("2026-01-01", "2026-01-03");
      await partial.store.refresh();
      partial.store.setAuthReady();
      await flush();
      expect(partial.store.isFullyCovered()).toBe(false);

      // pending: authReady but nothing loaded yet
      const pending = makeCoverageStore();
      await pending.store.refresh();
      expect(pending.store.isFullyCovered()).toBe(false);

      // error: the event service rejects
      const errored = makeCoverageStore();
      errored.eventService.getUncoveredRanges.mockRejectedValue(new Error("offline"));
      await errored.store.refresh();
      errored.store.setAuthReady();
      await flush();
      expect(errored.store.isFullyCovered()).toBe(false);
    });

    it("is false when no models are selected", async () => {
      const { store } = makeCoverageStore({ models: [] });
      await store.refresh();
      store.setAuthReady();
      expect(store.isFullyCovered()).toBe(false);
    });

    it("is false when no stations are selected", () => {
      const { store } = makeCoverageStore();
      store.setAuthReady();
      expect(store.selectedStations.size).toBe(0);
      expect(store.isFullyCovered()).toBe(false);
    });

    it("is not fully covered while envelopes are missing, even when models are covered", async () => {
      const { store } = makeCoverageStore({ listEnvelopeTiles: jest.fn(async () => makeTileUploads()) });
      store.setAuthReady();
      store.setRange("2026-01-01", "2026-01-03");
      await store.refresh();
      expect(store.isFullyCovered(rc01Key)).toBe(false);   // model coverage IS complete here
    });

    it("is fully covered when both envelopes and all selected models are covered", async () => {
      const { store } = makeCoverageStore();               // allTiles default
      store.setAuthReady();
      store.setRange("2026-01-01", "2026-01-03");
      await store.refresh();
      expect(store.isFullyCovered(rc01Key)).toBe(true);
    });

    it("scopes to one station when a key is given", async () => {
      const { store, eventService } = makeCoverageStore({ stations: [rc01, rc02] });
      // rc02 has an uncovered day; rc01 is fully covered.
      eventService.getUncoveredRanges.mockImplementation(async (s: any) =>
        s.station === "RC02" ? [{ start: day0, end: day0 + SECONDS_PER_DAY }] : []);
      store.setRange("2026-01-01", "2026-01-03");
      await store.refresh();
      store.setAuthReady();
      await flush();

      expect(store.isFullyCovered(rc01Key)).toBe(true);
      expect(store.isFullyCovered(rc02Key)).toBe(false);
      expect(store.isFullyCovered()).toBe(false);
    });
  });

  it("modelStats sums event counts and covered days across selected stations", async () => {
    const { store, eventService } = makeCoverageStore({ stations: [rc01, rc02] });
    // rc01: all 3 days covered, 2 events; rc02: one whole-day gap → 2 covered days, 1 event.
    eventService.getUncoveredRanges.mockImplementation(async (s: any) =>
      s.station === "RC02" ? [{ start: day0, end: day0 + SECONDS_PER_DAY }] : []);
    eventService.loadEvents.mockImplementation(async (s: any) =>
      s.station === "RC02" ? [{ windowStart: 1 }] : [{ windowStart: 1 }, { windowStart: 2 }]);
    store.setRange("2026-01-01", "2026-01-03");
    await store.refresh();
    store.setAuthReady();
    await flush();

    const stats = store.modelStats(model.metadataUrl);
    expect(stats).toMatchObject({ eventCount: 3, coveredDayCount: 5, partialDayCount: 0, totalDays: 6 });
    expect(stats.coveredDays.get(rc01Key)?.size).toBe(3);
    expect(stats.coveredDays.get(rc02Key)?.size).toBe(2);
    // A loaded station appears in both maps even when no day reached that state.
    expect(stats.partialDays.get(rc01Key)?.size).toBe(0);
  });

  it("modelStats scopes to one station when a key is given", async () => {
    const { store, eventService } = makeCoverageStore({ stations: [rc01, rc02] });
    eventService.getUncoveredRanges.mockImplementation(async (s: any) =>
      s.station === "RC02" ? [{ start: day0 + 600, end: day0 + 1200 }] : []);
    store.setRange("2026-01-01", "2026-01-03");
    await store.refresh();
    store.setAuthReady();
    await flush();

    const rc02Stats = store.modelStats(model.metadataUrl, rc02Key);
    expect(rc02Stats).toMatchObject({ eventCount: 0, coveredDayCount: 2, partialDayCount: 1, totalDays: 3 });
    expect(rc02Stats.coveredDays.get(rc02Key)?.size).toBe(2);
    expect(rc02Stats.partialDays.get(rc02Key)?.size).toBe(1);
    expect(rc02Stats.coveredDays.has(rc01Key)).toBe(false);
  });
});

describe("update (event generation)", () => {
  const rc01 = { network: "AK", station: "RC01", location: "", channel: "BHZ", label: "Rabbit Creek" };
  const rc02 = { network: "AK", station: "RC02", location: "", channel: "BHZ", label: "Rabbit Creek 2" };
  const compact = { label: "Compact", metadataUrl: "https://x/compact.json" };
  const large = { label: "Large", metadataUrl: "https://x/large.json" };
  const rc01Key = getStationChannelPrefix(rc01);

  /** A cache with no OPFS stations, so the store's stations come only from deps. */
  const emptyCache = () => ({
    listStations: jest.fn(async () => []),
    dayWrittenAt: jest.fn(async () => null),
    stationRawBytes: jest.fn(async () => 0),
    deleteDaysInRange: jest.fn(async () => {}),
  });

  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  function makeUpdateStore(overrides: any = {}) {
    // Records the interleaving of downloads, model runs, and coverage reloads.
    const calls: string[] = [];
    const deps = {
      cache: emptyCache() as any,
      stations: [rc01],
      models: [compact, large],
      eventService: {
        getUncoveredRanges: jest.fn(async (_s: any, m: string, _r: any) => {
          calls.push(`coverage:${m}`);
          return [] as Array<{ start: number; end: number }>;
        }),
        loadEvents: jest.fn(async (_s: any, _m: string, _r: any) => [] as any[]),
      },
      fetchMetadata: jest.fn(async (url: string) =>
        ({ id: url.includes("compact") ? "compact-v1" : "large-v1" } as any)),
      downloadStation: jest.fn(async () => { calls.push("download"); }),
      processCoverage: jest.fn(async ({ metadata }: any) => {
        calls.push(`process:${metadata.id}`);
        return { processed: 0, skipped: 0, total: 0 };
      }),
      listEnvelopeTiles: jest.fn(async () => allTiles()),
      envelopeUploader: { uploadTile: jest.fn(async () => {}) },
      processEnvelopes: jest.fn(async (_options: any) => {
        calls.push("envelopes");
        return { uploadedTiles: 0, processedDays: 0, skippedDays: 0, totalDays: 0 };
      }),
      ...overrides,
    };
    const store = new SeismicAdminStore(deps);
    return { store, calls, ...deps };
  }

  /** Build, refresh, and authenticate a store, then drop the setup's calls so
   *  each test observes only what its update triggers. */
  async function primed(overrides: any = {}) {
    const ctx = makeUpdateStore(overrides);
    ctx.store.setRange("2026-01-01", "2026-01-03");   // 3 days
    await ctx.store.refresh();
    ctx.store.setAuthReady();
    ctx.store.setPortalAuth(async () => "fake-jwt");
    await flush();
    ctx.calls.length = 0;
    jest.clearAllMocks();
    return ctx;
  }

  it("updateStation runs envelopes then processes each selected model, with no full-range download", async () => {
    const { store, calls, downloadStation } = await primed();
    await store.updateStation(rc01Key);
    expect(calls.filter((c: string) => !c.startsWith("coverage"))).toEqual([
      "envelopes", "process:compact-v1", "process:large-v1",
    ]);
    expect(downloadStation).not.toHaveBeenCalled();
  });

  it("passes the endDate-inclusive range and the station to processCoverage", async () => {
    const { store, processCoverage } = await primed({ models: [compact] });
    await store.updateStation(rc01Key);

    expect(processCoverage).toHaveBeenCalledTimes(1);
    const options = processCoverage.mock.calls[0][0];
    expect(options.stationData).toEqual(rc01);
    expect(options.metadata).toEqual({ id: "compact-v1" });
    // endDate is inclusive: the range extends through the end of Jan 3 UTC.
    expect(options.range).toEqual({ start: utcDay(2026, 1, 1), end: utcDay(2026, 1, 4) });
    // Real EarthScope data via the proxy, matching the raw-download flow — never the mock.
    expect(options.proxy).toBe(true);
  });

  it("reloads that pair's coverage stats after each model", async () => {
    const { store, calls } = await primed();
    await store.updateStation(rc01Key);
    expect(calls).toEqual([
      "envelopes",
      "process:compact-v1", "coverage:compact-v1",
      "process:large-v1", "coverage:large-v1",
    ]);
  });

  it("skips a model whose metadata fails, notes it in feedback, and continues", async () => {
    const seen: string[] = [];
    const fetchMetadata = jest.fn(async (url: string) => {
      if (url.includes("compact")) throw new Error("nope");
      return { id: "large-v1" } as any;
    });
    const processCoverage = jest.fn(async ({ metadata }: any) => {
      seen.push(`${ctx.store.feedback} -> process:${metadata.id}`);
      return { processed: 0, skipped: 0, total: 0 };
    });
    const ctx = await primed({ fetchMetadata, processCoverage });

    await ctx.store.updateStation(rc01Key);
    expect(processCoverage).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["Skipping Compact: model metadata unavailable. -> process:large-v1"]);
    expect(ctx.store.feedback).toBe("Finished updating Rabbit Creek with failures.");
  });

  it("continues past a processCoverage rejection and reports the failure", async () => {
    const seen: string[] = [];
    const processCoverage = jest.fn(async ({ metadata }: any) => {
      if (metadata.id === "compact-v1") throw new Error("boom");
      seen.push(`${ctx.store.feedback} -> process:${metadata.id}`);
      return { processed: 0, skipped: 0, total: 0 };
    });
    const ctx = await primed({ processCoverage });

    await ctx.store.updateStation(rc01Key);
    expect(processCoverage).toHaveBeenCalledTimes(2);
    expect(seen).toEqual(["Update failed for Rabbit Creek — Compact. -> process:large-v1"]);
    // The failed pair's coverage is still reloaded.
    expect(ctx.eventService.getUncoveredRanges)
      .toHaveBeenCalledWith(rc01, "compact-v1", expect.anything(), expect.any(Number));
    expect(ctx.store.feedback).toBe("Finished updating Rabbit Creek with failures.");
  });

  it("processes the models that were selected when the update started, even if toggled mid-run", async () => {
    const processCoverage = jest.fn(async ({ metadata }: any) => {
      // While the first model is still running, deselect the second one.
      if (metadata.id === "compact-v1") ctx.store.toggleModel(large.metadataUrl);
      return { processed: 0, skipped: 0, total: 0 };
    });
    const ctx = await primed({ processCoverage });

    await ctx.store.updateStation(rc01Key);
    // The run's model set was snapshotted at the start, so both models still ran.
    expect(processCoverage).toHaveBeenCalledTimes(2);
    expect(ctx.store.selectedModels.has(large.metadataUrl)).toBe(false);
  });

  it("updateAllSelected updates stations sequentially with 'Station i of n' prefixes and a summary", async () => {
    const seen: string[] = [];
    const processCoverage = jest.fn(async ({ onProgress }: any) => {
      onProgress?.(1, 2);
      seen.push(ctx.store.feedback);
      return { processed: 2, skipped: 0, total: 2 };
    });
    const ctx = await primed({ stations: [rc01, rc02], models: [compact], processCoverage });

    await ctx.store.updateAllSelected();
    expect(seen).toEqual([
      "Station 1 of 2 — Rabbit Creek — Compact: day 1 of 2",
      "Station 2 of 2 — Rabbit Creek 2 — Compact: day 1 of 2",
    ]);
    expect(ctx.store.feedback).toBe("Finished updating 2 stations.");
  });

  it("fills a pair's coverage live as onDayCovered fires, then reconciles with a reload", async () => {
    const day1Sec = utcDay(2026, 1, 1)!;
    const day1 = dayIndex(day1Sec);
    // Day 1 starts uncovered so the live fill is observable.
    const eventService = {
      getUncoveredRanges: jest.fn(async () => [{ start: day1Sec, end: day1Sec + SECONDS_PER_DAY }]),
      loadEvents: jest.fn(async () => [] as any[]),
    };
    const midRun: Array<string | undefined> = [];
    const processCoverage = jest.fn(async ({ onDayCovered }: any) => {
      onDayCovered(day1);
      await flush();   // the timeline must reflect the day before the model run resolves
      midRun.push(ctx.store.modelCoverage.get(coverageKey(rc01Key, compact.metadataUrl))?.dayStates?.get(day1));
      return { processed: 1, skipped: 0, total: 1 };
    });
    const ctx = await primed({ models: [compact], eventService, processCoverage });
    expect(ctx.store.modelCoverage.get(coverageKey(rc01Key, compact.metadataUrl))?.dayStates?.get(day1))
      .toBe("uncovered");

    await ctx.store.updateStation(rc01Key);
    expect(midRun).toEqual(["covered"]);
    // The post-model reconciliation reload still happens.
    expect(eventService.getUncoveredRanges).toHaveBeenCalledTimes(1);
  });

  it("ignores onDayCovered for a pair whose coverage isn't loaded", async () => {
    const day1 = dayIndex(utcDay(2026, 1, 1)!);
    // Coverage loads fail, so the pair's entry is in the error state throughout.
    const eventService = {
      getUncoveredRanges: jest.fn(async () => { throw new Error("offline"); }),
      loadEvents: jest.fn(async () => [] as any[]),
    };
    const callbackTypes: string[] = [];
    const processCoverage = jest.fn(async ({ onDayCovered }: any) => {
      callbackTypes.push(typeof onDayCovered);
      onDayCovered(day1);
      return { processed: 1, skipped: 0, total: 1 };
    });
    const ctx = await primed({ models: [compact], eventService, processCoverage });

    await ctx.store.updateStation(rc01Key);
    expect(callbackTypes).toEqual(["function"]);
    // No dayStates were synthesized for the unloaded pair.
    expect(ctx.store.modelCoverage.get(coverageKey(rc01Key, compact.metadataUrl))).toEqual({ state: "error" });
  });

  it("fills raw stats live as onDayDownloaded fires during envelopes and events", async () => {
    const day1 = dayIndex(utcDay(2026, 1, 1)!);
    const midRun: Array<{ missing: number; bytes: number }> = [];
    const snapshot = () => {
      const { missingCount, bytes } = ctx.store.statsFor(rc01Key);
      midRun.push({ missing: missingCount, bytes });
    };
    const processEnvelopes = jest.fn(async ({ onDayDownloaded }: any) => {
      onDayDownloaded?.(day1, 500);
      snapshot();
      return { uploadedTiles: 0, processedDays: 1, skippedDays: 0, totalDays: 1 };
    });
    const processCoverage = jest.fn(async ({ onDayDownloaded }: any) => {
      onDayDownloaded?.(day1 + 1, 300);
      snapshot();
      return { processed: 1, skipped: 0, total: 1 };
    });
    const ctx = await primed({ models: [compact], processEnvelopes, processCoverage });

    await ctx.store.updateStation(rc01Key);
    // The 3-day range starts fully missing; each downloaded day fills in live.
    expect(midRun).toEqual([
      { missing: 2, bytes: 500 },
      { missing: 1, bytes: 800 },
    ]);
  });

  it("reconciles raw stats from the cache after the update", async () => {
    const ctx = await primed();
    await ctx.store.updateStation(rc01Key);
    expect(ctx.cache.dayWrittenAt).toHaveBeenCalled();
    expect(ctx.cache.stationRawBytes).toHaveBeenCalled();
  });

  it("summary counts failed stations", async () => {
    const processCoverage = jest.fn(async ({ stationData }: any) => {
      if (stationData.station === "RC02") throw new Error("boom");
      return { processed: 0, skipped: 0, total: 0 };
    });
    const ctx = await primed({ stations: [rc01, rc02], models: [compact], processCoverage });

    await ctx.store.updateAllSelected();
    expect(ctx.store.feedback).toBe("Finished updating 2 stations; 1 had failures.");
  });

  it("passes the range and a station-bound uploadTile to processEnvelopes", async () => {
    const { store, processEnvelopes, envelopeUploader } = await primed();
    await store.updateStation(rc01Key);

    const options = processEnvelopes.mock.calls[0][0];
    expect(options.stationData).toMatchObject({ station: "RC01" });
    // endDate is inclusive: the range extends through the end of Jan 3 UTC.
    expect(options.range).toEqual({ start: utcDay(2026, 1, 1), end: utcDay(2026, 1, 3) + SECONDS_PER_DAY });
    // Real EarthScope data via the proxy, matching the events flow — never the mock.
    expect(options.proxy).toBe(true);
    const tile = { mins: Int16Array.from([1]), maxs: Int16Array.from([2]) };
    await options.uploadTile(2, 77, tile);
    expect(envelopeUploader.uploadTile).toHaveBeenCalledWith(
      expect.objectContaining({ station: "RC01" }), 2, 77, tile);
  });

  it("live-fills only finest-level tiles via onTileUploaded", async () => {
    // markTileUploaded is a read-only MobX action, so observe its effect: the
    // station's loaded (empty) tile set, captured mid-run before the post-step
    // reconciliation reload replaces it with the listing again.
    const midRun: number[][] = [];
    const processEnvelopes = jest.fn(async ({ onTileUploaded }: any) => {
      onTileUploaded?.(0, 1);                   // coarse level: ignored
      onTileUploaded?.(FINEST_LEVEL, 56123);
      midRun.push([...ctx.store.envelopeCoverage.get(rc01Key)?.tiles?.keys() ?? []]);
      return { uploadedTiles: 2, processedDays: 1, skippedDays: 0, totalDays: 1 };
    });
    const ctx = await primed({ processEnvelopes, listEnvelopeTiles: jest.fn(async () => makeTileUploads()) });

    await ctx.store.updateStation(rc01Key);
    expect(midRun).toEqual([[56123]]);
  });

  it("continues into events and reports failures when processEnvelopes rejects", async () => {
    const processEnvelopes = jest.fn(async () => { throw new Error("upload died"); });
    const { store, calls } = await primed({ processEnvelopes });

    await store.updateStation(rc01Key);
    expect(calls).toContain("process:compact-v1");   // events still ran
    expect(store.feedback).toBe("Finished updating Rabbit Creek with failures.");
  });

  it("reconciles envelope coverage from the listing after the envelope step", async () => {
    const { store, listEnvelopeTiles } = await primed();
    listEnvelopeTiles.mockClear();
    await store.updateStation(rc01Key);
    expect(listEnvelopeTiles).toHaveBeenCalled();
  });

  it("shows kickoff feedback before the envelope step starts", async () => {
    const seen: string[] = [];
    const processEnvelopes = jest.fn(async () => {
      seen.push(ctx.store.feedback);
      return { uploadedTiles: 0, processedDays: 0, skippedDays: 0, totalDays: 0 };
    });
    const ctx = await primed({ processEnvelopes });

    await ctx.store.updateStation(rc01Key);
    expect(seen).toEqual(["Updating Rabbit Creek..."]);
  });

  it("reports envelope day progress in feedback", async () => {
    const seen: string[] = [];
    const processEnvelopes = jest.fn(async ({ onProgress }: any) => {
      onProgress?.(1, 3);
      seen.push(ctx.store.feedback);
      return { uploadedTiles: 0, processedDays: 1, skippedDays: 0, totalDays: 3 };
    });
    const ctx = await primed({ processEnvelopes });

    await ctx.store.updateStation(rc01Key);
    expect(seen).toEqual(["Rabbit Creek — envelopes: day 1 of 3"]);
  });

  describe("portal auth", () => {
    it("setPortalAuth flips portalReady", () => {
      const store = new SeismicAdminStore({ cache: fakeCache() as any });
      expect(store.portalReady).toBe(false);
      store.setPortalAuth(async () => "jwt");
      expect(store.portalReady).toBe(true);
    });

    it("updateStation reports failure when portal auth is missing", async () => {
      // Primed by hand, deliberately skipping setPortalAuth.
      const { store, calls } = makeUpdateStore();
      store.setRange("2026-01-01", "2026-01-03");
      await store.refresh();
      store.setAuthReady();
      calls.length = 0;
      await store.updateStation(rc01Key);
      expect(calls).not.toContain("envelopes");
      expect(store.feedback).toBe("Finished updating Rabbit Creek with failures.");
    });
  });
});

describe("busy lockout", () => {
  const rc01 = { network: "AK", station: "RC01", location: "", channel: "BHZ", label: "Rabbit Creek" };
  const compact = { label: "Compact", metadataUrl: "https://x/compact.json" };
  const rc01Key = getStationChannelPrefix(rc01);

  /** A cache with no OPFS stations, so the store's stations come only from deps. */
  const emptyCache = () => ({
    listStations: jest.fn(async () => []),
    dayWrittenAt: jest.fn(async () => null),
    stationRawBytes: jest.fn(async () => 0),
    deleteDaysInRange: jest.fn(async () => {}),
  });

  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  /** A promise the test resolves manually, so an operation can be held in flight. */
  function deferredRun() {
    let resolve!: () => void;
    const promise = new Promise<{ processed: number; skipped: number; total: number }>(res => {
      resolve = () => res({ processed: 0, skipped: 0, total: 0 });
    });
    return { promise, resolve };
  }

  /** Build, refresh, and authenticate a store, then clear the setup's mock calls. */
  async function primed(overrides: any = {}) {
    const deps = {
      cache: emptyCache() as any,
      stations: [rc01],
      models: [compact],
      eventService: {
        getUncoveredRanges: jest.fn(async () => [] as Array<{ start: number; end: number }>),
        loadEvents: jest.fn(async () => [] as any[]),
      },
      fetchMetadata: jest.fn(async () => ({ id: "compact-v1" } as any)),
      downloadStation: jest.fn(async () => {}),
      processCoverage: jest.fn(async () => ({ processed: 0, skipped: 0, total: 0 })),
      listEnvelopeTiles: jest.fn(async () => allTiles()),
      envelopeUploader: { uploadTile: jest.fn(async () => {}) },
      processEnvelopes: jest.fn(async () =>
        ({ uploadedTiles: 0, processedDays: 0, skippedDays: 0, totalDays: 0 })),
      ...overrides,
    };
    const store = new SeismicAdminStore(deps);
    store.setRange("2026-01-01", "2026-01-03");
    await store.refresh();
    store.setAuthReady();
    store.setPortalAuth(async () => "fake-jwt");
    await flush();
    jest.clearAllMocks();
    return { store, ...deps };
  }

  it("is busy exactly while an update is in flight, and clears after success", async () => {
    const gate = deferredRun();
    const processCoverage = jest.fn(() => gate.promise);
    const ctx = await primed({ processCoverage });

    expect(ctx.store.isBusy).toBe(false);
    const update = ctx.store.updateStation(rc01Key);
    expect(ctx.store.isBusy).toBe(true);
    gate.resolve();
    await update;
    expect(ctx.store.isBusy).toBe(false);
  });

  it("clears busy after a failed operation", async () => {
    const downloadStation = jest.fn(async () => { throw new Error("boom"); });
    const ctx = await primed({ downloadStation });

    await expect(ctx.store.downloadStation(rc01Key)).rejects.toThrow("boom");
    expect(ctx.store.isBusy).toBe(false);
  });

  it("ignores a second update while one is already running", async () => {
    const gate = deferredRun();
    const processCoverage = jest.fn(() => gate.promise);
    const ctx = await primed({ processCoverage });

    const first = ctx.store.updateStation(rc01Key);
    await flush();   // let the first update reach its model run
    const second = ctx.store.updateStation(rc01Key);
    gate.resolve();
    await Promise.all([first, second]);

    expect(processCoverage).toHaveBeenCalledTimes(1);
    expect(ctx.downloadStation).not.toHaveBeenCalled();
  });

  it("ignores a download while an update is running", async () => {
    const gate = deferredRun();
    const processCoverage = jest.fn(() => gate.promise);
    const ctx = await primed({ processCoverage });

    const update = ctx.store.updateStation(rc01Key);
    await flush();   // let the update get underway
    const download = ctx.store.downloadStation(rc01Key);
    gate.resolve();
    await Promise.all([update, download]);

    // The external download entry point was a no-op; updates never full-range download.
    expect(ctx.downloadStation).not.toHaveBeenCalled();
    expect(ctx.store.feedback).toBe("Finished updating Rabbit Creek.");
  });

  it("ignores an update while a download is running", async () => {
    let finishDownload!: () => void;
    const downloadStation = jest.fn(() => new Promise<void>(res => { finishDownload = res; }));
    const ctx = await primed({ downloadStation });

    const download = ctx.store.downloadStation(rc01Key);
    const update = ctx.store.updateStation(rc01Key);
    finishDownload();
    await Promise.all([download, update]);

    expect(ctx.processCoverage).not.toHaveBeenCalled();
    expect(ctx.store.feedback).toBe("Finished downloading data for Rabbit Creek.");
  });

  it("deleteAllSelected still deletes every selected station under the guard", async () => {
    const cache = emptyCache();
    const ctx = await primed({ cache: cache as any });

    await ctx.store.deleteAllSelected();
    expect(cache.deleteDaysInRange).toHaveBeenCalledTimes(1);
    expect(ctx.store.isBusy).toBe(false);
  });
});

describe("envelope coverage", () => {
  const d30 = dayIndex(utcDay(2026, 1, 30));
  const dayTiles = (day: number) => {
    const { start, end } = dayRange(day);
    return getTileIndicesForViewport(start, end, FINEST_LEVEL);
  };

  it("loads tile listings per station without auth", async () => {
    const listEnvelopeTiles = jest.fn(async () => makeTileUploads(dayTiles(d30)));
    const store = new SeismicAdminStore({ cache: fakeCache() as any, listEnvelopeTiles });
    store.setRange("2026-01-30", "2026-02-01");   // 3 days
    await store.refresh();                        // note: no setAuthReady()
    const key = [...store.stations.keys()][0];
    expect(listEnvelopeTiles).toHaveBeenCalledTimes(1);
    expect(store.envelopeCoverageFor(key).state).toBe("loaded");
  });

  it("records an error state when the listing fails", async () => {
    const listEnvelopeTiles = jest.fn(async () => { throw new Error("nope"); });
    const store = new SeismicAdminStore({ cache: fakeCache() as any, listEnvelopeTiles });
    store.setRange("2026-01-30", "2026-02-01");
    await store.refresh();
    const key = [...store.stations.keys()][0];
    expect(store.envelopeCoverageFor(key).state).toBe("error");
  });

  it("classifies days and aggregates stats from the listed tiles", async () => {
    // d30 fully covered, d31 partially (one tile), Feb 1 not at all.
    const d31 = d30 + 1;
    const listEnvelopeTiles = jest.fn(async () => makeTileUploads([...dayTiles(d30), dayTiles(d31)[0]]));
    const store = new SeismicAdminStore({ cache: fakeCache() as any, listEnvelopeTiles });
    store.setRange("2026-01-30", "2026-02-01");
    await store.refresh();
    const key = [...store.stations.keys()][0];

    expect(store.envelopeDayStates(key)?.get(d30)).toBe("covered");
    expect(store.envelopeDayStates(key)?.get(d31)).toBe("partial");
    expect(store.envelopeDayStates(key)?.get(d31 + 1)).toBe("uncovered");

    const stats = store.envelopeStats(key);
    expect(stats.coveredDayCount).toBe(1);
    expect(stats.partialDayCount).toBe(1);
    expect(stats.totalDays).toBe(3);
    expect(stats.coveredDays.get(key)?.has(d30)).toBe(true);
    expect(stats.partialDays.get(key)?.has(d31)).toBe(true);
  });

  it("aggregates envelope stats across all selected stations when stationKey is absent", async () => {
    const rc01 = { network: "AK", station: "RC01", location: "", channel: "BHZ", label: "Rabbit Creek" };
    const rc02 = { network: "AK", station: "RC02", location: "", channel: "BHZ", label: "Rabbit Creek 2" };
    // A cache with no OPFS stations, so the store's stations come only from the catalog.
    const emptyCache = {
      listStations: jest.fn(async () => []),
      dayWrittenAt: jest.fn(async () => null),
      stationRawBytes: jest.fn(async () => 0),
      deleteDaysInRange: jest.fn(async () => {}),
    };
    // Same lister for both stations: d30 covered, d31 partial (boundary tile), Feb 1 uncovered.
    const listEnvelopeTiles = jest.fn(async () => makeTileUploads(dayTiles(d30)));
    const store = new SeismicAdminStore({
      cache: emptyCache as any, stations: [rc01, rc02], listEnvelopeTiles,
    });
    store.setRange("2026-01-30", "2026-02-01");
    await store.refresh();
    expect(store.selectedStations.size).toBe(2);

    const stats = store.envelopeStats();
    expect(stats.coveredDayCount).toBe(2);
    expect(stats.partialDayCount).toBe(2);
    expect(stats.totalDays).toBe(6);
    expect(stats.coveredDays.get(getStationChannelPrefix(rc01))?.has(d30)).toBe(true);
    expect(stats.coveredDays.get(getStationChannelPrefix(rc02))?.has(d30)).toBe(true);
  });

  it("marks uploaded tiles so days fill in live", async () => {
    const listEnvelopeTiles = jest.fn(async () => makeTileUploads());
    const store = new SeismicAdminStore({ cache: fakeCache() as any, listEnvelopeTiles });
    store.setRange("2026-01-30", "2026-02-01");
    await store.refresh();
    const key = [...store.stations.keys()][0];
    expect(store.envelopeDayStates(key)?.get(d30)).toBe("uncovered");

    dayTiles(d30).forEach(i => store.markTileUploaded(key, i));
    expect(store.envelopeDayStates(key)?.get(d30)).toBe("covered");

    // Unknown station: ignored, no entry synthesized.
    store.markTileUploaded("nope", 1);
    expect(store.envelopeCoverage.has("nope")).toBe(false);
  });
});

it("authReady defaults false and is set by setAuthReady", () => {
  const store = new SeismicAdminStore({ cache: fakeCache() as any });
  expect(store.authReady).toBe(false);
  store.setAuthReady();
  expect(store.authReady).toBe(true);
  store.setAuthReady(false);
  expect(store.authReady).toBe(false);
});
