import { SECONDS_PER_DAY } from "./seismic-day";
import { TimeRange } from "./seismic-types";

/** The blockette that holds a record's length. */
const LENGTH_BLOCKETTE_TYPE = 1000;

interface RecordInfo extends TimeRange {
  /** Bytes in the whole record. */
  length: number;
}

/** Read one record's time range and length from its miniSEED 2 header. Throws if it isn't valid. */
function readRecordInfo(view: DataView, offset: number): RecordInfo {
  const year = view.getUint16(offset + 20);
  // A year out of range means this isn't a record, or not a big-endian one.
  if (year < 1900 || year > 2100) throw new Error(`Unreadable miniSEED record at byte ${offset}`);
  const start = Date.UTC(year, 0, 1) / 1000
    + (view.getUint16(offset + 22) - 1) * SECONDS_PER_DAY
    + view.getUint8(offset + 24) * 3600
    + view.getUint8(offset + 25) * 60
    + view.getUint8(offset + 26)
    + view.getUint16(offset + 28) / 10000;

  const sampleCount = view.getUint16(offset + 30);
  // The rate is the product of a factor and a multiplier. A negative one means to divide by it.
  const factor = view.getInt16(offset + 32);
  const multiplier = view.getInt16(offset + 34);
  const sampleRate = (factor > 0 ? factor : -1 / factor) * (multiplier > 0 ? multiplier : -1 / multiplier);
  if (!(sampleRate > 0 && sampleRate < Infinity)) {
    throw new Error(`miniSEED record at byte ${offset} has no sample rate`);
  }

  return { start, end: start + sampleCount / sampleRate, length: readRecordLength(view, offset) };
}

function readRecordLength(view: DataView, offset: number): number {
  // Blockettes are a chain, where each gives the offset of the next and 0 ends it. Offsets only
  // increase in a valid record, so requiring that keeps a corrupt one from looping forever.
  let previous = 0;
  let blockette = view.getUint16(offset + 46);
  while (blockette > previous) {
    if (view.getUint16(offset + blockette) === LENGTH_BLOCKETTE_TYPE) {
      return 2 ** view.getUint8(offset + blockette + 6);
    }
    previous = blockette;
    blockette = view.getUint16(offset + blockette + 2);
  }
  throw new Error(`miniSEED record at byte ${offset} has no length`);
}

/**
 * Copy the records that overlap a time range out of a miniSEED 2 file, in file order. They are
 * whole records, so their samples can extend past the range. Throws if any record can't be read.
 *
 * This reads only the record headers, which makes it far faster than parsing a long file to get a
 * small part of it.
 */
export function extractMiniseedRecords(buffer: ArrayBuffer, range: TimeRange): ArrayBuffer {
  const view = new DataView(buffer);
  const records: Uint8Array[] = [];
  let offset = 0;
  while (offset < buffer.byteLength) {
    const { start, end, length } = readRecordInfo(view, offset);
    if (offset + length > buffer.byteLength) throw new Error(`miniSEED record at byte ${offset} is cut off`);
    if (start < range.end && end > range.start) records.push(new Uint8Array(buffer, offset, length));
    offset += length;
  }

  const extracted = new Uint8Array(records.reduce((total, record) => total + record.length, 0));
  let extractedOffset = 0;
  for (const record of records) {
    extracted.set(record, extractedOffset);
    extractedOffset += record.length;
  }
  return extracted.buffer;
}
