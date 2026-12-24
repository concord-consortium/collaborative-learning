import { DateTime } from "luxon";
import { miniseed } from "seisplotjs";
import {
  MAX_RAW_CACHE_BYTES, SeismicQueryService, envelopeCacheKey, getDataInfo, rawCacheKey
} from "./seismic-query-service";
import { encodeEnvelopeTile } from "../../../../shared/seismic/envelopes/envelope-codec";
import { LEVEL_SPACINGS, NO_DATA_SENTINEL } from "../../../../shared/seismic/envelopes/envelope-config";
import {
  getTileIndicesForViewport, getTileTimeRange
} from "../../../../shared/seismic/envelopes/tile-addressing";
import { SeismicViewportParams } from "../../../../shared/seismic/seismic-types";

// Mock fetch globally
const mockFetch = jest.fn();
global.fetch = mockFetch;

// Mock seisplotjs
jest.mock("seisplotjs", () => ({
  miniseed: {
    parseDataRecords: jest.fn(() => []),
    merge: jest.fn(() => null),
  },
}));

const stationData = { network: "AK", station: "K204", channel: "HNZ" };

const kChunkSeconds = 7200;
const kChunkBytes = 8000; // 1000 Float64 samples

/**
 * Serves every raw chunk as segments of 1000 samples at 1 Hz, one after another from the chunk's
 * start, with each sample set to `value`. `stationText` is the reply to station metadata requests.
 */
function mockRawChunks({ segmentCount = 1, value = 0, stationText = "" } = {}) {
  (miniseed.parseDataRecords as jest.Mock).mockImplementation(buffer => buffer);
  (miniseed.merge as jest.Mock).mockImplementation(buffer => ({
    segments: Array.from({ length: segmentCount }, (_, i) => ({
      startTime: DateTime.fromSeconds(new Float64Array(buffer)[0] + i * 1000),
      sampleRate: 1,
      y: new Float64Array(1000).fill(value)
    }))
  }));
  mockFetch.mockImplementation(async (url: string) => {
    if (url.includes("/station/")) return { ok: true, text: async () => stationText };
    const start = new URL(url).searchParams.get("start");
    const startSec = start ? DateTime.fromISO(start).toSeconds() : 0;
    return { ok: true, status: 200, arrayBuffer: async () => new Float64Array([startSec]).buffer };
  });
}

const chunkView = (chunk: number): SeismicViewportParams => ({
  stationData,
  startTime: DateTime.fromSeconds(chunk * kChunkSeconds, { zone: "utc" }),
  endTime: DateTime.fromSeconds(chunk * kChunkSeconds + 600, { zone: "utc" }),
  pixelWidth: 1000,
});

async function showChunk(service: SeismicQueryService, callerId: string, chunk: number) {
  service.loadViewport(callerId, chunkView(chunk));
  await new Promise(resolve => setTimeout(resolve, 0));
}

const chunkKeys = (service: SeismicQueryService) =>
  [...service.rawCache.keys()].map(key => Number(key.split("/").pop())).sort((a, b) => a - b);

describe("SeismicQueryService", () => {
  describe("selectLevel", () => {
    let service: SeismicQueryService;
    const t0 = DateTime.fromSeconds(0, { zone: "utc" });

    function selectLevelFromSecondsPerPixel(spp: number) {
      return service.selectLevel(t0, DateTime.fromSeconds(spp * 1000, { zone: "utc" }), 1000);
    }

    beforeEach(() => {
      service = new SeismicQueryService();
    });

    it("selects L0 when secondsPerPixel >= L0 spacing (15750)", () => {
      expect(selectLevelFromSecondsPerPixel(15750)).toBe(0);
      expect(selectLevelFromSecondsPerPixel(20000)).toBe(0);
    });

    it("selects L1 when secondsPerPixel >= L1 spacing (157.5)", () => {
      expect(selectLevelFromSecondsPerPixel(157.5)).toBe(1);
      expect(selectLevelFromSecondsPerPixel(1000)).toBe(1);
    });

    it("selects L2 when secondsPerPixel >= L2 spacing (1.575)", () => {
      expect(selectLevelFromSecondsPerPixel(1.575)).toBe(2);
      expect(selectLevelFromSecondsPerPixel(10)).toBe(2);
    });

    it("selects raw when secondsPerPixel < L2 spacing", () => {
      expect(selectLevelFromSecondsPerPixel(1)).toBe("raw");
      expect(selectLevelFromSecondsPerPixel(0.01)).toBe("raw");
    });
  });
});

