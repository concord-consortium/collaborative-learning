import { miniseed } from "seisplotjs";
import { extractMiniseedRecords } from "./miniseed-records";
import { joinRecords, makeMiniseedRecord, MiniseedRecordOptions } from "./miniseed-test-record";
import { utcDay } from "./seismic-day";

const S = utcDay(2026, 2, 1) + 7200;
const range = { start: S, end: S + 7200 };
const tenSeconds = Array.from({ length: 100 }, (_, i) => i); // at 10 Hz
const record = (startSec: number, options?: MiniseedRecordOptions) =>
  makeMiniseedRecord(startSec, 10, tenSeconds, options);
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
    expect(extract(record(S - 60, { recordLength: 4096 }), inside)).toEqual(joined(inside));
  });

  it("reads the fraction of a second in a record's start time", () => {
    const endsHalfASecondIn = record(S - 9.5);
    expect(extract(endsHalfASecondIn)).toEqual(joined(endsHalfASecondIn));
  });

  it.each([
    ["factor", { factor: -10, multiplier: 1 }],
    ["multiplier", { factor: 1, multiplier: -10 }],
  ])("reads a rate below 1 Hz given by a negative %s", (_label, rate) => {
    // 100 samples at 0.1 Hz take 1000 seconds, so this record ends 10 seconds into the range
    const slow = makeMiniseedRecord(S - 990, 0.1, tenSeconds, { rate });
    expect(extract(slow)).toEqual(joined(slow));
  });

  it("finds the length blockette when another blockette comes first", () => {
    const inside = record(S + 60, { leadingBlockette: true, recordLength: 4096 });
    expect(extract(inside, record(S + 120))).toEqual(joined(inside, record(S + 120)));
  });

  it.each([false, true])("takes the rate from a blockette 100, as seisplotjs does (1001 first: %s)", leading => {
    // The header's 1000 Hz would end these 100 samples a tenth of a second in, but blockette 100's
    // 10 Hz ends them 10 seconds in, so the record reaches 5 seconds into the range.
    const rate = { factor: 1000, multiplier: 1 };
    const endsInRange = record(S - 5, { rate, blockette100Rate: 10, leadingBlockette: leading });
    const [parsed] = miniseed.parseDataRecords(joinRecords(endsInRange));
    expect(parsed.header.endTime.toSeconds()).toBeCloseTo(S + 4.9);
    expect(extract(endsInRange)).toEqual(joined(endsInRange));
  });

  it("doesn't follow a blockette chain backward, since a corrupt one could loop forever", () => {
    const backward = record(S); // its length blockette is at byte 48
    const view = new DataView(backward.buffer);
    view.setUint16(46, 56);   // the chain starts at byte 56,
    view.setUint16(56, 1001); // with a blockette 1001
    view.setUint16(58, 48);   // that points back to the length blockette
    expect(() => extract(backward)).toThrow("has no length");
  });

  it("throws on a record whose year is out of range, even with a sample rate", () => {
    const badYear = record(S);
    new DataView(badYear.buffer).setUint16(20, 3000);
    expect(() => extract(badYear)).toThrow("Unreadable");
  });

  it("throws on a record with no sample rate, even with a valid year", () => {
    expect(() => extract(record(S, { rate: { factor: 0, multiplier: 1 } }))).toThrow("no sample rate");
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
