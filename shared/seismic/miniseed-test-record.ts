// Builds miniSEED records for tests: just enough of the format for seisplotjs to parse.

import { dayIndex, dayToYearDoy } from "./seismic-day";

const DATA_OFFSET = 64;
const BLOCKETTE_OFFSET = 48;

/** One big-endian miniSEED 2 record holding `samples` as 32-bit integers. */
export function makeMiniseedRecord(
  startSec: number, sampleRate: number, samples: number[], recordLength = 512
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
  view.setInt16(32, sampleRate);
  view.setInt16(34, 1);                         // sample rate multiplier
  view.setUint8(39, 1);                         // number of blockettes
  view.setUint16(44, DATA_OFFSET);
  view.setUint16(46, BLOCKETTE_OFFSET);

  view.setUint16(BLOCKETTE_OFFSET, 1000);       // blockette type
  view.setUint16(BLOCKETTE_OFFSET + 2, 0);      // no next blockette
  view.setUint8(BLOCKETTE_OFFSET + 4, 3);       // encoding: 32-bit integers
  view.setUint8(BLOCKETTE_OFFSET + 5, 1);       // big-endian
  view.setUint8(BLOCKETTE_OFFSET + 6, Math.log2(recordLength));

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
