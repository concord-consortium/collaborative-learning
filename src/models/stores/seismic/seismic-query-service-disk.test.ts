import { DateTime } from "luxon";
import { joinRecords, makeMiniseedRecord } from "../../../../shared/seismic/miniseed-test-record";
import { dayIndex, utcDay } from "../../../../shared/seismic/seismic-day";
import { RawSegment, SeismicViewportParams } from "../../../../shared/seismic/seismic-types";
import { SeismicQueryService, SeismicQueryServiceOptions, rawCacheKey } from "./seismic-query-service";

const stationData = { network: "AK", station: "K204", channel: "HNZ" };
const kDayStart = utcDay(2026, 2, 1);
const kSettled = kDayStart + 8 * 86400; // exactly a week after the day ended
const S = kDayStart + 7200;
const count = (from: number, length: number) => Array.from({ length }, (_, i) => from + i);
const flush = () => new Promise(resolve => setTimeout(resolve, 10));
// 20 seconds of samples at 10 Hz. The second record crosses S, where two chunks meet.
const dayFile = joinRecords(
  makeMiniseedRecord(S - 15, 10, count(0, 100)), makeMiniseedRecord(S - 5, 10, count(100, 100))
);

const mockFetch = jest.fn();
global.fetch = mockFetch;
const dataRequests = () =>
  mockFetch.mock.calls.map(([url]) => url as string).filter(url => url.includes("dataselect"));

function makeService(dayCache: Partial<SeismicQueryServiceOptions["dayCache"]>) {
  return new SeismicQueryService({
    dayCache: { dayWrittenAt: async () => kSettled, readDayChunk: async () => dayFile, ...dayCache }
  });
}
const view = (startSec: number, endSec: number): SeismicViewportParams => ({
  stationData, pixelWidth: 1000,
  startTime: DateTime.fromSeconds(startSec, { zone: "utc" }), endTime: DateTime.fromSeconds(endSec, { zone: "utc" })
});

