import { downloadRange, DownloadEvent, DownloaderDeps } from "./seismic-downloader";
import { dayIndex, utcDay } from "./seismic-day";

const RANGE = { network: "AK", station: "K204", location: "", channel: "HNZ",
  startSec: utcDay(2026, 1, 30), endSec: utcDay(2026, 2, 2) }; // 4 days incl: 30, 31, Feb 1, Feb 2

// Availability covering data through the end of the last day (Feb 2 → start of Feb 3).
const AVAILABLE = [{ start: utcDay(2026, 1, 30), end: utcDay(2026, 2, 3) }];

function collect() {
  const events: DownloadEvent[] = [];
  return { events, onEvent: (e: DownloadEvent) => events.push(e) };
}

const d30 = dayIndex(utcDay(2026, 1, 30));
// Jan 30 ends at the start of Jan 31, so a copy of it is settled from the start of Feb 7.
const D30_SETTLED_AT = utcDay(2026, 2, 7);

/** A cache whose only file is Jan 30's, written at the given time. */
function cacheWithD30(writtenAt: number): DownloaderDeps["cache"] {
  return {
    dayWrittenAt: async (_s, day) => day === d30 ? writtenAt : null,
    writeDayChunk: async () => {},
  };
}

function makeDeps(overrides: Partial<DownloaderDeps> = {}): DownloaderDeps {
  const written = new Set<number>();
  return {
    fetchAvailability: async () => AVAILABLE,
    fetchRaw: async () => new ArrayBuffer(1),
    cache: {
      dayWrittenAt: async () => null,
      writeDayChunk: async (_s, day) => { written.add(day); },
    },
    ...overrides,
  };
}

