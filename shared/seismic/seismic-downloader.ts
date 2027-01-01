import { StationData, StationQuery, TimeRange } from "./seismic-types";
import { EarthscopeOptions } from "./earthscope-client";
import { dayNeedsDownload } from "./raw-data-settle";
import { dayRange, daysInRange, dayToISORange } from "./seismic-day";

export interface DownloaderDeps {
  fetchAvailability(query: StationQuery, signal?: AbortSignal): Promise<TimeRange[]>;
  fetchRaw(query: StationQuery, signal?: AbortSignal): Promise<ArrayBuffer>;
  cache: {
    dayWrittenAt(station: StationData, day: number): Promise<number | null>;
    writeDayChunk(station: StationData, day: number, bytes: ArrayBuffer): Promise<void>;
  };
}

export interface DownloadParams extends StationData, EarthscopeOptions {
  concurrency?: number;
  endSec: number;
  maxRetries?: number;
  startSec: number;
}

/** Drives a download and forwards events. The default runner uses the Web Worker;
 *  tests inject a runner that replays scripted events. */
export type DownloadRunner = (
  params: DownloadParams,
  onEvent: (event: DownloadEvent) => void,
  cancel: { onCancel: (fn: () => void) => void }
) => void;

// `bytes` is the size of the chunk just written; absent when the day's saved file is used.
// `earlierFile` marks a saved file that was due to be downloaded again and is used only because
// that failed: its data may be incomplete however old the day is.
export type DownloadEvent = { type: "dayWritten"; day: number; bytes?: number; earlierFile?: boolean }
  | { type: "dayEmpty"; day: number }
  | { type: "dayError"; day: number; error: string }
  | { type: "progress"; completed: number; total: number }
  | { type: "done" }
  | { type: "error"; error: string };

const DEFAULT_CONCURRENCY = 5;
const DEFAULT_MAX_RETRIES = 3;

/** True if any availability range overlaps the given UTC day. */
function dayIsAvailable(day: number, ranges: TimeRange[]): boolean {
  const { startISO, endISO } = dayToISORange(day);
  const startSec = new Date(startISO).getTime() / 1000;
  const endSec = new Date(endISO).getTime() / 1000;
  return ranges.some(r => r.start < endSec && r.end > startSec);
}

/**
 * Download into the cache every available day-chunk in [startSec, endSec) that needs it,
 * emitting one event per day. Does not throw for per-day failures — those become
 * `dayError` events; a fatal error (e.g. availability failure) becomes `error`.
 */
export async function downloadRange(
  deps: DownloaderDeps,
  params: DownloadParams,
  onEvent: (event: DownloadEvent) => void
): Promise<void> {
  const { network, station, location, channel, startSec, endSec } = params;
  const stationData: StationData = { network, station, location, channel };
  const concurrency = params.concurrency ?? DEFAULT_CONCURRENCY;
  const maxRetries = params.maxRetries ?? DEFAULT_MAX_RETRIES;

  try {
    const allDays = daysInRange(startSec, endSec);
    if (allDays.length === 0) {
      onEvent({ type: "done" });
      return;
    }

    // Query availability across the full day-chunk span. daysInRange includes the day
    // containing endSec, so the window must reach the end of that final day — otherwise
    // the last day is reported unavailable and silently skipped.
    const { startISO } = dayToISORange(allDays[0]);
    const { endISO } = dayToISORange(allDays[allDays.length - 1]);
    const ranges = await deps.fetchAvailability({
      ...stationData, startTime: startISO, endTime: endISO
    }, params.signal);

    const availableDays: number[] = [];
    allDays.forEach(day => {
      if (dayIsAvailable(day, ranges)) {
        availableDays.push(day);
      } else {
        onEvent({ type: "dayEmpty", day });
      }
    });

    // Days with a saved file: `cached` ones are used as they are; `earlierFile` ones are downloaded
    // again, and their file is used if that fails.
    const cached = new Set<number>();
    const earlierFile = new Set<number>();
    const nowSec = Date.now() / 1000;
    for (const day of availableDays) {
      const writtenAt = await deps.cache.dayWrittenAt(stationData, day);
      if (writtenAt === null) continue;
      (dayNeedsDownload(dayRange(day).end, writtenAt, nowSec) ? earlierFile : cached).add(day);
    }

    const total = availableDays.length;
    let completed = 0;
    const emitProgress = () => onEvent({ type: "progress", completed, total });

    const gaps: number[] = [];
    for (const day of availableDays) {
      if (cached.has(day)) {
        // Already-cached days are ready immediately.
        completed++;
        onEvent({ type: "dayWritten", day });
      } else {
        // Stash days that need to be downloaded and cached.
        gaps.push(day);
      }
    }
    if (cached.size) emitProgress();

    // An earlier file may have gaps, but it's better than no data for the day. It isn't rewritten,
    // so the next download of this day asks for the data again.
    const fallBackToEarlierFile = (day: number, problem: string) => {
      console.warn(`Couldn't download day ${day} of raw seismic data again (${problem}), ` +
        "so using the copy saved earlier");
      completed++;
      onEvent({ type: "dayWritten", day, earlierFile: true });
      emitProgress();
    };

    const downloadDay = async (day: number) => {
      const { startISO: dStart, endISO: dEnd } = dayToISORange(day);
      let lastErr = "";
      for (let attempt = 0; attempt < maxRetries; attempt++) {
        if (params.signal?.aborted) return;
        try {
          const data = await deps.fetchRaw(
            { ...stationData, startTime: dStart, endTime: dEnd }, params.signal
          );
          if (params.signal?.aborted) return;
          // A 204/empty response means the station has no data for this day. Don't cache a
          // 0-byte chunk — it would masquerade as a present day and break models that read it.
          if (data.byteLength === 0) {
            if (earlierFile.has(day)) return fallBackToEarlierFile(day, "the reply was empty");
            completed++;
            onEvent({ type: "dayEmpty", day });
            emitProgress();
            return;
          }
          await deps.cache.writeDayChunk(stationData, day, data);
          completed++;
          onEvent({ type: "dayWritten", day, bytes: data.byteLength });
          emitProgress();
          return;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      if (earlierFile.has(day) && !params.signal?.aborted) return fallBackToEarlierFile(day, lastErr);
      onEvent({ type: "dayError", day, error: lastErr });
    };

    await runPool(gaps, concurrency, downloadDay);
    onEvent({ type: "done" });
  } catch (err) {
    onEvent({ type: "error", error: err instanceof Error ? err.message : String(err) });
  }
}

/** Run `worker` over `items` with at most `limit` concurrent invocations. */
async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i]);
    }
  });
  await Promise.all(runners);
}
