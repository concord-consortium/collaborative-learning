import { miniseed } from "seisplotjs";
import { uncoveredDaySpans } from "../../../../shared/seismic/models/event-database";
import { isSettledResult } from "../../../../shared/seismic/raw-data-settle";
import { dayRange, SECONDS_PER_DAY } from "../../../../shared/seismic/seismic-day";
import { SeismicModelRunner } from "../../../../shared/seismic/models/seismic-model-runner";
import { ModelMetadata, SeismicEvent } from "../../../../shared/seismic/models/seismic-model-types";
import { StationData, TimeRange } from "../../../../shared/seismic/seismic-types";
import { DayDownloadService, DONE, SeismicDownloadService } from "./seismic-download-service";
import { getUncoveredRanges, markCovered, writeEvents } from "./seismic-event-service";

export const DETECTION_THRESHOLD = 0.7;

export interface ProcessCoverageOptions {
  stationData: StationData;
  metadata: ModelMetadata;
  /** Unix seconds; the caller guarantees day-aligned bounds. A mid-window (non-day-aligned)
   *  start silently skips the partial first window's events — the same failure mode
   *  documented on findUncoveredRanges. */
  range: TimeRange;
  /** Pre-resolved uncovered ranges. When absent the processor calls getUncoveredRanges
   *  itself and lets failures propagate (admin path). Wave Runner passes its
   *  fallback-resolved ranges here. */
  uncovered?: TimeRange[];
  onEvents?: (events: SeismicEvent[]) => void;
  onProgress?: (progress: number, total: number) => void;
  /** Fires after a day's events + coverage are persisted; empty days included,
   *  errored days and failed persists excluded. */
  onDayCovered?: (day: number) => void;
  /** Fires as each day's raw data lands in OPFS; bytes is 0 when a day's saved file was used. */
  onDayDownloaded?: (day: number, bytes: number) => void;
  /** Forwarded to the download service's raw-data fetches. */
  proxy?: boolean;
  /** Cancels the download in progress at once and stops the run after the day being processed,
   *  if any. Days already processed stay persisted, so a later run over the same range resumes
   *  from the uncovered remainder. */
  signal?: AbortSignal;
  /** Test seams; production defaults construct real ones. */
  downloadService?: DayDownloadService;
  createRunner?: () => SeismicModelRunner;
}

/**
 * Best-effort persistence of one processed day's results: a failure here must not
 * fail the local run. Events are written before coverage is marked, so a failed
 * event write can't be hidden behind an already-covered day (see markCovered's
 * ordering contract). Returns true iff the day's results were fully persisted.
 * Results that aren't `settled` are saved as provisional: classmates get them without processing
 * the day themselves, and the day is processed again once its data has settled.
 */
async function saveDayResults(
  station: StationData, modelId: string, day: number, events: SeismicEvent[], settled: boolean
): Promise<boolean> {
  try {
    if (events.length) await writeEvents(station, modelId, events, settled);
    await markCovered(station, modelId, dayRange(day), settled);
    return true;
  } catch (err) {
    console.warn("Failed to save seismic events/coverage:", err);
    return false;
  }
}

/** Runs the model over the uncovered parts of range, persisting events + coverage
 *  per day (writeEvents before markCovered; empty days covered, errored days not).
 *  Owns the runner lifecycle (loadModel/dispose). Returns day counts. When aborted,
 *  processed includes the day that finishes after the abort and skipped the empty or failed
 *  days reported before it; days the abort left unprocessed are in neither. */
export async function processUncoveredRanges(options: ProcessCoverageOptions):
  Promise<{ processed: number; skipped: number; total: number }> {
  const {
    stationData, metadata, onEvents, onProgress, onDayCovered, onDayDownloaded, proxy, range, signal
  } = options;
  const modelId = metadata.id;

  const uncovered = options.uncovered ?? await getUncoveredRanges(stationData, modelId, range);
  const spans = uncoveredDaySpans(uncovered, range);

  const totalDays = spans.reduce((sum, s) => sum + (s.endDay - s.startDay + 1), 0);
  onProgress?.(0, totalDays);

  // Fully covered: nothing to do — skip runner creation (and its model-weights download).
  if (!spans.length) return { processed: 0, skipped: 0, total: 0 };
  if (signal?.aborted) return { processed: 0, skipped: 0, total: totalDays };

  // Bulk-download each uncovered span into OPFS, running the model on each day as it lands.
  // Days may arrive out of order; detection is per-window independent, so that's fine.
  // No-data days come as `dayEmpty` and are simply never yielded.
  const downloadService = options.downloadService ?? new SeismicDownloadService();
  const runner = (options.createRunner ?? (() => new SeismicModelRunner()))();
  // Cancelling the download ends a pending nextReadyDay wait with DONE.
  const handleAbort = () => downloadService.cancel();
  signal?.addEventListener("abort", handleAbort);
  try {
    await runner.loadModel(metadata);
    let processed = 0;
    let skippedDays = 0;
    const updateProgress = () => {
      const progress = processed + skippedDays
        + downloadService.erroredDays.length + downloadService.emptyDays.length;
      onProgress?.(progress, totalDays);
    };

    for (const span of spans) {
      if (signal?.aborted) break;
      // ensureRange resets the service, so each span is fully drained (unless aborted) before
      // the next starts.
      // A day's results are final only if its data had settled when this download chose which
      // saved files to use, however long the run then takes, and its file isn't one the download
      // failed to replace.
      const downloadStartedAtSec = Date.now() / 1000;
      const isSettled = (day: number) =>
        isSettledResult(dayRange(day).end, downloadStartedAtSec) && !downloadService.usedEarlierFile(day);
      // endSec is inclusive: the day containing it is downloaded (matches the downloader's daysInRange).
      downloadService.ensureRange({
        ...stationData, startSec: span.startDay * SECONDS_PER_DAY, endSec: span.endDay * SECONDS_PER_DAY, proxy
      });

      for (;;) {
        const day = await downloadService.nextReadyDay();
        if (day === DONE || signal?.aborted) break;
        onDayDownloaded?.(day, downloadService.bytesForDay(day));

        const buffer = await downloadService.readDay(day);
        if (!buffer) continue;

        // Parse miniSEED → Seismogram
        const records = miniseed.parseDataRecords(buffer);
        const seismogram = miniseed.merge(records);

        // Run model on this chunk
        const dayEvents: SeismicEvent[] = [];
        await runner.processChunk(
          seismogram,
          {
            onProgress: () => {},
            onEvents: (events: SeismicEvent[]) => {
              dayEvents.push(...events);
              onEvents?.(events);
            },
          },
          DETECTION_THRESHOLD,
        );

        if (await saveDayResults(stationData, modelId, day, dayEvents, isSettled(day))) onDayCovered?.(day);

        processed++;
        updateProgress();
      }

      // A day with no data is still processed — mark it covered so nobody re-checks it
      // (until it settles, if it hasn't: its data may just be late).
      // Errored days are NOT marked covered, so a later run retries them.
      for (const day of downloadService.emptyDays) {
        if (await saveDayResults(stationData, modelId, day, [], isSettled(day))) onDayCovered?.(day);
      }
      // Count this span's errored/empty days via the live service arrays first, then fold
      // them into skippedDays so they survive the next span's ensureRange reset.
      updateProgress();
      skippedDays += downloadService.erroredDays.length + downloadService.emptyDays.length;
    }

    return { processed, skipped: skippedDays, total: totalDays };
  } finally {
    signal?.removeEventListener("abort", handleAbort);
    downloadService.cancel();
    runner.dispose();
  }
}