describe("downloadRange", () => {
  it("downloads all available, uncached days and emits dayWritten + done", async () => {
    const deps = makeDeps();
    const { events, onEvent } = collect();
    await downloadRange(deps, RANGE, onEvent);

    const written = events.filter(e => e.type === "dayWritten").map(e => (e as any).day).sort();
    expect(written).toEqual([
      dayIndex(utcDay(2026, 1, 30)), dayIndex(utcDay(2026, 1, 31)),
      dayIndex(utcDay(2026, 2, 1)), dayIndex(utcDay(2026, 2, 2)),
    ]);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("reports the byte size of each freshly-written day", async () => {
    const deps = makeDeps({ fetchRaw: async () => new ArrayBuffer(512) });
    const { events, onEvent } = collect();
    await downloadRange(deps, RANGE, onEvent);

    const written = events.filter(e => e.type === "dayWritten");
    expect(written).toHaveLength(4);
    expect(written.every(e => (e as any).bytes === 512)).toBe(true);
  });

  it("omits the byte size for an already-cached day", async () => {
    const deps = makeDeps({ cache: cacheWithD30(D30_SETTLED_AT) });
    const { events, onEvent } = collect();
    await downloadRange(deps, RANGE, onEvent);

    const cachedEvent = events.find(e => e.type === "dayWritten" && (e as any).day === d30);
    expect((cachedEvent as any).bytes).toBeUndefined();
  });

  it("skips a day whose file was written a week after the day ended, and reports it as ready", async () => {
    const fetchRaw = jest.fn(async () => new ArrayBuffer(1));
    const deps = makeDeps({ fetchRaw, cache: cacheWithD30(D30_SETTLED_AT) });
    const { events, onEvent } = collect();
    await downloadRange(deps, RANGE, onEvent);

    // d30 is reported ready without a fetch
    expect(fetchRaw).toHaveBeenCalledTimes(3);
    expect(fetchRaw).not.toHaveBeenCalledWith(
      expect.objectContaining({ startTime: "2026-01-30T00:00:00.000Z" }), undefined);
    expect(events.some(e => e.type === "dayWritten" && (e as any).day === d30)).toBe(true);
    expect(events).toContainEqual({ type: "progress", completed: 1, total: 4 });
    expect(events).toContainEqual({ type: "progress", completed: 4, total: 4 });
  });

  // An unsettled file is reused for an hour after it was written.
  it.each([
    ["reuses", "just under an hour", 3599, 3],
    ["downloads again", "an hour", 3600, 4],
  ])("%s an unsettled file written %s ago", async (_action, _label, age, fetches) => {
    const writtenAt = D30_SETTLED_AT - 1;
    const now = jest.spyOn(Date, "now").mockReturnValue((writtenAt + age) * 1000);
    const fetchRaw = jest.fn(async () => new ArrayBuffer(1));
    const { events, onEvent } = collect();
    await downloadRange(makeDeps({ fetchRaw, cache: cacheWithD30(writtenAt) }), RANGE, onEvent);
    now.mockRestore();

    expect(fetchRaw).toHaveBeenCalledTimes(fetches);
    expect(events.filter(e => e.type === "dayWritten")).toHaveLength(4);
  });

  it("downloads a day again when its file was written less than a week after the day ended", async () => {
    const fetchRaw = jest.fn(async () => new ArrayBuffer(512));
    const writeDayChunk = jest.fn(async () => {});
    const deps = makeDeps({ fetchRaw, cache: { ...cacheWithD30(D30_SETTLED_AT - 1), writeDayChunk } });
    const { events, onEvent } = collect();
    await downloadRange(deps, RANGE, onEvent);

    expect(fetchRaw).toHaveBeenCalledWith(
      expect.objectContaining({ startTime: "2026-01-30T00:00:00.000Z" }), undefined);
    expect(writeDayChunk).toHaveBeenCalledWith(expect.anything(), d30, expect.anything());
    expect(events.filter(e => e.type === "dayWritten" && (e as any).day === d30))
      .toEqual([{ type: "dayWritten", day: d30, bytes: 512 }]);
  });

  describe("when a day with an unsettled file can't be downloaded again", () => {
    const JAN_30 = { ...RANGE, endSec: utcDay(2026, 1, 30) }; // one day
    const unsettledCache = cacheWithD30(D30_SETTLED_AT - 1);
    let warn: jest.SpyInstance;
    beforeEach(() => { warn = jest.spyOn(console, "warn").mockImplementation(() => {}); });
    afterEach(() => warn.mockRestore());

    it("reports the earlier file as ready after the retries fail", async () => {
      const fetchRaw = jest.fn(async () => { throw new Error("boom"); });
      const { events, onEvent } = collect();
      await downloadRange(makeDeps({ fetchRaw, cache: unsettledCache }), { ...JAN_30, maxRetries: 2 }, onEvent);

      expect(fetchRaw).toHaveBeenCalledTimes(2);
      expect(events).toEqual([
        { type: "dayWritten", day: d30, earlierFile: true },
        { type: "progress", completed: 1, total: 1 },
        { type: "done" },
      ]);
      expect(warn.mock.calls.map(args => args.join(" "))).toEqual([expect.stringContaining("boom")]);
    });

    it("reports the earlier file as ready when the reply is empty", async () => {
      const writeDayChunk = jest.fn(async () => {});
      const deps = makeDeps({
        fetchRaw: async () => new ArrayBuffer(0), cache: { ...unsettledCache, writeDayChunk }
      });
      const { events, onEvent } = collect();
      await downloadRange(deps, JAN_30, onEvent);

      expect(writeDayChunk).not.toHaveBeenCalled();
      expect(events).toEqual([
        { type: "dayWritten", day: d30, earlierFile: true },
        { type: "progress", completed: 1, total: 1 },
        { type: "done" },
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it("doesn't report the earlier file as ready when the run is canceled", async () => {
      const controller = new AbortController();
      const fetchRaw = jest.fn(async () => { controller.abort(); throw new Error("aborted"); });
      const { events, onEvent } = collect();
      const params = { ...JAN_30, maxRetries: 1, signal: controller.signal };
      await downloadRange(makeDeps({ fetchRaw, cache: unsettledCache }), params, onEvent);

      expect(events.some(e => e.type === "dayWritten")).toBe(false);
    });

    it("reports nothing for the day when the run is canceled and the reply is then empty", async () => {
      const controller = new AbortController();
      const fetchRaw = jest.fn(async () => { controller.abort(); return new ArrayBuffer(0); });
      const { events, onEvent } = collect();
      const params = { ...JAN_30, signal: controller.signal };
      await downloadRange(makeDeps({ fetchRaw, cache: unsettledCache }), params, onEvent);

      expect(events).toEqual([{ type: "done" }]);
    });
  });

  it("emits dayEmpty for days with no availability and never fetches them", async () => {
    const d31 = dayIndex(utcDay(2026, 1, 31));
    const fetchRaw = jest.fn(async () => new ArrayBuffer(1));
    const deps = makeDeps({
      fetchRaw,
      // Available only for the 30th and the 1st–2nd; the 31st is a gap
      fetchAvailability: async () => [
        { start: utcDay(2026, 1, 30), end: utcDay(2026, 1, 31) },
        { start: utcDay(2026, 2, 1), end: utcDay(2026, 2, 3) },
      ],
    });
    const { events, onEvent } = collect();
    await downloadRange(deps, RANGE, onEvent);

    expect(events.some(e => e.type === "dayEmpty" && (e as any).day === d31)).toBe(true);
    expect(fetchRaw).toHaveBeenCalledTimes(3); // not the 31st
  });

  it("emits dayEmpty and does not cache a day whose fetch returns no data (0 bytes)", async () => {
    const d31 = dayIndex(utcDay(2026, 1, 31));
    // The 31st has no waveform data: dataselect answers 204, so fetchRaw yields 0 bytes.
    const fetchRaw = jest.fn(async (q: any) =>
      new Date(q.startTime).getTime() / 1000 === utcDay(2026, 1, 31)
        ? new ArrayBuffer(0)
        : new ArrayBuffer(1));
    const writeDayChunk = jest.fn(async () => {});
    const deps = makeDeps({
      fetchRaw,
      cache: { dayWrittenAt: async () => null, writeDayChunk },
    });
    const { events, onEvent } = collect();
    await downloadRange(deps, RANGE, onEvent);

    // Reported empty, never written, and never counted as a written day.
    expect(events.some(e => e.type === "dayEmpty" && (e as any).day === d31)).toBe(true);
    expect(events.some(e => e.type === "dayWritten" && (e as any).day === d31)).toBe(false);
    expect(writeDayChunk).not.toHaveBeenCalledWith(expect.anything(), d31, expect.anything());
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("fetches the final day when the range ends on it (availability window must cover the whole day)", async () => {
    // Mimic the real endpoint: it only reports availability within the requested window.
    const dataStart = utcDay(2026, 1, 30), dataEnd = utcDay(2026, 2, 3); // station has data through Feb 2
    const fetchAvailability = jest.fn(async (q: any) => {
      const qStart = new Date(q.startTime).getTime() / 1000;
      const qEnd = new Date(q.endTime).getTime() / 1000;
      const start = Math.max(qStart, dataStart);
      const end = Math.min(qEnd, dataEnd);
      return end > start ? [{ start, end }] : [];
    });
    const fetchRaw = jest.fn(async () => new ArrayBuffer(1));
    const { events, onEvent } = collect();
    // endSec is midnight of the last wanted day (Feb 2), as the admin and tile pass it.
    await downloadRange(makeDeps({ fetchAvailability, fetchRaw }), { ...RANGE, endSec: utcDay(2026, 2, 2) }, onEvent);

    const feb2 = dayIndex(utcDay(2026, 2, 2));
    expect(events.some(e => e.type === "dayWritten" && (e as any).day === feb2)).toBe(true);
    expect(events.some(e => e.type === "dayEmpty" && (e as any).day === feb2)).toBe(false);
  });

  it("retries a failing day up to maxRetries, then emits dayError", async () => {
    let calls = 0;
    const fetchRaw = jest.fn(async () => { calls++; throw new Error("boom"); });
    const deps = makeDeps({
      fetchRaw,
      fetchAvailability: async () => [{ start: utcDay(2026, 1, 30), end: utcDay(2026, 1, 31) }],
    });
    const { events, onEvent } = collect();
    await downloadRange(deps, { ...RANGE, maxRetries: 3 }, onEvent);

    expect(calls).toBe(3);
    expect(events.some(e => e.type === "dayError")).toBe(true);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("never exceeds the concurrency limit", async () => {
    let active = 0, maxActive = 0;
    const fetchRaw = jest.fn(async () => {
      active++; maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 5));
      active--; return new ArrayBuffer(1);
    });
    const deps = makeDeps({ fetchRaw });
    const { onEvent } = collect();
    await downloadRange(deps, { ...RANGE, concurrency: 2 }, onEvent);
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it("emits a top-level error if availability fails", async () => {
    const deps = makeDeps({ fetchAvailability: async () => { throw new Error("no avail"); } });
    const { events, onEvent } = collect();
    await downloadRange(deps, RANGE, onEvent);
    expect(events.some(e => e.type === "error")).toBe(true);
  });
});
