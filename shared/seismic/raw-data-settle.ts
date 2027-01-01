import { SECONDS_PER_DAY, utcDay } from "./seismic-day";

/** The wait that isSettledCopy requires: one week. */
export const RAW_DATA_SETTLE_SECONDS = 7 * SECONDS_PER_DAY;

/**
 * Whether a copy of raw data was made long enough after the data ended to be reused. Data can
 * reach EarthScope late, so an earlier copy may have gaps that were filled in since.
 */
export function isSettledCopy(dataEndSec: number, copiedAtSec: number) {
  return copiedAtSec >= dataEndSec + RAW_DATA_SETTLE_SECONDS;
}

/** How long a saved file of unsettled data is used before its data is downloaded again: one hour. */
export const UNSETTLED_FILE_REUSE_SECONDS = 3600;

/**
 * Whether a day's data should be downloaded when its saved file was written at `writtenAtSec`
 * (null for no file). An unsettled file is still used for a while, so that the steps of one
 * session don't each download the day.
 */
export function dayNeedsDownload(dayEndSec: number, writtenAtSec: number | null, nowSec: number) {
  if (writtenAtSec === null) return true;
  return !isSettledCopy(dayEndSec, writtenAtSec) && nowSec - writtenAtSec >= UNSETTLED_FILE_REUSE_SECONDS;
}

/** The earliest time at which a result computed from data ending at `dataEndSec` is final. */
export function settledResultAt(dataEndSec: number) {
  return dataEndSec + RAW_DATA_SETTLE_SECONDS + UNSETTLED_FILE_REUSE_SECONDS;
}

/**
 * Whether a result is final, given the time `computedAtSec` at which the download behind it chose
 * which saved day files to use. The file may have been an unsettled one that was still within its
 * reuse time, so that must be that much later than a settled copy. The caller must also rule out
 * an older file that was used because downloading it again failed (`earlierFile` in DownloadEvent).
 */
export function isSettledResult(dataEndSec: number, computedAtSec: number) {
  return computedAtSec >= settledResultAt(dataEndSec);
}

/**
 * No copy of raw data was made before this: it precedes all the code that downloads seismic data.
 * So data that had settled by then is complete in every copy and every result.
 */
export const FIRST_RAW_COPY_SEC = utcDay(2026, 3, 1);

/**
 * Whether a provisional result, one that isn't known to come from settled data, still stands at
 * `nowSec`. It does until a settled result can be computed (see isSettledResult), and for good
 * when its data settled before any copy was made. Otherwise it is due to be replaced.
 */
export function provisionalResultStands(dataEndSec: number, nowSec: number) {
  return !isSettledResult(dataEndSec, nowSec) || isSettledCopy(dataEndSec, FIRST_RAW_COPY_SEC);
}
