import { SECONDS_PER_DAY } from "./seismic-day";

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
