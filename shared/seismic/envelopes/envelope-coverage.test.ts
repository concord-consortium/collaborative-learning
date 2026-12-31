import {
  classifyEnvelopeDayCoverage, EnvelopeTileUploads, listEnvelopeTiles, missingEnvelopeDaySpans,
  SETTLED_DAY_FILES_START_SEC, tileCoversDay
} from "./envelope-coverage";
import { RAW_DATA_SETTLE_SECONDS, UNSETTLED_FILE_REUSE_SECONDS } from "../raw-data-settle";
import { dayIndex, dayRange, SECONDS_PER_DAY, utcDay } from "../seismic-day";
import { getTileIndicesForViewport } from "./tile-addressing";

const kUploaded = "2026-12-01T00:00:00.000Z";
const kUploadedSec = Date.parse(kUploaded) / 1000;

// Helper: fake ListObjectsV2 XML response
function listXml(keys: string[], nextToken?: string) {
  const contents = keys
    .map(k => `<Contents><Key>${k}</Key><LastModified>${kUploaded}</LastModified></Contents>`).join("");
  const truncated = nextToken
    ? `<IsTruncated>true</IsTruncated><NextContinuationToken>${nextToken}</NextContinuationToken>`
    : `<IsTruncated>false</IsTruncated>`;
  return `<?xml version="1.0"?><ListBucketResult>${truncated}${contents}</ListBucketResult>`;
}
const okResponse = (text: string) => ({ ok: true, status: 200, text: async () => text });

const tilesAt = (indices: number[], uploadedAtSec: number): EnvelopeTileUploads =>
  new Map(indices.map(index => [index, uploadedAtSec]));

describe("listEnvelopeTiles", () => {
  const station = { network: "AK", station: "K204", location: "00", channel: "HNZ" };

  it("extracts tile indices and upload times from listed keys", async () => {
    const fetchFn = jest.fn().mockResolvedValue(okResponse(listXml([
      "collaborative-learning/envelopes/v2/AK_K204/00/HNZ/L2/56123",
      "collaborative-learning/envelopes/v2/AK_K204/00/HNZ/L2/56124",
    ])));
    expect(await listEnvelopeTiles(station, fetchFn as any)).toEqual(tilesAt([56123, 56124], kUploadedSec));
    // Request uses the station's L2 prefix
    expect(fetchFn.mock.calls[0][0]).toContain(encodeURIComponent("v2/AK_K204/00/HNZ/L2/"));
  });

  it("follows continuation tokens", async () => {
    const fetchFn = jest.fn()
      .mockResolvedValueOnce(okResponse(listXml([".../L2/1"], "tok/en+1")))
      .mockResolvedValueOnce(okResponse(listXml([".../L2/2"])));
    expect(await listEnvelopeTiles(station, fetchFn as any)).toEqual(tilesAt([1, 2], kUploadedSec));
    expect(fetchFn.mock.calls[1][0]).toContain(`continuation-token=${encodeURIComponent("tok/en+1")}`);
  });

  it("ignores keys without a strictly numeric final segment", async () => {
    const fetchFn = jest.fn().mockResolvedValue(okResponse(listXml([
      "collaborative-learning/envelopes/v2/AK_K204/00/HNZ/L2/",       // directory marker
      "collaborative-learning/envelopes/v2/AK_K204/00/HNZ/L2/56125",
    ])));
    expect(await listEnvelopeTiles(station, fetchFn as any)).toEqual(tilesAt([56125], kUploadedSec));
  });

  it("gives a tile with no upload time one that never counts as settled", async () => {
    const xml = `<ListBucketResult><IsTruncated>false</IsTruncated>` +
      `<Contents><Key>.../L2/7</Key></Contents></ListBucketResult>`;
    const fetchFn = jest.fn().mockResolvedValue(okResponse(xml));
    expect(await listEnvelopeTiles(station, fetchFn as any)).toEqual(tilesAt([7], 0));
  });

  it("throws on a non-OK response", async () => {
    const fetchFn = jest.fn().mockResolvedValue({ ok: false, status: 403, text: async () => "" });
    await expect(listEnvelopeTiles(station, fetchFn as any)).rejects.toThrow("403");
  });
});