describe("getDataInfo", () => {
  const defaultRange = 40;

  it("finds the average, amplitude range and data range of values centered on zero", () => {
    expect(getDataInfo(defaultRange, [-2, -1, 1, 2])).toEqual({
      average: 0, amplitudeRange: 2, dataRange: { min: -2, max: 2 }
    });
  });

  it("finds the average and data range of values that are all above zero", () => {
    expect(getDataInfo(defaultRange, [9, 10, 10, 15])).toEqual({
      average: 11, amplitudeRange: 15, dataRange: { min: 9, max: 15 }
    });
  });

  it("finds the average and data range of values that are all below zero", () => {
    // The amplitude range is the largest distance from zero, so it stays positive
    expect(getDataInfo(defaultRange, [-15, -10, -10, -9])).toEqual({
      average: -11, amplitudeRange: 15, dataRange: { min: -15, max: -9 }
    });
  });

  it("combines the values of every array it is given", () => {
    expect(getDataInfo(defaultRange, [8, 10], [12, 18])).toEqual({
      average: 12, amplitudeRange: 18, dataRange: { min: 8, max: 18 }
    });
  });

  it("ignores nulls", () => {
    expect(getDataInfo(defaultRange, [null, 4, null], [8, null])).toEqual({
      average: 6, amplitudeRange: 8, dataRange: { min: 4, max: 8 }
    });
  });

  it("reports a single value as both the min and the max", () => {
    expect(getDataInfo(defaultRange, [7])).toEqual({
      average: 7, amplitudeRange: 7, dataRange: { min: 7, max: 7 }
    });
  });

  it("uses the default amplitude range for uniform zeros, but keeps their data range", () => {
    expect(getDataInfo(defaultRange, [0, 0, 0])).toEqual({
      average: 0, amplitudeRange: defaultRange, dataRange: { min: 0, max: 0 }
    });
  });

  it("falls back to the default range centered on zero when there are no values", () => {
    const fallback = { average: 0, amplitudeRange: defaultRange, dataRange: { min: -defaultRange, max: defaultRange } };
    expect(getDataInfo(defaultRange)).toEqual(fallback);
    expect(getDataInfo(defaultRange, [])).toEqual(fallback);
    expect(getDataInfo(defaultRange, [null, null], [null])).toEqual(fallback);
  });

  it("handles more values than a function call can take as arguments", () => {
    // Spreading this many values into Math.min or Math.max overflows the call stack
    const values = new Array(200000).fill(5);
    values[1000] = 9;
    const info = getDataInfo(defaultRange, values);
    expect(info.dataRange).toEqual({ min: 5, max: 9 });
    expect(info.amplitudeRange).toBe(9);
    expect(info.average).toBeCloseTo(5);
  });
});

describe("SeismicQueryService query", () => {
  let service: SeismicQueryService;

  const viewportParams = (overrides?: Partial<SeismicViewportParams>): SeismicViewportParams => ({
    stationData,
    startTime: DateTime.fromSeconds(0, { zone: "utc" }),
    endTime: DateTime.fromSeconds(LEVEL_SPACINGS[1] * 1000, { zone: "utc" }),
    pixelWidth: 1000,
    ...overrides,
  });

  beforeEach(() => {
    service = new SeismicQueryService();
    mockFetch.mockReset();
  });

  it("returns isLoading true when tiles are not yet cached", () => {
    const result = service.query(viewportParams());
    expect(result.isLoading).toBe(true);
  });

  it("returns envelope data from cached tiles", () => {
    const level = 1;
    const tileIndex = 0;
    const mins = new Int16Array([1000, 2000]);
    const maxs = new Int16Array([3000, 4000]);
    const key = envelopeCacheKey(stationData, level, tileIndex);
    service.envelopeCache.set(key, { mins, maxs });

    const range = getTileTimeRange(level, tileIndex);
    const result = service.query(viewportParams({
      startTime: DateTime.fromSeconds(range.start, { zone: "utc" }),
      endTime: DateTime.fromSeconds(range.start + LEVEL_SPACINGS[level] * 2, { zone: "utc" }),
      pixelWidth: 2,
    }));

    expect(result.level).toBe(1);
    expect(result.data[0].length).toBe(2);
    expect(result.data[1][0]).not.toBeNull();
    expect(result.data[2][0]).not.toBeNull();
  });

  it("inserts nulls for missing tiles", () => {
    const level = 1;
    const tileIndex = 0;
    const key = envelopeCacheKey(stationData, level, tileIndex);
    service.envelopeCache.set(key, "missing");

    const range = getTileTimeRange(level, tileIndex);
    const result = service.query(viewportParams({
      startTime: DateTime.fromSeconds(range.start, { zone: "utc" }),
      endTime: DateTime.fromSeconds(range.start + LEVEL_SPACINGS[level] * 2, { zone: "utc" }),
      pixelWidth: 2,
    }));

    expect(result.data[1][0]).toBeNull();
    expect(result.data[2][0]).toBeNull();
  });

  it("handles NO_DATA_SENTINEL as null", () => {
    const level = 1;
    const tileIndex = 0;
    const mins = new Int16Array([NO_DATA_SENTINEL]);
    const maxs = new Int16Array([NO_DATA_SENTINEL]);
    const key = envelopeCacheKey(stationData, level, tileIndex);
    service.envelopeCache.set(key, { mins, maxs });

    const range = getTileTimeRange(level, tileIndex);
    const result = service.query(viewportParams({
      startTime: DateTime.fromSeconds(range.start, { zone: "utc" }),
      endTime: DateTime.fromSeconds(range.start + LEVEL_SPACINGS[level], { zone: "utc" }),
      pixelWidth: 1,
    }));

    expect(result.data[1][0]).toBeNull();
    expect(result.data[2][0]).toBeNull();
  });
});

