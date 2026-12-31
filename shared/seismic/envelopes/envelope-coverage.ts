import { FINEST_LEVEL, S3_PREFIX, getTileBaseUrl } from "./envelope-config";
import { isSettledResult, provisionalResultStands } from "../raw-data-settle";
import { dayIndex, dayRange, utcDay } from "../seismic-day";
import { DayCoverageState, DaySpan, StationData, TimeRange } from "../seismic-types";
import { getLevelPath } from "../station-addressing";
import { getS3Root, getTileIndicesForViewport } from "./tile-addressing";

type ListFetchFn = (url: string) => Promise<Pick<Response, "ok" | "status" | "text">>;

/** A station's existing L2 tiles: tile index → when the tile was last uploaded, in Unix seconds. */
export type EnvelopeTileUploads = Map<number, number>;

/**
 * When upload times start to decide whether a tile counts. A tile uploaded before this may have
 * been computed from a day file that was saved before its data settled and kept from then on, so
 * its upload time says nothing about its data. This must be no earlier than the time by which
 * every client in use downloads such a file again before using it; a later time only delays the
 * replacement of those tiles. The date is an estimate of that time, so move it later if the
 * release that brings that behavior to every client slips past it.
 * scripts/seismic/generate-envelopes.ts uploads from files of any age, so after this time it must
 * be run only on data downloaded once it had settled.
 */
export const SETTLED_DAY_FILES_START_SEC = utcDay(2027, 1, 31);

/**
 * Whether a tile uploaded at `uploadedAtSec` counts toward covering a day at `nowSec`. Until
 * SETTLED_DAY_FILES_START_SEC every tile counts, because one uploaded then to replace it would
 * not be trusted either. From then on it counts if a provisional result for the day still stands
 * (see provisionalResultStands), or if its upload time shows it was made from settled data.
 */
export function tileCoversDay(uploadedAtSec: number, dayEndSec: number, nowSec: number) {
  if (nowSec < SETTLED_DAY_FILES_START_SEC) return true;
  return provisionalResultStands(dayEndSec, nowSec)
    || (uploadedAtSec >= SETTLED_DAY_FILES_START_SEC && isSettledResult(dayEndSec, uploadedAtSec));
}

/** All existing L2 tiles for a station, via anonymous paginated S3 listing. */
export async function listEnvelopeTiles(
  stationData: StationData, fetchFn: ListFetchFn = fetch
): Promise<EnvelopeTileUploads> {
  const prefix = `${getS3Root(S3_PREFIX)}${getLevelPath(stationData, FINEST_LEVEL)}/`;
  const tiles: EnvelopeTileUploads = new Map();
  let continuationToken: string | undefined;
  do {
    let url = `${getTileBaseUrl()}?list-type=2&max-keys=1000&prefix=${encodeURIComponent(prefix)}`;
    if (continuationToken) url += `&continuation-token=${encodeURIComponent(continuationToken)}`;
    const response = await fetchFn(url);
    if (!response.ok) throw new Error(`Envelope tile listing failed: ${response.status}`);
    const doc = new DOMParser().parseFromString(await response.text(), "text/xml");
    for (const contentsEl of Array.from(doc.getElementsByTagName("Contents"))) {
      const key = contentsEl.getElementsByTagName("Key")[0]?.textContent ?? "";
      const segment = key.slice(key.lastIndexOf("/") + 1);
      if (!/^\d+$/.test(segment)) continue;
      // A tile with no readable upload time gets 0, which never counts as uploaded from settled data.
      const uploadedAtMs = Date.parse(contentsEl.getElementsByTagName("LastModified")[0]?.textContent ?? "");
      tiles.set(Number(segment), isNaN(uploadedAtMs) ? 0 : uploadedAtMs / 1000);
    }
    const truncated = doc.getElementsByTagName("IsTruncated")[0]?.textContent === "true";
    continuationToken = truncated
      ? doc.getElementsByTagName("NextContinuationToken")[0]?.textContent ?? undefined
      : undefined;
  } while (continuationToken);
  return tiles;
}

/** Envelope coverage state for each UTC day in [range.start, range.end):
 *  covered when every overlapping L2 tile exists and counts at `nowSec` (see tileCoversDay),
 *  partial when some do. */
export function classifyEnvelopeDayCoverage(
  tiles: EnvelopeTileUploads, range: TimeRange, nowSec = Date.now() / 1000
): Map<number, DayCoverageState> {
  const states = new Map<number, DayCoverageState>();
  for (let day = dayIndex(range.start); day <= dayIndex(range.end - 1); day++) {
    const { start, end } = dayRange(day);
    const overlapping = getTileIndicesForViewport(start, end, FINEST_LEVEL);
    const present = overlapping.filter(i => {
      const uploadedAt = tiles.get(i);
      return uploadedAt !== undefined && tileCoversDay(uploadedAt, end, nowSec);
    }).length;
    states.set(day, present === overlapping.length ? "covered" : present > 0 ? "partial" : "uncovered");
  }
  return states;
}

/** Contiguous runs of days in range that are not fully covered. */
export function missingEnvelopeDaySpans(
  tiles: EnvelopeTileUploads, range: TimeRange, nowSec = Date.now() / 1000
): DaySpan[] {
  const spans: DaySpan[] = [];
  for (const [day, state] of classifyEnvelopeDayCoverage(tiles, range, nowSec)) {
    if (state === "covered") continue;
    const last = spans[spans.length - 1];
    if (last && last.endDay === day - 1) {
      last.endDay = day;
    } else {
      spans.push({ startDay: day, endDay: day });
    }
  }
  return spans;
}