describe("SeismicQueryService day files", () => {
  afterEach(() => jest.restoreAllMocks());

  beforeEach(() => {
    mockFetch.mockReset();
    // The network serves one record of 100 samples, all 7, at the start of the requested range.
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/station/")) return { ok: true, text: async () => "" };
      const startSec = DateTime.fromISO(new URL(url).searchParams.get("start")!).toSeconds();
      const body = joinRecords(makeMiniseedRecord(startSec, 10, new Array(100).fill(7)));
      return { ok: true, status: 200, arrayBuffer: async () => body };
    });
  });

  it("loads chunks from a day file, without repeating samples where they meet", async () => {
    const readDayChunk = jest.fn(async () => dayFile);
    const service = makeService({ readDayChunk });
    const params = view(S - 60, S + 60);
    service.loadViewport("caller", params);
    await flush();
    const { data, isLoading } = service.query(params);
    expect(isLoading).toBe(false);
    expect(data[1]).toEqual(count(0, 200));
    expect(readDayChunk.mock.calls).toEqual([[stationData, dayIndex(kDayStart)], [stationData, dayIndex(kDayStart)]]);
    expect(service.rawCache.get(rawCacheKey(stationData, S / 7200)))
      .toMatchObject([{ startTime: S, sampleRate: 10 }]);
    expect(dataRequests()).toEqual([]);
  });

  it("gives a sample on the edge between chunks to the later chunk, despite rounding", async () => {
    // At 40 Hz the second sample falls on S. Computed from the record's start, its index is a hair over 1.
    const service = makeService({
      readDayChunk: async () => joinRecords(makeMiniseedRecord(S - 0.025, 40, count(0, 100)))
    });
    const params = view(S - 60, S + 60);
    service.loadViewport("caller", params);
    await flush();
    expect(service.query(params).data[1]).toEqual(count(0, 100));
    const [laterSegment] = service.rawCache.get(rawCacheKey(stationData, S / 7200)) as RawSegment[];
    expect(laterSegment.startTime).toBeCloseTo(S, 6);
    expect(laterSegment.samples[0]).toBe(1);
  });

  it.each<[string, Partial<SeismicQueryServiceOptions["dayCache"]>, boolean]>([
    ["there is no day file", { dayWrittenAt: async () => null }, false],
    ["the day file was written too soon", { dayWrittenAt: async () => kSettled - 1 }, false],
    ["the day file has nothing in the chunk", {
      readDayChunk: async () => joinRecords(makeMiniseedRecord(S + 7200, 10, count(0, 100)))
    }, false],
    ["the day file can't be read", { readDayChunk: async () => new ArrayBuffer(512) }, true],
    ["the day file can't be opened", { readDayChunk: async () => { throw new Error("locked"); } }, true],
    ["disk storage isn't available", { dayWrittenAt: async () => { throw new TypeError("no OPFS"); } }, false],
  ])("downloads the chunk when %s", async (_label, dayCache, warns) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const service = makeService(dayCache);
    const params = view(S, S + 60);
    service.loadViewport("caller", params);
    await flush();
    expect(dataRequests()).toHaveLength(1);
    expect(service.query(params).data[1]).toEqual(new Array(100).fill(7));
    expect(warn).toHaveBeenCalledTimes(warns ? 1 : 0);
  });

  it("uses a day's file only for that day's chunks in a view that crosses midnight", async () => {
    const midnight = kDayStart + 86400;
    const firstDay = dayIndex(kDayStart);
    const readDayChunk = jest.fn(async () => joinRecords(makeMiniseedRecord(midnight - 10, 10, count(0, 100))));
    const service = makeService({
      dayWrittenAt: async (_station, day) => day === firstDay ? kSettled : null,
      readDayChunk,
    });
    const params = view(midnight - 60, midnight + 60);
    service.loadViewport("caller", params);
    await flush();
    expect(readDayChunk.mock.calls).toEqual([[stationData, firstDay]]);
    expect(dataRequests()).toHaveLength(1);
    expect(service.query(params).data[1]).toEqual([...count(0, 100), ...new Array(100).fill(7)]);
  });

  it("doesn't download a chunk the user scrolled past during the disk read", async () => {
    let finishRead: (value: number | null) => void = () => undefined;
    const firstDay = dayIndex(kDayStart);
    const service = makeService({
      dayWrittenAt: (_station, day) =>
        day === firstDay ? new Promise(resolve => { finishRead = resolve; }) : Promise.resolve(null),
    });
    service.loadViewport("caller", view(S, S + 60));
    await flush();
    service.loadViewport("caller", view(S + 86400, S + 86460));
    finishRead(null);
    await flush();
    expect(dataRequests()).toHaveLength(1);
    expect(dataRequests()[0]).toContain("start=2026-02-02");
    expect(service.rawCache.has(rawCacheKey(stationData, S / 7200))).toBe(false);
  });

  it("doesn't read the day file of a chunk the user scrolled past", async () => {
    let finishLookup: (value: number | null) => void = () => undefined;
    const firstDay = dayIndex(kDayStart);
    const readDayChunk = jest.fn(async () => dayFile);
    const service = makeService({
      dayWrittenAt: (_station, day) =>
        day === firstDay ? new Promise(resolve => { finishLookup = resolve; }) : Promise.resolve(null),
      readDayChunk,
    });
    service.loadViewport("caller", view(S, S + 60));
    await flush();
    service.loadViewport("caller", view(S + 86400, S + 86460));
    finishLookup(kSettled);
    await flush();
    expect(readDayChunk).not.toHaveBeenCalled();
  });

  it("can still cancel a chunk's second load after its first, canceled load finishes", async () => {
    const reads: Array<(value: number | null) => void> = [];
    const firstDay = dayIndex(kDayStart);
    const service = makeService({
      dayWrittenAt: (_station, day) =>
        day === firstDay ? new Promise(resolve => { reads.push(resolve); }) : Promise.resolve(null),
    });
    const show = async (startSec: number) => {
      service.loadViewport("caller", view(startSec, startSec + 60));
      await flush();
    };
    await show(S);
    await show(S + 86400);
    await show(S);
    expect(reads).toHaveLength(2);
    reads[0](null); // the first load ends while the second is still reading
    await flush();
    await show(S + 86400);
    reads[1](null);
    await flush();
    expect(dataRequests()).toHaveLength(1);
    expect(dataRequests()[0]).toContain("start=2026-02-02");
  });
});