describe("SeismicQueryService loadViewport", () => {
  let service: SeismicQueryService;

  beforeEach(() => {
    service = new SeismicQueryService();
    mockFetch.mockReset();
  });

  it("fetches missing envelope tiles", () => {
    const encoded = encodeEnvelopeTile(new Int16Array([100]), new Int16Array([200]));
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(encoded),
    });

    const level = 1;
    const range = getTileTimeRange(level, 0);
    service.loadViewport("caller1", {
      stationData,
      startTime: DateTime.fromSeconds(range.start, { zone: "utc" }),
      endTime: DateTime.fromSeconds(range.start + LEVEL_SPACINGS[level], { zone: "utc" }),
      pixelWidth: 1,
    });

    expect(service.envelopeCache.get(envelopeCacheKey(stationData, 1, 0))).toBe("loading");
    expect(mockFetch).toHaveBeenCalled();
  });

  it("does not re-fetch tiles already in cache", () => {
    const key = envelopeCacheKey(stationData, 1, 0);
    service.envelopeCache.set(key, { mins: new Int16Array([1]), maxs: new Int16Array([2]) });

    const level = 1;
    const range = getTileTimeRange(level, 0);
    service.loadViewport("caller1", {
      stationData,
      startTime: DateTime.fromSeconds(range.start, { zone: "utc" }),
      endTime: DateTime.fromSeconds(range.start + LEVEL_SPACINGS[level], { zone: "utc" }),
      pixelWidth: 1,
    });

    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe("SeismicQueryService invalidateEnvelopes", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("removes the station's envelope entries and bumps the invalidation count", () => {
    const service = new SeismicQueryService();
    const otherStation = { network: "AK", station: "DDM", channel: "HNZ" };
    service.envelopeCache.set(envelopeCacheKey(stationData, 2, 5), "missing");
    service.envelopeCache.set(envelopeCacheKey(stationData, 0, 0), "loading");
    service.envelopeCache.set(envelopeCacheKey(otherStation, 2, 5), "missing");
    expect(service.envelopeInvalidationCount).toBe(0);

    service.invalidateEnvelopes(stationData);

    expect(service.envelopeCache.has(envelopeCacheKey(stationData, 2, 5))).toBe(false);
    expect(service.envelopeCache.has(envelopeCacheKey(stationData, 0, 0))).toBe(false);
    expect(service.envelopeCache.has(envelopeCacheKey(otherStation, 2, 5))).toBe(true);
    expect(service.envelopeInvalidationCount).toBe(1);
  });

  it("aborts in-flight envelope fetches so stale responses cannot repopulate the cache", async () => {
    const encoded = encodeEnvelopeTile(new Int16Array([100]), new Int16Array([200]));
    let resolveFetch: ((response: unknown) => void) | undefined;
    mockFetch.mockImplementation((_url: string, options?: { signal?: AbortSignal }) =>
      new Promise((resolve, reject) => {
        resolveFetch = resolve;
        options?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")));
      })
    );

    const service = new SeismicQueryService();
    const level = 1;
    const range = getTileTimeRange(level, 0);
    service.loadViewport("caller1", {
      stationData,
      startTime: DateTime.fromSeconds(range.start, { zone: "utc" }),
      endTime: DateTime.fromSeconds(range.start + LEVEL_SPACINGS[level], { zone: "utc" }),
      pixelWidth: 1,
    });
    const key = envelopeCacheKey(stationData, level, 0);
    expect(service.envelopeCache.get(key)).toBe("loading");

    service.invalidateEnvelopes(stationData);

    // A stale response arriving after invalidation must not repopulate the cache
    resolveFetch?.({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(encoded) });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(service.envelopeCache.has(key)).toBe(false);
  });
});

describe("getMetadata", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  function metadataLine(location: string, scale: number) {
    const fields = new Array(17).fill("");
    fields[0] = "AK"; fields[1] = "K204"; fields[2] = location; fields[3] = "HNZ";
    fields[11] = String(scale); fields[12] = "1"; fields[13] = "M/S"; fields[14] = "100";
    fields[15] = "2020-01-01T00:00:00Z"; fields[16] = "";
    return fields.join("|");
  }

  it("matches metadata by channel and location", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      text: async () => [metadataLine("", 100), metadataLine("00", 200)].join("\n"),
    });
    const service = new SeismicQueryService();
    const t = new Date("2021-01-01T00:00:00Z").getTime() / 1000;

    const meta00 = await service.getMetadata({ ...stationData, location: "00" }, t);
    expect(meta00?.scale).toBe(200);

    const metaBlank = await service.getMetadata(stationData, t);
    expect(metaBlank?.scale).toBe(100);

    const metaMissing = await service.getMetadata({ ...stationData, location: "10" }, t);
    expect(metaMissing).toBeUndefined();
  });
});