describe("tileCoversDay", () => {
  // Recent enough that its data could have been copied before it settled.
  const dayEnd = dayRange(dayIndex(utcDay(2027, 2, 1))).end;
  const settledAt = dayEnd + RAW_DATA_SETTLE_SECONDS + UNSETTLED_FILE_REUSE_SECONDS;
  const earlyUpload = dayEnd + SECONDS_PER_DAY;

  it("counts any tile while the day's data is unsettled", () => {
    expect(tileCoversDay(earlyUpload, dayEnd, settledAt - 1)).toBe(true);
  });

  it("counts only a tile uploaded from settled data once the day has settled", () => {
    expect(tileCoversDay(earlyUpload, dayEnd, settledAt)).toBe(false);
    expect(tileCoversDay(settledAt - 1, dayEnd, settledAt + SECONDS_PER_DAY)).toBe(false);
    expect(tileCoversDay(settledAt, dayEnd, settledAt + SECONDS_PER_DAY)).toBe(true);
  });

  it("doesn't trust the upload time of a tile from before day files were downloaded again", () => {
    const oldDayEnd = dayRange(dayIndex(utcDay(2026, 6, 1))).end;
    const now = utcDay(2027, 2, 1);
    expect(tileCoversDay(SETTLED_DAY_FILES_START_SEC - 1, oldDayEnd, now)).toBe(false);
    expect(tileCoversDay(SETTLED_DAY_FILES_START_SEC, oldDayEnd, now)).toBe(true);
  });

  it("counts every tile until upload times start to decide, so that no day is processed twice", () => {
    const oldDayEnd = dayRange(dayIndex(utcDay(2026, 6, 1))).end;
    const uploadedAt = SETTLED_DAY_FILES_START_SEC - SECONDS_PER_DAY;
    expect(tileCoversDay(uploadedAt, oldDayEnd, SETTLED_DAY_FILES_START_SEC - 1)).toBe(true);
    expect(tileCoversDay(uploadedAt, oldDayEnd, SETTLED_DAY_FILES_START_SEC)).toBe(false);
  });

  it("counts any tile for a day that settled before data was first copied", () => {
    const oldDayEnd = dayRange(dayIndex(utcDay(2025, 6, 1))).end;
    expect(tileCoversDay(0, oldDayEnd, utcDay(2027, 2, 1))).toBe(true);
  });
});

describe("classifyEnvelopeDayCoverage", () => {
  // Use real tile math: day N is covered iff all L2 tiles overlapping it are present.
  const day = 20500;                       // arbitrary day index
  const { start, end } = dayRange(day);
  const dayTiles = getTileIndicesForViewport(start, end, 2);   // 3-4 indices
  const range = { start, end };

  it("classifies covered / partial / uncovered", () => {
    expect(classifyEnvelopeDayCoverage(tilesAt(dayTiles, kUploadedSec), range).get(day)).toBe("covered");
    expect(classifyEnvelopeDayCoverage(tilesAt([dayTiles[0]], kUploadedSec), range).get(day)).toBe("partial");
    expect(classifyEnvelopeDayCoverage(new Map(), range).get(day)).toBe("uncovered");
  });

  it("leaves out tiles uploaded before the day's data settled, once it has", () => {
    const recent = dayRange(dayIndex(utcDay(2027, 2, 1)));
    const tiles = tilesAt(getTileIndicesForViewport(recent.start, recent.end, 2), recent.end + SECONDS_PER_DAY);
    const settledAt = recent.end + RAW_DATA_SETTLE_SECONDS + UNSETTLED_FILE_REUSE_SECONDS;
    const stateAt = (nowSec: number) => classifyEnvelopeDayCoverage(tiles, recent, nowSec).get(dayIndex(recent.start));
    expect(stateAt(settledAt - 1)).toBe("covered");
    expect(stateAt(settledAt)).toBe("uncovered");
  });
});

describe("missingEnvelopeDaySpans", () => {
  it("returns contiguous runs of not-fully-covered days", () => {
    const day = 20500;
    const { start } = dayRange(day);
    const range = { start, end: start + 3 * 86400 };       // 3 days
    const middleDayTiles = getTileIndicesForViewport(...Object.values(dayRange(day + 1)) as [number, number], 2);
    // middle day fully covered -> two single-day spans
    expect(missingEnvelopeDaySpans(tilesAt(middleDayTiles, kUploadedSec), range))
      .toEqual([{ startDay: day, endDay: day }, { startDay: day + 2, endDay: day + 2 }]);
  });
});
