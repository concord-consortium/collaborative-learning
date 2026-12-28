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