describe("SeismicQueryService raw samples", () => {
  beforeEach(() => mockFetch.mockReset());

  it("divides samples by the station's sensitivity", async () => {
    const fields = ["AK", "K204", "", "HNZ", "", "", "", "", "", "", "", "100", "1", "M/S", "1",
      "1960-01-01T00:00:00Z", ""];
    mockRawChunks({ value: 250, stationText: fields.join("|") });
    const service = new SeismicQueryService();
    await showChunk(service, "caller", 0);
    expect(service.query(chunkView(0)).data[1][0]).toBe(2.5);
  });

  it.each([
    ["its download fails", () => {
      mockRawChunks();
      const serve = mockFetch.getMockImplementation()!;
      mockFetch.mockImplementation(async (url: string) =>
        url.includes("dataselect") ? { ok: false, status: 500, statusText: "Server Error" } : serve(url));
    }],
    ["its download has no samples", () => mockRawChunks({ segmentCount: 0 })],
  ])("marks a chunk missing, and no longer loading, when %s", async (_label, setUp) => {
    setUp();
    const service = new SeismicQueryService();
    await showChunk(service, "caller", 0);
    expect(service.rawCache.get(rawCacheKey(stationData, 0))).toBe("missing");
    expect(service.query(chunkView(0)).isLoading).toBe(false);
  });

  it("counts every segment of a chunk toward the limit", async () => {
    mockRawChunks({ segmentCount: 2 });
    const service = new SeismicQueryService({ maxRawCacheBytes: 2 * kChunkBytes });
    await showChunk(service, "caller", 0); // two segments, so this chunk alone fills the limit
    await showChunk(service, "caller", 1);
    expect(chunkKeys(service)).toEqual([1]);
  });
});

describe("SeismicQueryService raw cache limit", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockRawChunks();
  });

  it("defaults to 200 MB", () => {
    expect(MAX_RAW_CACHE_BYTES).toBe(200_000_000);
  });

  it("evicts the least recently used chunk when the samples pass the limit", async () => {
    const service = new SeismicQueryService({ maxRawCacheBytes: 3 * kChunkBytes });
    for (const chunk of [0, 1, 2]) await showChunk(service, "caller", chunk);
    expect(chunkKeys(service)).toEqual([0, 1, 2]);

    service.query(chunkView(0)); // now 1 is the least recently used
    await showChunk(service, "caller", 3);
    expect(chunkKeys(service)).toEqual([0, 2, 3]);
  });
});

