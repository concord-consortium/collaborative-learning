import { RAW_DATA_SETTLE_SECONDS, UNSETTLED_FILE_REUSE_SECONDS } from "../../../../shared/seismic/raw-data-settle";
import { dayRange, SECONDS_PER_DAY } from "../../../../shared/seismic/seismic-day";
import { SeismicModelRunner } from "../../../../shared/seismic/models/seismic-model-runner";
import { ModelMetadata } from "../../../../shared/seismic/models/seismic-model-types";
import { StationData, TimeRange } from "../../../../shared/seismic/seismic-types";
import { DETECTION_THRESHOLD, processUncoveredRanges } from "./seismic-coverage-processor";
import { FakeDownloadService, makeFakeDownloadService, makeFakeModelRunner } from "./seismic-coverage-test-fakes";
import { DONE } from "./seismic-download-service";
import { getUncoveredRanges, markCovered, writeEvents } from "./seismic-event-service";

jest.mock("./seismic-event-service", () =>
  jest.requireActual("./seismic-coverage-test-fakes").makeEventServiceMock());
jest.mock("seisplotjs", () => {
  const actual = jest.requireActual("seisplotjs");
  return {
    ...actual,
    miniseed: {
      ...actual.miniseed,
      parseDataRecords: jest.fn(() => []),
      merge: jest.fn(() => ({ segments: [] })),
    },
  };
});

