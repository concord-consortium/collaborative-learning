import {
  SETTLED_DAY_FILES_START_SEC, type EnvelopeTileUploads
} from "../../../../shared/seismic/envelopes/envelope-coverage";
import { SECONDS_PER_DAY } from "../../../../shared/seismic/seismic-day";
import { SeismicEvent } from "../../../../shared/seismic/models/seismic-model-types";
// The DayDownloadService specifier is type-only, so it is erased at runtime.
import { DONE, type DayDownloadService } from "./seismic-download-service";

/**
 * Fake SeismicDownloadService for tests.
 * Serves only the ready days that fall within the most recent ensureRange call,
 * then DONE — mirroring the real service's reset-per-ensureRange drain contract.
 * Like the real downloader (daysInRange), the day containing endSec is INCLUDED.
 * Unlike the real service, erroredDays/emptyDays are NOT reset by ensureRange —
 * avoid multi-span tests that preload them.
 * `satisfies` pins the fake to the real service's API so drift breaks compilation.
 */
export function makeFakeDownloadService(days: number[]) {
  let pending: number[] = [];
  return {
    ensureRange: jest.fn(({ startSec, endSec }: { startSec: number, endSec: number, proxy?: boolean }) => {
      pending = days.filter(d => d * SECONDS_PER_DAY >= startSec && d * SECONDS_PER_DAY <= endSec);
    }),
    nextReadyDay: jest.fn(async () => pending.shift() ?? DONE),
    readDay: jest.fn(async (): Promise<ArrayBuffer | null> => new ArrayBuffer(8)),
    bytesForDay: jest.fn((_day: number) => 0),
    usedEarlierFile: jest.fn((_day: number) => false),
    cancel: jest.fn(),
    erroredDays: [] as number[],
    emptyDays: [] as number[],
  } satisfies DayDownloadService;
}

export type FakeDownloadService = ReturnType<typeof makeFakeDownloadService>;

/** Fake SeismicModelRunner for injection via a createRunner seam. */
export function makeFakeModelRunner() {
  return {
    loadModel: jest.fn(async (..._args: any[]): Promise<void> => undefined),
    processChunk: jest.fn(async (..._args: any[]): Promise<SeismicEvent[]> => []),
    dispose: jest.fn(),
  };
}

export type FakeModelRunner = ReturnType<typeof makeFakeModelRunner>;

/**
 * Envelope tiles as listEnvelopeTiles returns them, all uploaded at one time: by default one
 * late enough to count as settled data for any day whose data has settled by now. The default
 * follows the real clock once that passes SETTLED_DAY_FILES_START_SEC.
 */
export function makeTileUploads(
  indices: Iterable<number> = [], uploadedAtSec = Math.max(Date.now() / 1000, SETTLED_DAY_FILES_START_SEC)
) {
  const tiles: EnvelopeTileUploads = new Map();
  for (const index of indices) tiles.set(index, uploadedAtSec);
  return tiles;
}

/**
 * Module mock for seismic-event-service. jest.mock factories cannot close over
 * out-of-scope variables, so call this inside the factory via jest.requireActual:
 *   jest.mock("<path>/seismic-event-service", () =>
 *     jest.requireActual("<path>/seismic-coverage-test-fakes").makeEventServiceMock());
 */
export function makeEventServiceMock() {
  return {
    loadEvents: jest.fn(async () => []),
    getUncoveredRanges: jest.fn(async (_s: any, _m: any, range: any) => [range]),
    writeEvents: jest.fn(async () => {}),
    markCovered: jest.fn(async () => {}),
  };
}
