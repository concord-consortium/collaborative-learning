import {
  FIRST_RAW_COPY_SEC, isSettledResult, provisionalResultStands, RAW_DATA_SETTLE_SECONDS,
  UNSETTLED_FILE_REUSE_SECONDS
} from "./raw-data-settle";
import { SECONDS_PER_DAY, utcDay } from "./seismic-day";

describe("isSettledResult", () => {
  const dayEnd = utcDay(2026, 6, 2);
  const settledAt = dayEnd + RAW_DATA_SETTLE_SECONDS + UNSETTLED_FILE_REUSE_SECONDS;

  it("needs the reuse time of an unsettled file on top of the settle time", () => {
    expect(isSettledResult(dayEnd, dayEnd + RAW_DATA_SETTLE_SECONDS)).toBe(false);
    expect(isSettledResult(dayEnd, settledAt - 1)).toBe(false);
    expect(isSettledResult(dayEnd, settledAt)).toBe(true);
  });
});

describe("provisionalResultStands", () => {
  const muchLater = utcDay(2030, 1, 1);

  it("stands until a settled result can be computed, for a day that could have been copied early", () => {
    const dayEnd = utcDay(2026, 6, 2);
    const settledAt = dayEnd + RAW_DATA_SETTLE_SECONDS + UNSETTLED_FILE_REUSE_SECONDS;
    expect(provisionalResultStands(dayEnd, settledAt - 1)).toBe(true);
    expect(provisionalResultStands(dayEnd, settledAt)).toBe(false);
  });

  it("stands for good only if the day had settled, not merely ended, before the first copy", () => {
    // The last such day ends exactly one settle time before FIRST_RAW_COPY_SEC.
    const lastDayEnd = FIRST_RAW_COPY_SEC - RAW_DATA_SETTLE_SECONDS;
    expect(lastDayEnd).toBe(utcDay(2026, 2, 22));
    expect(provisionalResultStands(lastDayEnd, muchLater)).toBe(true);
    expect(provisionalResultStands(lastDayEnd + SECONDS_PER_DAY, muchLater)).toBe(false);
  });
});