describe("processUncoveredRanges", () => {
  const feb1Sec = Date.UTC(2026, 1, 1) / 1000;
  const feb1Day = feb1Sec / SECONDS_PER_DAY;
  // Three full UTC days: Feb 1–3
  const threeDayRange: TimeRange = { start: feb1Sec, end: feb1Sec + 3 * SECONDS_PER_DAY };

  const station: StationData = { network: "AK", station: "K204", location: "", channel: "HNZ" };

  const metadata: ModelMetadata = {
    $schema: "https://collaborative-learning.concord.org/schemas/seismic-model/v1.json",
    id: "compact-v1",
    architecture: "compact",
    class_names: ["Noise", "Earthquake"],
    sampling_rate: 100,
    window_duration: 60,
    instrument_types: ["H"],
    weightsUrl: "",
  };

  const makeEvent = (windowStart: number, eventType = "earthquake") => ({
    windowStart, windowEnd: windowStart + 60000, eventType, confidence: 0.9
  });

  function makeOptions(fakeService: FakeDownloadService, runner = makeFakeModelRunner()) {
    return {
      stationData: station,
      metadata,
      range: threeDayRange,
      downloadService: fakeService,
      createRunner: () => runner as unknown as SeismicModelRunner,
    };
  }

  beforeEach(() => {
    (getUncoveredRanges as jest.Mock).mockClear();
    (writeEvents as jest.Mock).mockClear();
    (markCovered as jest.Mock).mockClear();
  });

  it("passes the exact span bounds to ensureRange for a single span (inclusive endSec)", async () => {
    const fakeService = makeFakeDownloadService([feb1Day, feb1Day + 1, feb1Day + 2]);
    const runner = makeFakeModelRunner();
    const result = await processUncoveredRanges({
      ...makeOptions(fakeService, runner),
      uncovered: [threeDayRange],
    });

    expect(fakeService.ensureRange).toHaveBeenCalledTimes(1);
    expect(fakeService.ensureRange).toHaveBeenCalledWith(
      expect.objectContaining({ startSec: feb1Sec, endSec: feb1Sec + 2 * SECONDS_PER_DAY }));
    expect(runner.processChunk).toHaveBeenCalledTimes(3);
    expect(runner.processChunk).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), DETECTION_THRESHOLD);
    expect(result).toEqual({ processed: 3, skipped: 0, total: 3 });
  });

  it("forwards the proxy option to the download service", async () => {
    const fakeService = makeFakeDownloadService([feb1Day]);
    await processUncoveredRanges({
      ...makeOptions(fakeService),
      uncovered: [threeDayRange],
      proxy: true,
    });
    expect(fakeService.ensureRange).toHaveBeenCalledWith(expect.objectContaining({ proxy: true }));
  });

  it("passes no proxy preference by default, preserving the URL-param fallback", async () => {
    const fakeService = makeFakeDownloadService([feb1Day]);
    await processUncoveredRanges({ ...makeOptions(fakeService), uncovered: [threeDayRange] });
    expect(fakeService.ensureRange.mock.calls[0][0].proxy).toBeUndefined();
  });

  it("downloads each uncovered span separately with its own exact bounds", async () => {
    // Feb 1 and Feb 3 uncovered; Feb 2 covered
    const feb3Sec = feb1Sec + 2 * SECONDS_PER_DAY;
    const fakeService = makeFakeDownloadService([feb1Day, feb1Day + 2]);
    const runner = makeFakeModelRunner();
    const result = await processUncoveredRanges({
      ...makeOptions(fakeService, runner),
      uncovered: [
        { start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY },
        { start: feb3Sec, end: feb3Sec + SECONDS_PER_DAY },
      ],
    });

    expect(fakeService.ensureRange).toHaveBeenCalledTimes(2);
    expect(fakeService.ensureRange).toHaveBeenNthCalledWith(1,
      expect.objectContaining({ startSec: feb1Sec, endSec: feb1Sec }));
    expect(fakeService.ensureRange).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ startSec: feb3Sec, endSec: feb3Sec }));
    expect(runner.processChunk).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ processed: 2, skipped: 0, total: 2 });
  });

  it("persists each processed day's events before marking it covered, and forwards them", async () => {
    const fakeService = makeFakeDownloadService([feb1Day]);
    const runner = makeFakeModelRunner();
    const evt = makeEvent(Date.UTC(2026, 1, 1, 1));
    runner.processChunk.mockImplementation(async (_seismogram: any, callbacks: any) => {
      callbacks.onEvents([evt]);
      return [];
    });
    const onEvents = jest.fn();
    await processUncoveredRanges({
      ...makeOptions(fakeService, runner),
      uncovered: [{ start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY }],
      onEvents,
    });

    expect(onEvents).toHaveBeenCalledWith([evt]);
    expect(writeEvents).toHaveBeenCalledTimes(1);
    expect(writeEvents).toHaveBeenCalledWith(station, "compact-v1", [evt], true);
    expect(markCovered).toHaveBeenCalledTimes(1);
    expect(markCovered).toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day), true);
    expect((writeEvents as jest.Mock).mock.invocationCallOrder[0])
      .toBeLessThan((markCovered as jest.Mock).mock.invocationCallOrder[0]);
  });

  describe("settled and provisional results", () => {
    const feb1SettledSec = dayRange(feb1Day).end + RAW_DATA_SETTLE_SECONDS + UNSETTLED_FILE_REUSE_SECONDS;

    afterEach(() => jest.restoreAllMocks());

    it("saves an unsettled day's events and coverage as provisional, including an empty day's", async () => {
      // One second before Feb 1's results count as settled; Feb 2 is a day further off.
      jest.spyOn(Date, "now").mockReturnValue((feb1SettledSec - 1) * 1000);
      const fakeService = makeFakeDownloadService([feb1Day]);
      fakeService.emptyDays.push(feb1Day + 1);
      const runner = makeFakeModelRunner();
      const evt = makeEvent(Date.UTC(2026, 1, 1, 1));
      runner.processChunk.mockImplementation(async (_seismogram: any, callbacks: any) => {
        callbacks.onEvents([evt]);
        return [];
      });
      await processUncoveredRanges({ ...makeOptions(fakeService, runner), uncovered: [threeDayRange] });

      expect(writeEvents).toHaveBeenCalledWith(station, "compact-v1", [evt], false);
      expect(markCovered).toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day), false);
      expect(markCovered).toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day + 1), false);
    });

    it("decides for each day of a run whether its events and coverage are settled", async () => {
      // Feb 1 has just settled; Feb 2 is a day short of it.
      jest.spyOn(Date, "now").mockReturnValue(feb1SettledSec * 1000);
      const fakeService = makeFakeDownloadService([feb1Day, feb1Day + 1]);
      const runner = makeFakeModelRunner();
      const evt = makeEvent(Date.UTC(2026, 1, 1, 1));
      runner.processChunk.mockImplementation(async (_seismogram: any, callbacks: any) => {
        callbacks.onEvents([evt]);
        return [];
      });
      await processUncoveredRanges({ ...makeOptions(fakeService, runner), uncovered: [threeDayRange] });

      expect((writeEvents as jest.Mock).mock.calls.map(call => call[3])).toEqual([true, false]);
      expect(markCovered).toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day), true);
      expect(markCovered).toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day + 1), false);
    });
  });

  describe("when a settled day's results may still come from unsettled data", () => {
    const feb1SettledSec = dayRange(feb1Day).end + RAW_DATA_SETTLE_SECONDS + UNSETTLED_FILE_REUSE_SECONDS;
    const feb1Range = { start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY };

    afterEach(() => jest.restoreAllMocks());

    it("saves them as provisional if the day's file couldn't be downloaded again", async () => {
      jest.spyOn(Date, "now").mockReturnValue((feb1SettledSec + SECONDS_PER_DAY) * 1000);
      const fakeService = makeFakeDownloadService([feb1Day]);
      fakeService.usedEarlierFile.mockImplementation(day => day === feb1Day);
      await processUncoveredRanges({ ...makeOptions(fakeService), uncovered: [feb1Range] });

      expect(markCovered).toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day), false);
    });

    it("saves them as provisional if the day settled only after its download started", async () => {
      const now = jest.spyOn(Date, "now").mockReturnValue((feb1SettledSec - 1) * 1000);
      const fakeService = makeFakeDownloadService([feb1Day]);
      // The run takes a day, so the day has settled by the time its results are saved.
      const ensureRange = fakeService.ensureRange.getMockImplementation()!;
      fakeService.ensureRange.mockImplementation(params => {
        ensureRange(params);
        now.mockReturnValue((feb1SettledSec + SECONDS_PER_DAY) * 1000);
      });
      await processUncoveredRanges({ ...makeOptions(fakeService), uncovered: [feb1Range] });

      expect(markCovered).toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day), false);
    });
  });

  it("marks empty days covered without writing events, and skips errored days entirely", async () => {
    // Feb 1 has data, Feb 2 is empty, Feb 3 errors
    const fakeService = makeFakeDownloadService([feb1Day]);
    fakeService.emptyDays.push(feb1Day + 1);
    fakeService.erroredDays.push(feb1Day + 2);
    const runner = makeFakeModelRunner();
    const result = await processUncoveredRanges({
      ...makeOptions(fakeService, runner),
      uncovered: [threeDayRange],
    });

    expect(writeEvents).not.toHaveBeenCalled();
    expect(markCovered).toHaveBeenCalledTimes(2);
    expect(markCovered).toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day), true);
    expect(markCovered).toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day + 1), true);
    expect(markCovered).not.toHaveBeenCalledWith(station, "compact-v1", dayRange(feb1Day + 2), expect.anything());
    expect(result).toEqual({ processed: 1, skipped: 2, total: 3 });
  });

  it("notifies onDayCovered for processed and empty days but never errored days", async () => {
    // Feb 1 has data, Feb 2 is empty, Feb 3 errors
    const fakeService = makeFakeDownloadService([feb1Day]);
    fakeService.emptyDays.push(feb1Day + 1);
    fakeService.erroredDays.push(feb1Day + 2);
    const onDayCovered = jest.fn();
    await processUncoveredRanges({
      ...makeOptions(fakeService),
      uncovered: [threeDayRange],
      onDayCovered,
    });

    expect(onDayCovered.mock.calls.map(c => c[0]).sort()).toEqual([feb1Day, feb1Day + 1]);
  });

  it("reports each landed day through onDayDownloaded with its byte count", async () => {
    const fakeService = makeFakeDownloadService([feb1Day, feb1Day + 1]);
    fakeService.bytesForDay.mockImplementation((d: number) => (d === feb1Day ? 500 : 0));
    const onDayDownloaded = jest.fn();
    await processUncoveredRanges({
      ...makeOptions(fakeService),
      uncovered: [threeDayRange],
      onDayDownloaded,
    });

    expect(onDayDownloaded.mock.calls).toEqual([[feb1Day, 500], [feb1Day + 1, 0]]);
  });

  it("does not notify onDayCovered when marking coverage fails", async () => {
    (markCovered as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    const fakeService = makeFakeDownloadService([feb1Day]);
    const onDayCovered = jest.fn();
    const result = await processUncoveredRanges({
      ...makeOptions(fakeService),
      uncovered: [{ start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY }],
      onDayCovered,
    });

    expect(onDayCovered).not.toHaveBeenCalled();
    // Persistence is best-effort: the run itself still succeeds.
    expect(result).toEqual({ processed: 1, skipped: 0, total: 1 });
  });

  it("does not notify onDayCovered when writing events fails", async () => {
    (writeEvents as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    const fakeService = makeFakeDownloadService([feb1Day]);
    const runner = makeFakeModelRunner();
    runner.processChunk.mockImplementation(async (_seismogram: any, callbacks: any) => {
      callbacks.onEvents([makeEvent(Date.UTC(2026, 1, 1, 1))]);
      return [];
    });
    const onDayCovered = jest.fn();
    await processUncoveredRanges({
      ...makeOptions(fakeService, runner),
      uncovered: [{ start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY }],
      onDayCovered,
    });

    expect(onDayCovered).not.toHaveBeenCalled();
    // A failed event write must not be hidden behind an already-covered day.
    expect(markCovered).not.toHaveBeenCalled();
  });

  it("never calls getUncoveredRanges when uncovered ranges are provided", async () => {
    const fakeService = makeFakeDownloadService([feb1Day]);
    await processUncoveredRanges({
      ...makeOptions(fakeService),
      uncovered: [{ start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY }],
    });

    expect(getUncoveredRanges).not.toHaveBeenCalled();
  });

  it("fetches uncovered ranges itself when none are provided", async () => {
    (getUncoveredRanges as jest.Mock).mockResolvedValueOnce(
      [{ start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY }]);
    const fakeService = makeFakeDownloadService([feb1Day]);
    const runner = makeFakeModelRunner();
    const result = await processUncoveredRanges(makeOptions(fakeService, runner));

    expect(getUncoveredRanges).toHaveBeenCalledTimes(1);
    expect(getUncoveredRanges).toHaveBeenCalledWith(station, "compact-v1", threeDayRange);
    expect(result).toEqual({ processed: 1, skipped: 0, total: 1 });
  });

  it("rejects when fetching uncovered ranges fails and none were provided", async () => {
    (getUncoveredRanges as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    const fakeService = makeFakeDownloadService([feb1Day]);

    await expect(processUncoveredRanges(makeOptions(fakeService))).rejects.toThrow("offline");
    expect(fakeService.ensureRange).not.toHaveBeenCalled();
  });

  it("reports progress through onProgress, ending at (total, total)", async () => {
    // Two processed days and one empty day → total 3
    const fakeService = makeFakeDownloadService([feb1Day, feb1Day + 1]);
    fakeService.emptyDays.push(feb1Day + 2);
    const onProgress = jest.fn();
    const result = await processUncoveredRanges({
      ...makeOptions(fakeService),
      uncovered: [threeDayRange],
      onProgress,
    });

    expect(onProgress).toHaveBeenCalledWith(0, 3);
    expect(onProgress).toHaveBeenLastCalledWith(3, 3);
    expect(result).toEqual({ processed: 2, skipped: 1, total: 3 });
  });

  it("disposes the runner on success", async () => {
    const fakeService = makeFakeDownloadService([feb1Day]);
    const runner = makeFakeModelRunner();
    await processUncoveredRanges({
      ...makeOptions(fakeService, runner),
      uncovered: [{ start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY }],
    });

    expect(runner.loadModel).toHaveBeenCalledWith(metadata);
    expect(runner.dispose).toHaveBeenCalledTimes(1);
  });

  it("cancels the download service when processChunk throws mid-span", async () => {
    const fakeService = makeFakeDownloadService([feb1Day]);
    const runner = makeFakeModelRunner();
    runner.processChunk.mockRejectedValueOnce(new Error("boom"));

    await expect(processUncoveredRanges({
      ...makeOptions(fakeService, runner),
      uncovered: [{ start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY }],
    })).rejects.toThrow("boom");
    expect(fakeService.cancel).toHaveBeenCalled();
  });

  it("returns without creating a runner when there are no uncovered spans", async () => {
    const fakeService = makeFakeDownloadService([]);
    const createRunner = jest.fn();
    const onProgress = jest.fn();
    const result = await processUncoveredRanges({
      ...makeOptions(fakeService),
      uncovered: [],
      createRunner,
      onProgress,
    });

    expect(createRunner).not.toHaveBeenCalled();
    expect(fakeService.ensureRange).not.toHaveBeenCalled();
    expect(onProgress).toHaveBeenCalledWith(0, 0);
    expect(result).toEqual({ processed: 0, skipped: 0, total: 0 });
  });

  it("disposes the runner and propagates the error when processChunk throws", async () => {
    const fakeService = makeFakeDownloadService([feb1Day]);
    const runner = makeFakeModelRunner();
    runner.processChunk.mockRejectedValueOnce(new Error("boom"));

    await expect(processUncoveredRanges({
      ...makeOptions(fakeService, runner),
      uncovered: [{ start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY }],
    })).rejects.toThrow("boom");
    expect(runner.dispose).toHaveBeenCalledTimes(1);
  });

  describe("abort signal", () => {
    it("returns without creating a runner when already aborted", async () => {
      const fakeService = makeFakeDownloadService([feb1Day]);
      const createRunner = jest.fn();
      const controller = new AbortController();
      controller.abort();
      const result = await processUncoveredRanges({
        ...makeOptions(fakeService),
        uncovered: [threeDayRange],
        createRunner,
        signal: controller.signal,
      });

      expect(createRunner).not.toHaveBeenCalled();
      expect(fakeService.ensureRange).not.toHaveBeenCalled();
      expect(result).toEqual({ processed: 0, skipped: 0, total: 3 });
    });

    it("finishes and persists the day in progress, then stops", async () => {
      const fakeService = makeFakeDownloadService([feb1Day, feb1Day + 1, feb1Day + 2]);
      const runner = makeFakeModelRunner();
      const controller = new AbortController();
      let cancelledOnAbort = false;
      runner.processChunk.mockImplementationOnce(async () => {
        controller.abort();
        cancelledOnAbort = fakeService.cancel.mock.calls.length > 0;
        return [];
      });
      const result = await processUncoveredRanges({
        ...makeOptions(fakeService, runner),
        uncovered: [threeDayRange],
        signal: controller.signal,
      });

      expect(runner.processChunk).toHaveBeenCalledTimes(1);
      expect(markCovered).toHaveBeenCalledTimes(1);
      expect(markCovered).toHaveBeenCalledWith(station, metadata.id, dayRange(feb1Day), true);
      expect(cancelledOnAbort).toBe(true);
      expect(runner.dispose).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ processed: 1, skipped: 0, total: 3 });
    });

    it("skips the remaining spans", async () => {
      const feb3Sec = feb1Sec + 2 * SECONDS_PER_DAY;
      const fakeService = makeFakeDownloadService([feb1Day, feb1Day + 2]);
      const runner = makeFakeModelRunner();
      const controller = new AbortController();
      runner.processChunk.mockImplementationOnce(async () => {
        controller.abort();
        return [];
      });
      await processUncoveredRanges({
        ...makeOptions(fakeService, runner),
        uncovered: [
          { start: feb1Sec, end: feb1Sec + SECONDS_PER_DAY },
          { start: feb3Sec, end: feb3Sec + SECONDS_PER_DAY },
        ],
        signal: controller.signal,
      });

      expect(fakeService.ensureRange).toHaveBeenCalledTimes(1);
      expect(runner.processChunk).toHaveBeenCalledTimes(1);
    });

    it("cancels the download when aborted while waiting for a day", async () => {
      const fakeService = makeFakeDownloadService([]);
      const controller = new AbortController();
      let resolveWait: (day: typeof DONE) => void = () => undefined;
      fakeService.nextReadyDay.mockImplementationOnce(() => new Promise(resolve => { resolveWait = resolve; }));
      fakeService.cancel.mockImplementation(() => resolveWait(DONE));

      const run = processUncoveredRanges({
        ...makeOptions(fakeService),
        uncovered: [threeDayRange],
        signal: controller.signal,
      });
      await new Promise(resolve => setTimeout(resolve, 0));
      controller.abort();

      await expect(run).resolves.toEqual({ processed: 0, skipped: 0, total: 3 });
      expect(fakeService.cancel).toHaveBeenCalled();
    });

    it("releases the model and stops listening when loading the model fails", async () => {
      const fakeService = makeFakeDownloadService([feb1Day]);
      const runner = makeFakeModelRunner();
      runner.loadModel.mockRejectedValueOnce(new Error("no weights"));
      const controller = new AbortController();

      await expect(processUncoveredRanges({
        ...makeOptions(fakeService, runner),
        uncovered: [threeDayRange],
        signal: controller.signal,
      })).rejects.toThrow("no weights");
      expect(runner.dispose).toHaveBeenCalledTimes(1);

      const cancelCalls = fakeService.cancel.mock.calls.length;
      controller.abort();
      expect(fakeService.cancel).toHaveBeenCalledTimes(cancelCalls);
    });
  });
});
