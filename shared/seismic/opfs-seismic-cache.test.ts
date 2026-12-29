import { createOpfsCache } from "./opfs-seismic-cache";
import { FakeDirHandle } from "./fake-opfs";
import { dayIndex, utcDay } from "./seismic-day";
import { StationData } from "./seismic-types";

const STA: StationData = { network: "AK", station: "K204", channel: "HNZ" };
const bytes = (n: number) => new Uint8Array([n, n, n]).buffer;

describe("opfs-seismic-cache", () => {
  it("writes then reads back a day chunk", async () => {
    const root = new FakeDirHandle();
    const cache = createOpfsCache(async () => root as any);
    const day = dayIndex(utcDay(2026, 1, 30));
    await cache.writeDayChunk(STA, day, bytes(7));
    const read = await cache.readDayChunk(STA, day);
    expect(read && new Uint8Array(read)).toEqual(new Uint8Array([7, 7, 7]));
  });

  it("returns null for a day that was never written", async () => {
    const root = new FakeDirHandle();
    const cache = createOpfsCache(async () => root as any);
    expect(await cache.readDayChunk(STA, dayIndex(utcDay(2026, 1, 30)))).toBeNull();
  });

  it("scans only the cached days within a range", async () => {
    const root = new FakeDirHandle();
    const cache = createOpfsCache(async () => root as any);
    const d30 = dayIndex(utcDay(2026, 1, 30));
    const d31 = dayIndex(utcDay(2026, 1, 31));
    const d1 = dayIndex(utcDay(2026, 2, 1));
    await cache.writeDayChunk(STA, d30, bytes(1));
    await cache.writeDayChunk(STA, d1, bytes(1));
    const cached = await cache.scanCachedDays(STA, d30, d1);
    expect(cached).toEqual(new Set([d30, d1]));
    expect(cached.has(d31)).toBe(false);
  });

  it("doesn't count an empty day file as cached", async () => {
    const root = new FakeDirHandle();
    const cache = createOpfsCache(async () => root as any);
    const day = dayIndex(utcDay(2026, 1, 30));
    await cache.writeDayChunk(STA, day, new ArrayBuffer(0));
    expect(await cache.scanCachedDays(STA, day, day)).toEqual(new Set());
  });

  it("lists the (network, station, location, channel) present in the cache", async () => {
    const root = new FakeDirHandle();
    const cache = createOpfsCache(async () => root as any);
    const day = dayIndex(utcDay(2026, 1, 30));
    await cache.writeDayChunk(STA, day, bytes(1));                                     // AK/K204/--/HNZ
    await cache.writeDayChunk({ network: "AK", station: "RC01", channel: "BHZ" }, day, bytes(1));
    const stations = await cache.listStations();
    expect(stations).toContainEqual({ network: "AK", station: "K204", location: "", channel: "HNZ" });
    expect(stations).toContainEqual({ network: "AK", station: "RC01", location: "", channel: "BHZ" });
  });

  it("keeps locations at the same station and channel separate", async () => {
    const root = new FakeDirHandle();
    const cache = createOpfsCache(async () => root as any);
    const day = dayIndex(utcDay(2026, 1, 30));
    const loc00 = { ...STA, location: "00" };
    await cache.writeDayChunk(STA, day, bytes(1));
    await cache.writeDayChunk(loc00, day, bytes(2));

    const stations = await cache.listStations();
    expect(stations).toContainEqual({ ...STA, location: "" });
    expect(stations).toContainEqual(loc00);

    // Deleting one location's day must not touch the other's.
    await cache.deleteDaysInRange(loc00, day, day);
    expect(await cache.readDayChunk(STA, day)).not.toBeNull();
    expect(await cache.readDayChunk(loc00, day)).toBeNull();
  });

  it("sums bytes only for cached days within the range", async () => {
    const root = new FakeDirHandle();
    const cache = createOpfsCache(async () => root as any);
    const d30 = dayIndex(utcDay(2026, 1, 30));
    const d1 = dayIndex(utcDay(2026, 2, 1));
    await cache.writeDayChunk(STA, d30, new Uint8Array([1, 2, 3]).buffer);    // 3 bytes, in range
    await cache.writeDayChunk(STA, d1, new Uint8Array([1, 2, 3, 4]).buffer);  // 4 bytes, out of range
    expect(await cache.stationRawBytes(STA, d30, d30)).toBe(3);
  });

  it("deletes only day files within the range", async () => {
    const root = new FakeDirHandle();
    const cache = createOpfsCache(async () => root as any);
    const d30 = dayIndex(utcDay(2026, 1, 30));
    const d1 = dayIndex(utcDay(2026, 2, 1));
    await cache.writeDayChunk(STA, d30, bytes(1));
    await cache.writeDayChunk(STA, d1, bytes(1));
    await cache.deleteDaysInRange(STA, d30, d30);
    expect(await cache.readDayChunk(STA, d30)).toBeNull();
    expect(await cache.readDayChunk(STA, d1)).not.toBeNull();
  });

  it("reports when a day file was written, and null for a missing or empty one", async () => {
    const root = new FakeDirHandle();
    const cache = createOpfsCache(async () => root as any);
    const day = dayIndex(utcDay(2026, 1, 30));
    const now = jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    await cache.writeDayChunk(STA, day, bytes(1));
    await cache.writeDayChunk(STA, day + 1, new ArrayBuffer(0));
    now.mockRestore();
    expect(await cache.dayWrittenAt(STA, day)).toBe(1_800_000_000);
    expect(await cache.dayWrittenAt(STA, day + 1)).toBeNull();
    expect(await cache.dayWrittenAt(STA, day + 2)).toBeNull();
  });
});

describe("FakeDirHandle", () => {
  async function writeFile(dir: FakeDirHandle, name: string) {
    const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await writable.write(bytes(7));
    await writable.close();
  }
  const sizeOfNewFile = async (dir: FakeDirHandle, name: string) =>
    (await (await dir.getFileHandle(name, { create: true })).getFile()).size;

  it("gives a file made after one of the same name was removed no contents", async () => {
    const root = new FakeDirHandle();
    await writeFile(root, "day");
    await root.removeEntry("day");
    expect(await sizeOfNewFile(root, "day")).toBe(0);
  });

  it("removes a directory's files along with it", async () => {
    const root = new FakeDirHandle();
    await writeFile(await root.getDirectoryHandle("year", { create: true }), "day");
    await writeFile(root, "year-end"); // shares the directory's name as a prefix, and is kept
    await root.removeEntry("year", { recursive: true });
    expect(await sizeOfNewFile(await root.getDirectoryHandle("year", { create: true }), "day")).toBe(0);
    expect(await sizeOfNewFile(root, "year-end")).toBe(3);
  });
});
