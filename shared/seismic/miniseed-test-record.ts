// Builds miniSEED records for tests: just enough of the format for seisplotjs to parse.

import { dayIndex, dayToYearDoy } from "./seismic-day";

const DATA_OFFSET = 64;
const FIRST_BLOCKETTE_OFFSET = 48;
/** Blockette 1001 is 8 bytes, so it and the length blockette both fit ahead of the data. */
const BLOCKETTE_1001_LENGTH = 8;

export interface MiniseedRecordOptions {
  /** Bytes in the record, a power of 2. Defaults to 512. */
  recordLength?: number;
  /** How the header gives the rate, if not as `sampleRate` × 1. A negative value divides by it. */
  rate?: { factor: number, multiplier: number };
  /** Put a blockette 1001 ahead of the length blockette. */
  leadingBlockette?: boolean;
}

/** One big-endian miniSEED 2 record holding `samples` as 32-bit integers. */
export function makeMiniseedRecord(
  startSec: number, sampleRate: number, samples: number[],
  { recordLength = 512, rate = { factor: sampleRate, multiplier: 1 }, leadingBlockette }: MiniseedRecordOptions = {}
): Uint8Array {
  const bytes = new Uint8Array(recordLength);
  const view = new DataView(bytes.buffer);
  const start = new Date(startSec * 1000);
  const { year, doy } = dayToYearDoy(dayIndex(startSec));

  bytes.set([..."000001D K204   HNZAK"].map(char => char.charCodeAt(0)));
  view.setUint16(20, year);
  view.setUint16(22, doy);
  view.setUint8(24, start.getUTCHours());
  view.setUint8(25, start.getUTCMinutes());
  view.setUint8(26, start.getUTCSeconds());
  view.setUint16(28, start.getUTCMilliseconds() * 10);
  view.setUint16(30, samples.length);
  view.setInt16(32, rate.factor);
  view.setInt16(34, rate.multiplier);
  view.setUint8(39, leadingBlockette ? 2 : 1);  // number of blockettes
  view.setUint16(44, DATA_OFFSET);
  view.setUint16(46, FIRST_BLOCKETTE_OFFSET);

  const lengthBlockette = FIRST_BLOCKETTE_OFFSET + (leadingBlockette ? BLOCKETTE_1001_LENGTH : 0);
  if (leadingBlockette) {
    view.setUint16(FIRST_BLOCKETTE_OFFSET, 1001);
    view.setUint16(FIRST_BLOCKETTE_OFFSET + 2, lengthBlockette);
  }
  view.setUint16(lengthBlockette, 1000);        // blockette type
  view.setUint16(lengthBlockette + 2, 0);       // no next blockette
  view.setUint8(lengthBlockette + 4, 3);        // encoding: 32-bit integers
  view.setUint8(lengthBlockette + 5, 1);        // big-endian
  view.setUint8(lengthBlockette + 6, Math.log2(recordLength));

  samples.forEach((sample, i) => view.setInt32(DATA_OFFSET + i * 4, sample));
  return bytes;
}

/** Records back to back, as in a miniSEED file. */
export function joinRecords(...records: Uint8Array[]): ArrayBuffer {
  const joined = new Uint8Array(records.reduce((total, record) => total + record.length, 0));
  let offset = 0;
  for (const record of records) {
    joined.set(record, offset);
    offset += record.length;
  }
  return joined.buffer;
}