describe("SeismicQueryService visible chunks", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockRawChunks();
  });

  it("keeps a still view's chunk while another caller scrolls past the limit", async () => {
    const service = new SeismicQueryService({ maxRawCacheBytes: 2 * kChunkBytes });
    await showChunk(service, "still", 100);
    for (const chunk of [0, 1, 2, 3]) await showChunk(service, "scroller", chunk);
    expect(chunkKeys(service)).toEqual([3, 100]);
    expect(service.query(chunkView(100)).isLoading).toBe(false);
  });

  it("keeps a chunk until every caller showing it is released", async () => {
    const service = new SeismicQueryService({ maxRawCacheBytes: kChunkBytes });
    await showChunk(service, "a", 100);
    await showChunk(service, "b", 100);
    await showChunk(service, "c", 101);
    service.releaseViewport("a");
    expect(chunkKeys(service)).toEqual([100, 101]);
    service.releaseViewport("b"); // over the limit, so this evicts right away
    expect(chunkKeys(service)).toEqual([101]);
  });

  it("evicts a chunk a caller leaves for one that is already cached", async () => {
    const service = new SeismicQueryService({ maxRawCacheBytes: kChunkBytes });
    await showChunk(service, "a", 100);
    await showChunk(service, "b", 101);
    await showChunk(service, "b", 100);
    expect(chunkKeys(service)).toEqual([100]);
  });

  it("stops keeping a caller's chunk once it zooms out to envelopes", async () => {
    const service = new SeismicQueryService({ maxRawCacheBytes: kChunkBytes });
    await showChunk(service, "zoomer", 100);
    service.loadViewport("zoomer", { ...chunkView(100), pixelWidth: 1 });
    await showChunk(service, "other", 0);
    expect(chunkKeys(service)).toEqual([0]);
  });
});

describe("SeismicQueryService browser cache", () => {
  const kWeek = 7 * 86400;
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ["force-cache", "cached", "a week", kWeek],
    ["no-store", "live", "just under a week", kWeek - 1],
  ])("uses %s and the proxy's %s path for a chunk that ended %s ago", async (cache, path, _label, age) => {
    mockFetch.mockReset();
    mockRawChunks();
    jest.spyOn(Date, "now").mockReturnValue((kChunkSeconds + age) * 1000);
    await showChunk(new SeismicQueryService(), "caller", 0);
    const rawCall = mockFetch.mock.calls.find(([url]) => url.includes("dataselect"));
    expect(rawCall?.[0]).toContain(`/earthscope/${path}/dataselect/`);
    expect(rawCall?.[1]).toMatchObject({ cache });
  });

  it("doesn't share URLs with copies stored without checking their age, which have milliseconds", async () => {
    mockFetch.mockReset();
    mockRawChunks();
    await showChunk(new SeismicQueryService(), "caller", 0);
    const rawCall = mockFetch.mock.calls.find(([url]) => url.includes("dataselect"));
    const { searchParams } = new URL(rawCall?.[0]);
    expect(searchParams.get("start")).toBe("1970-01-01T00:00:00Z");
    expect(searchParams.get("end")).toBe("1970-01-01T02:00:00Z");
  });
});

describe("SeismicQueryService loads waiting on a station's metadata", () => {
  /** Holds back the station metadata response until `respond` is called. */
  function holdMetadata() {
    mockFetch.mockReset();
    mockRawChunks();
    const serve = mockFetch.getMockImplementation()!;
    let respond: () => void = () => undefined;
    const released = new Promise<void>(resolve => { respond = resolve; });
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/station/")) await released;
      return serve(url);
    });
    return async () => {
      respond();
      await new Promise(resolve => setTimeout(resolve, 0));
    };
  }

  const rawDownloads = () => mockFetch.mock.calls.filter(([url]) => url.includes("dataselect"));

  it("starts no download for a caller released during the wait", async () => {
    const respond = holdMetadata();
    const service = new SeismicQueryService();
    await showChunk(service, "caller", 100);
    service.releaseViewport("caller");
    await respond();
    expect(rawDownloads()).toHaveLength(0);
    expect(service.rawCache.size).toBe(0);
  });

  it("starts no download for a chunk the caller scrolled away from during the wait", async () => {
    const respond = holdMetadata();
    const service = new SeismicQueryService();
    await showChunk(service, "caller", 100);
    await showChunk(service, "caller", 101);
    await respond();
    expect(chunkKeys(service)).toEqual([101]);
    expect(rawDownloads()).toHaveLength(1);
  });

  it("downloads a chunk once when two callers ask for it during the wait", async () => {
    const respond = holdMetadata();
    const service = new SeismicQueryService();
    await showChunk(service, "first", 100);
    await showChunk(service, "second", 100);
    await respond();
    expect(rawDownloads()).toHaveLength(1);
    expect(service.query(chunkView(100)).isLoading).toBe(false);
  });
});

