import { extractMiniseedRecords } from "./miniseed-records";
import { joinRecords, makeMiniseedRecord } from "./miniseed-test-record";
import { utcDay } from "./seismic-day";

const S = utcDay(2026, 2, 1) + 7200;
const range = { start: S, end: S + 7200 };
const tenSeconds = Array.from({ length: 100 }, (_, i) => i); // at 10 Hz
const record = (startSec: number, length?: number) => makeMiniseedRecord(startSec, 10, tenSeconds, length);
// Compare bytes: toEqual treats any two ArrayBuffers as equal.
const extract = (...records: Uint8Array[]) => new Uint8Array(extractMiniseedRecords(joinRecords(...records), range));
const joined = (...records: Uint8Array[]) => new Uint8Array(joinRecords(...records));

describe("extractMiniseedRecords", () => {
  it("keeps the records that overlap the range, including ones that cross its ends", () => {
    const crossesStart = record(S - 5), inside = record(S + 60), crossesEnd = record(S + 7195);
    expect(extract(record(S - 60), crossesStart, inside, crossesEnd, record(S + 7260)))
      .toEqual(joined(crossesStart, inside, crossesEnd));
  });

  it("drops records that only touch the range", () => {
    expect(extract(record(S - 10), record(S + 7200))).toHaveLength(0);
  });

  it("reads each record's own length", () => {
    const inside = record(S + 60);
    expect(extract(record(S - 60, 4096), inside)).toEqual(joined(inside));
  });

  it("finds records that are out of order", () => {
    const inside = record(S + 60);
    expect(extract(record(S + 7260), inside)).toEqual(joined(inside));
  });

  it("throws on data that isn't miniSEED", () => {
    expect(() => extractMiniseedRecords(new ArrayBuffer(512), range)).toThrow();
  });

  it("throws when the last record is cut off", () => {
    expect(() => extractMiniseedRecords(joinRecords(record(S)).slice(0, 300), range)).toThrow();
  });
});