describe("SeismicQueryService loads shared by two callers", () => {
  /**
   * Holds back every data response until `respond` is called, and rejects the canceled ones.
   * `aborted` lists the start times of the canceled requests.
   */
  function holdResponses() {
    mockFetch.mockReset();
    mockRawChunks();
    const serveRaw = mockFetch.getMockImplementation()!;
    const tile = encodeEnvelopeTile(new Int16Array([100]), new Int16Array([200]));
    const serve = async (url: string) => url.includes("dataselect") || url.includes("/station/")
      ? serveRaw(url)
      : { ok: true, status: 200, arrayBuffer: async () => tile };
    let respond: () => void = () => undefined;
    const aborted: string[] = [];
    const released = new Promise<void>(resolve => { respond = resolve; });
    mockFetch.mockImplementation((url: string, options?: { signal?: AbortSignal }) => {
      if (url.includes("/station/")) return serve(url);
      return new Promise((resolve, reject) => {
        options?.signal?.addEventListener("abort", () => {
          aborted.push(new URL(url).searchParams.get("start") ?? url);
          reject(new DOMException("Aborted", "AbortError"));
        });
        released.then(() => resolve(serve(url)));
      });
    });
    return { aborted, respond: () => respond() };
  }

  const chunk100Start = "1970-01-09T08:00:00Z";

  it("cancels a raw download once neither caller shows its chunk", async () => {
    const { aborted } = holdResponses();
    const service = new SeismicQueryService();
    await showChunk(service, "first", 100);
    await showChunk(service, "second", 100); // already loading, so this starts nothing
    await showChunk(service, "first", 101);
    expect(aborted).toEqual([]);
    await showChunk(service, "second", 102);
    expect(aborted).toEqual([chunk100Start]);
    expect(service.rawCache.has(rawCacheKey(stationData, 100))).toBe(false);
  });

  it("cancels a raw download only once every caller showing its chunk is released", async () => {
    const { aborted } = holdResponses();
    const service = new SeismicQueryService();
    await showChunk(service, "first", 100);
    await showChunk(service, "second", 100);
    service.releaseViewport("first");
    expect(aborted).toEqual([]);
    service.releaseViewport("second");
    expect(aborted).toEqual([chunk100Start]);
    expect(service.rawCache.has(rawCacheKey(stationData, 100))).toBe(false);
  });

  it("cancels an envelope tile's fetch once neither caller shows it", async () => {
    const { aborted } = holdResponses();
    const service = new SeismicQueryService();
    const zoomedOut = { ...chunkView(100), pixelWidth: 1 };
    const [tileIndex] = getTileIndicesForViewport(100 * kChunkSeconds, 100 * kChunkSeconds + 600, 1);
    const tileKey = envelopeCacheKey(stationData, 1, tileIndex);
    service.loadViewport("first", zoomedOut);
    service.loadViewport("second", zoomedOut);
    await showChunk(service, "first", 101);
    expect(aborted).toEqual([]);
    expect(service.envelopeCache.get(tileKey)).toBe("loading");
    await showChunk(service, "second", 101);
    expect(aborted).toHaveLength(1);
    expect(service.envelopeCache.has(tileKey)).toBe(false);
  });

  it("finishes loading a raw chunk for one caller when the other scrolls away", async () => {
    const { respond } = holdResponses();
    const service = new SeismicQueryService();
    await showChunk(service, "scroller", 100);
    await showChunk(service, "still", 100); // already loading, so this starts nothing
    await showChunk(service, "scroller", 101);
    respond();
    await new Promise(resolve => setTimeout(resolve, 0));
    const { data, isLoading } = service.query(chunkView(100));
    expect(isLoading).toBe(false);
    expect(data[1]).toHaveLength(600); // the view's 10 minutes at 1 Hz
  });

  it("finishes loading an envelope tile for one caller when the other scrolls away", async () => {
    const { respond } = holdResponses();
    const service = new SeismicQueryService();
    const zoomedOut = { ...chunkView(100), pixelWidth: 1 };
    service.loadViewport("scroller", zoomedOut);
    service.loadViewport("still", zoomedOut);
    await showChunk(service, "scroller", 101);
    respond();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(service.query(zoomedOut).isLoading).toBe(false);
    const [tileIndex] = getTileIndicesForViewport(100 * kChunkSeconds, 100 * kChunkSeconds + 600, 1);
    const entry = service.envelopeCache.get(envelopeCacheKey(stationData, 1, tileIndex));
    expect(entry).toMatchObject({ mins: new Int16Array([100]) });
  });
});
