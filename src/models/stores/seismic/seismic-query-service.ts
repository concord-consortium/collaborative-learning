import { makeAutoObservable, observable, runInAction } from "mobx";
import { DateTime } from "luxon";
import {
  LEVEL_SPACINGS, AMPLITUDE_RANGES, NO_DATA_SENTINEL, RAW_CHUNK_DURATION
} from "../../../../shared/seismic/envelopes/envelope-config";
import { dequantize } from "../../../../shared/seismic/envelopes/envelope-codec";
import {
  getTileIndicesForViewport, getTileS3Key, getTileTimeRange
} from "../../../../shared/seismic/envelopes/tile-addressing";
import {
  getLevelPrefix, getStationChannelPrefix, getStationPrefix
} from "../../../../shared/seismic/station-addressing";
import { fetchEnvelopeTile } from "../../../../shared/seismic/envelopes/envelope-fetcher";
import { fetchRawSeismicData, fetchStationMetadata } from "../../../../shared/seismic/earthscope-client";
import { getMetadataForChannel } from "../../../../shared/seismic/channel-metadata-utils";
import { extractMiniseedRecords } from "../../../../shared/seismic/miniseed-records";
import { createOpfsCache, SeismicCache } from "../../../../shared/seismic/opfs-seismic-cache";
import { dayIndex, dayRange } from "../../../../shared/seismic/seismic-day";
import { miniseed } from "seisplotjs";
import {
  EnvelopeTileData, ChannelMetadata, NullableNumberArray, SeismicViewportParams, ViewportQueryResult, RawSegment,
  StationData, StationId, TimeRange
} from "../../../../shared/seismic/seismic-types";

type EnvelopeCacheEntry = EnvelopeTileData | "loading" | "missing";
type RawCacheEntry = RawSegment[] | "loading" | "missing";

/** Limit on the decoded samples in rawCache: about 35 hours of data at 200 Hz, or 6 days at 50 Hz. */
export const MAX_RAW_CACHE_BYTES = 200_000_000;

/** The wait that isSettledCopy requires: one week. */
export const RAW_DATA_SETTLE_SECONDS = 7 * 86400;

/**
 * Whether a copy of raw data was made long enough after the data ended to be reused. Data can
 * reach EarthScope late, so an earlier copy may have gaps that were filled in since.
 */
export function isSettledCopy(dataEndSec: number, copiedAtSec: number) {
  return copiedAtSec >= dataEndSec + RAW_DATA_SETTLE_SECONDS;
}

/** The files of raw data, one per UTC day, that envelope and model processing save on this device. */
type DayFileCache = Pick<SeismicCache, "dayWrittenAt" | "readDayChunk">;

export interface SeismicQueryServiceOptions {
  dayCache?: DayFileCache;
  maxRawCacheBytes?: number;
}

export function envelopeCacheKey(stationData: StationData, level: number, tileIndex: number) {
  return getTileS3Key(stationData, level, tileIndex);
}

export function rawCacheKey(stationData: StationData, chunkIndex: number) {
  return `${getStationChannelPrefix(stationData)}/raw/${chunkIndex}`;
}

function rawEntryBytes(entry: RawCacheEntry | undefined) {
  if (!entry || entry === "loading" || entry === "missing") return 0;
  return entry.reduce((total, segment) => total + segment.samples.byteLength, 0);
}

// Finds the average, largest absolute value, and range of the numbers in the given arrays,
// or default values given the amplitude range if there are none.
export function getDataInfo(defaultRange: number, ...arrays: NullableNumberArray[]) {
  let min = Infinity;
  let max = -Infinity;
  let amplitudeRange = 0;
  let total = 0;
  let count = 0;
  for (const array of arrays) {
    for (const value of array) {
      if (typeof value !== "number") continue;
      const abs = Math.abs(value);
      if (value < min) min = value;
      if (value > max) max = value;
      if (abs > amplitudeRange) amplitudeRange = abs;
      total += value;
      count++;
    }
  }

  amplitudeRange = amplitudeRange || defaultRange;
  if (min <= max) return { average: total / count, amplitudeRange, dataRange: { min, max } };

  return { average: 0, amplitudeRange: defaultRange, dataRange: { min: -defaultRange, max: defaultRange } };
}

export class SeismicQueryService {
  /** Envelope tile cache keyed by "{network}_{station}/{location}/{channel}/L{level}/{tileIndex}" */
  envelopeCache: Map<string, EnvelopeCacheEntry> = observable.map();

  /** Raw data cache keyed by "{network}_{station}/{location}/{channel}/raw/{chunkIndex}" */
  rawCache: Map<string, RawCacheEntry> = observable.map();

  /** Tracks access order for rawCache LRU eviction (plain Map, not observable) */
  private rawCacheOrder: Map<string, true> = new Map();

  /**
   * Cache keys of the raw chunks or envelope tiles that each caller is showing, keyed by callerId.
   * These raw chunks are never evicted, and a fetch that any caller still needs isn't canceled.
   */
  private visibleKeys: Map<string, Set<string>> = new Map();

  /** Station metadata cache keyed by "{network}_{station}" */
  metadataCache: Map<string, ChannelMetadata[]> = observable.map();

  /** Bumped by invalidateEnvelopes so viewport loaders know to re-fetch. */
  envelopeInvalidationCount = 0;

  /** In-flight AbortControllers keyed by callerId */
  private inflightByCallerId: Map<string, Map<string, AbortController>> = new Map();

  private dayCache: DayFileCache;
  private maxRawCacheBytes: number;

  constructor({
    dayCache = createOpfsCache(), maxRawCacheBytes = MAX_RAW_CACHE_BYTES
  }: SeismicQueryServiceOptions = {}) {
    this.dayCache = dayCache;
    this.maxRawCacheBytes = maxRawCacheBytes;
    makeAutoObservable<
      SeismicQueryService,
      "dayCache" | "inflightByCallerId" | "maxRawCacheBytes" | "rawCacheOrder" | "visibleKeys"
    >(this, {
      envelopeCache: observable,
      rawCache: observable,
      metadataCache: observable,
      dayCache: false,
      maxRawCacheBytes: false,
      rawCacheOrder: false,
      visibleKeys: false,
      // Internal bookkeeping — deep observability would replace inner Maps with
      // observable copies, orphaning the ones registerInflight mutates.
      inflightByCallerId: false,
    });
  }

  /**
   * Select the appropriate data level for the given viewport.
   * Returns 0, 1, 2 for envelope levels, or "raw" for raw data.
   */
  selectLevel(startTime: DateTime, endTime: DateTime, pixelWidth: number): number | "raw" {
    const secondsPerPixel = (endTime.toSeconds() - startTime.toSeconds()) / pixelWidth;
    for (let level = 0; level < LEVEL_SPACINGS.length; level++) {
      if (secondsPerPixel >= LEVEL_SPACINGS[level]) return level;
    }
    return "raw";
  }

  /**
   * Returns current best-available data for the viewport.
   * Called from MobX observer components so cache reads are tracked.
   */
  query(params: SeismicViewportParams): ViewportQueryResult {
    const { stationData, startTime, endTime, pixelWidth } = params;
    const level = this.selectLevel(startTime, endTime, pixelWidth);
    const instrumentCode = stationData.channel.charAt(1);
    const amplitudeRange = AMPLITUDE_RANGES[instrumentCode] ?? 1;

    if (level === "raw") {
      return this.queryRaw(params, amplitudeRange);
    }
    return this.queryEnvelope(params, level, amplitudeRange);
  }

  /**
   * Triggers fetches for missing data, and cancels fetches that no caller shows
   * anymore. Raw chunks in the viewport stay cached until the caller's next
   * call, or until it calls releaseViewport.
   */
  loadViewport(callerId: string, params: SeismicViewportParams): void {
    const { startTime, endTime, pixelWidth } = params;
    const level = this.selectLevel(startTime, endTime, pixelWidth);
    this.loadData(callerId, params, level);
  }

  /**
   * Let a caller's raw chunks be evicted, and cancel fetches that no caller is waiting for anymore.
   * Call this when its viewport is no longer shown.
   */
  releaseViewport(callerId: string): void {
    this.visibleKeys.delete(callerId);
    this.cancelStale();
    this.evictRawCache();
  }

  /**
   * Drop every cached envelope tile for a station — including "missing" markers and
   * tiles whose S3 copies may have been merged with new data — so subsequent viewport
   * loads re-fetch them. Called after new envelope tiles are uploaded.
   */
  invalidateEnvelopes(stationData: StationData) {
    const prefix = getLevelPrefix(stationData);
    for (const key of [...this.envelopeCache.keys()]) {
      if (key.startsWith(prefix)) this.envelopeCache.delete(key);
    }
    // Abort in-flight envelope fetches so a stale pre-invalidation response can't repopulate the cache.
    for (const [callerId, callerInflight] of [...this.inflightByCallerId]) {
      for (const [key, controller] of [...callerInflight]) {
        if (key.startsWith(prefix)) {
          controller.abort();
          this.removeInflight(callerId, key, controller);
        }
      }
    }
    this.envelopeInvalidationCount++;
  }

  /**
   * Returns the metadata for the station at the specified time.
   */
  async getMetadata(stationData: StationData, timeSec: number): Promise<ChannelMetadata | undefined> {
    const allMetadata = await this.getAllMetadata(stationData);
    return getMetadataForChannel(allMetadata, stationData, timeSec);
  }

  // --- Private helpers (general) ---

  private addNull(time: number, timestamps: NullableNumberArray, v1: NullableNumberArray, v2?: NullableNumberArray) {
    timestamps.push(time);
    v1.push(null);
    v2?.push(null);
  }

  private fillNull(
    range: TimeRange, spacing: number, timestamps: NullableNumberArray, v1: NullableNumberArray,
    v2?: NullableNumberArray, minStart?: number, maxEnd?: number
  ) {
    const tileStart = minStart !== undefined ? Math.max(range.start, minStart) : range.start;
    const tileEnd = maxEnd !== undefined ? Math.min(range.end, maxEnd) : range.end;
    for (let t = tileStart; t < tileEnd; t += spacing) {
      this.addNull(t, timestamps, v1, v2);
    }
  }

  private getFallbackData(
    level: number, stationData: StationData, start: number, end: number
  ): { timestamps: NullableNumberArray, mins: NullableNumberArray, maxs: NullableNumberArray } | null {
    if (level < 0) return null;

    const amplitudeRange = AMPLITUDE_RANGES[stationData.channel.charAt(1)] ?? 1;
    const spacing = LEVEL_SPACINGS[level];
    const tileIndices = getTileIndicesForViewport(start, end, level);

    const timestamps: NullableNumberArray = [];
    const mins: NullableNumberArray = [];
    const maxs: NullableNumberArray = [];

    for (const fbTileIndex of tileIndices) {
      const key = envelopeCacheKey(stationData, level, fbTileIndex);
      const entry = this.envelopeCache.get(key);
      if (!entry || entry === "loading" || entry === "missing") {
        return this.getFallbackData(level - 1, stationData, start, end);
      }

      const range = getTileTimeRange(level, fbTileIndex);
      for (let i = 0; i < entry.mins.length; i++) {
        const t = range.start + i * spacing;
        if (t < start || t >= end) continue;
        if (entry.mins[i] === NO_DATA_SENTINEL) {
          this.addNull(t, timestamps, mins, maxs);
        } else {
          timestamps.push(t);
          mins.push(dequantize(entry.mins[i], amplitudeRange));
          maxs.push(dequantize(entry.maxs[i], amplitudeRange));
        }
      }
    }

    return timestamps.length > 0 ? { timestamps, mins, maxs } : null;
  }

  private async loadData(callerId: string, params: SeismicViewportParams, level: number | "raw"): Promise<void> {
    const { stationData, startTime, endTime } = params;
    const startSec = startTime.toSeconds();
    const endSec = endTime.toSeconds();
    const raw = level === "raw";

    let indices: number[];
    if (raw) {
      const firstChunk = this.rawChunkIndex(startSec);
      const lastChunk = this.rawChunkIndex(endSec - 1e-9);
      indices = [];
      for (let ci = firstChunk; ci <= lastChunk; ci++) indices.push(ci);
    } else {
      indices = getTileIndicesForViewport(startSec, endSec, level);
    }

    const toFetch: number[] = [];
    const neededKeys = new Set<string>();
    const getKey = (i: number) => raw ? rawCacheKey(stationData, i) : envelopeCacheKey(stationData, level, i);
    for (const index of indices) {
      const key = getKey(index);
      neededKeys.add(key);
      const inCache = raw ? this.hasRawCache(key) : this.envelopeCache.has(key);
      if (!inCache) {
        toFetch.push(index);
      }
    }

    this.visibleKeys.set(callerId, neededKeys);

    this.cancelStale();
    // The chunks this caller left can go now, even if everything it needs is cached
    this.evictRawCache();

    if (toFetch.length === 0) return;

    const metadata = raw ? await this.getAllMetadata(stationData) : [];

    // Fetch missing tiles
    for (const index of toFetch) {
      const key = getKey(index);
      // The wait for metadata may have ended this caller's need for the chunk, or let another load start it
      if (raw && (!this.visibleKeys.get(callerId)?.has(key) || this.hasRawCache(key))) continue;
      const controller = new AbortController();
      this.registerInflight(callerId, key, controller);

      if (raw) {
        runInAction(() => { this.setRawCache(key, "loading"); });
      } else {
        runInAction(() => { this.envelopeCache.set(key, "loading"); });
      }

      const catchFunction = (err: any) => {
        if (err.name !== "AbortError") {
          if (raw) {
            runInAction(() => { this.setRawCache(key, "missing"); });
          } else {
            runInAction(() => { this.envelopeCache.set(key, "missing"); });
          }
        }
      };
      const finallyFunction = () => {
        this.removeInflight(callerId, key, controller);
      };

      if (raw) {
        const range = { start: index * RAW_CHUNK_DURATION, end: (index + 1) * RAW_CHUNK_DURATION };
        this.loadRawChunk(stationData, range, metadata, controller.signal).then(segments => {
          runInAction(() => {
            this.setRawCache(key, segments.length > 0 ? segments : "missing");
          });
        }).catch(catchFunction).finally(finallyFunction);
      } else {
        fetchEnvelopeTile({ stationData, level, tileIndex: index, signal: controller.signal })
          .then(data => {
            runInAction(() => {
              this.envelopeCache.set(key, data ?? "missing");
            });
          }).catch(catchFunction).finally(finallyFunction);
      }
    }
  }

  // --- Private helpers (envelope) ---

  private queryEnvelope(params: SeismicViewportParams, level: number, amplitudeRange: number): ViewportQueryResult {
    const { stationData, startTime, endTime } = params;
    const startSec = startTime.toSeconds();
    const endSec = endTime.toSeconds();
    const tileIndices = getTileIndicesForViewport(startSec, endSec, level);
    const spacing = LEVEL_SPACINGS[level];

    const timestamps: NullableNumberArray = [];
    const mins: NullableNumberArray = [];
    const maxs: NullableNumberArray = [];
    let isLoading = false;

    for (const tileIndex of tileIndices) {
      const key = envelopeCacheKey(stationData, level, tileIndex);
      const entry = this.envelopeCache.get(key);

      // Fallback to one level coarser if this level is loading
      if (entry === "loading" || entry === undefined) {
        isLoading = true;
        const _range = getTileTimeRange(level, tileIndex);
        const overlapStart = Math.max(_range.start, startSec);
        const overlapEnd = Math.min(_range.end, endSec);
        const fallbackData = this.getFallbackData(level - 1, stationData, overlapStart, overlapEnd);
        if (fallbackData) {
          timestamps.push(...fallbackData.timestamps);
          mins.push(...fallbackData.mins);
          maxs.push(...fallbackData.maxs);
          continue;
        }
        // No fallback — insert nulls for this tile's time range
        this.fillNull(getTileTimeRange(level, tileIndex), spacing, timestamps, mins, maxs, startSec, endSec);
        continue;
      }

      if (entry === "missing") {
        this.fillNull(getTileTimeRange(level, tileIndex), spacing, timestamps, mins, maxs, startSec, endSec);
        continue;
      }

      // Real data — dequantize and add to arrays
      const range = getTileTimeRange(level, tileIndex);
      for (let i = 0; i < entry.mins.length; i++) {
        const t = range.start + i * spacing;
        if (t < startSec || t >= endSec) continue;
        if (entry.mins[i] === NO_DATA_SENTINEL) {
          this.addNull(t, timestamps, mins, maxs);
        } else {
          timestamps.push(t);
          mins.push(dequantize(entry.mins[i], amplitudeRange));
          maxs.push(dequantize(entry.maxs[i], amplitudeRange));
        }
      }
    }

    const info = getDataInfo(amplitudeRange, mins, maxs);
    return { level, data: [timestamps, mins, maxs], ...info, isLoading };
  }

  // --- Private helpers (raw) ---

  private rawChunkIndex(unixSeconds: number): number {
    return Math.floor(unixSeconds / RAW_CHUNK_DURATION);
  }

  private queryRaw(params: SeismicViewportParams, amplitudeRange: number): ViewportQueryResult {
    const { stationData, startTime, endTime } = params;
    const startSec = startTime.toSeconds();
    const endSec = endTime.toSeconds();
    const firstChunk = this.rawChunkIndex(startSec);
    const lastChunk = this.rawChunkIndex(endSec - 1e-9);

    const timestamps: NullableNumberArray = [];
    const values: NullableNumberArray = [];
    let isLoading = false;

    for (let ci = firstChunk; ci <= lastChunk; ci++) {
      const key = rawCacheKey(stationData, ci);
      const entry = this.getRawCache(key);

      if (entry === "loading" || entry === undefined) {
        isLoading = true;
        // Attempt fallback to L2 envelope for this chunk's time range
        const start = Math.max(ci * RAW_CHUNK_DURATION, startSec);
        const end = Math.min((ci + 1) * RAW_CHUNK_DURATION, endSec);
        const fallback = this.getFallbackData(2, stationData, start, end);
        if (fallback) {
          // Envelope fallback — push as interleaved min/max approximation (use midpoint)
          for (let i = 0; i < fallback.timestamps.length; i++) {
            timestamps.push(fallback.timestamps[i]);
            const fallbackMin = fallback.mins[i];
            const fallbackMax = fallback.maxs[i];
            values.push(fallbackMin !== null && fallbackMax !== null ? (fallbackMin + fallbackMax) / 2 : null);
          }
        }
        continue;
      }

      if (entry === "missing") continue;

      // Real segment data
      for (const segment of entry) {
        for (let i = 0; i < segment.samples.length; i++) {
          const t = segment.startTime + i / segment.sampleRate;
          if (t < startSec || t >= endSec) continue;
          timestamps.push(t);
          values.push(segment.samples[i]);
        }
      }
    }

    const info = getDataInfo(amplitudeRange, values);
    return { level: "raw", data: [timestamps, values], ...info, isLoading };
  }

  private async getAllMetadata(stationId: StationId): Promise<ChannelMetadata[]> {
    const metaKey = getStationPrefix(stationId);
    let metadata = this.metadataCache.get(metaKey);
    if (!metadata) {
      metadata = await fetchStationMetadata(stationId);
      runInAction(() => { this.metadataCache.set(metaKey, metadata!); });
    }
    return metadata;
  }

  /** Load a chunk from its day's file if there is a usable one, and otherwise download it. */
  private async loadRawChunk(
    stationData: StationData, range: TimeRange, metadata: ChannelMetadata[], signal: AbortSignal
  ): Promise<RawSegment[]> {
    const segments = await this.readRawFromDisk(stationData, range, metadata, signal);
    if (signal.aborted) throw new DOMException("Raw chunk load canceled", "AbortError");
    return segments ?? this.downloadRaw(stationData, range, metadata, signal);
  }

  /**
   * Read a chunk from the file of its day. Returns null if that can't supply it for any reason,
   * since the chunk can be downloaded instead, or if the load is canceled.
   */
  private async readRawFromDisk(
    stationData: StationData, range: TimeRange, metadata: ChannelMetadata[], signal: AbortSignal
  ): Promise<RawSegment[] | null> {
    const day = dayIndex(range.start);
    let writtenAt: number | null;
    try {
      writtenAt = await this.dayCache.dayWrittenAt(stationData, day);
    } catch {
      return null; // Most likely this browser can't store files, which needs no warning
    }
    if (signal.aborted) return null;
    if (writtenAt === null || !isSettledCopy(dayRange(day).end, writtenAt)) return null;
    try {
      const dayBuffer = await this.dayCache.readDayChunk(stationData, day);
      if (!dayBuffer || signal.aborted) return null;
      // Parsing a whole day can block the page for seconds, so parse only this chunk's records.
      const records = extractMiniseedRecords(dayBuffer, range);
      if (records.byteLength === 0) return null;
      const segments = this.parseRaw(records, stationData, range, metadata);
      return segments.length > 0 ? segments : null;
    } catch (error) {
      console.warn("Couldn't use this device's file of raw seismic data, so downloading the data instead", error);
      return null;
    }
  }

  private async downloadRaw(
    stationData: StationData, range: TimeRange, metadata: ChannelMetadata[], signal: AbortSignal
  ): Promise<RawSegment[]> {
    // Leave out the milliseconds. Browsers may hold incomplete copies under URLs that include them,
    // and "force-cache" would reuse those.
    const toQueryTime = (seconds: number) => new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
    const query = { ...stationData, startTime: toQueryTime(range.start), endTime: toQueryTime(range.end) };
    // Newer data is kept out of the browser's cache altogether, and asked for on the proxy's `live`
    // path. Otherwise a copy that was stored too early would be reused once the data itself is old enough.
    const settled = isSettledCopy(range.end, Date.now() / 1000);
    const response = await fetchRawSeismicData(query, {
      cache: settled ? "force-cache" : "no-store", live: !settled, signal
    });
    return this.parseRaw(await response.arrayBuffer(), stationData, range, metadata);
  }

  /** Parse miniSEED data into segments, keeping only the samples in [range.start, range.end). */
  private parseRaw(
    buffer: ArrayBuffer, stationData: StationData, range: TimeRange, metadata: ChannelMetadata[]
  ): RawSegment[] {
    const records = miniseed.parseDataRecords(buffer);
    const seismogram = miniseed.merge(records);

    // Extract raw segments from seisplotjs Seismogram
    const segments: RawSegment[] = [];
    if (seismogram && seismogram.segments) {
      for (const seg of seismogram.segments) {
        const { sampleRate, y } = seg;
        const segStart = seg.startTime.toSeconds();
        // The 0.01-sample allowance absorbs floating-point error, so that both chunks agree that a sample
        // on their boundary belongs to the later one. They can still disagree about one sample if a record
        // doesn't start on a whole millisecond, since seisplotjs rounds record start times to that.
        const firstIndex = Math.max(0, Math.ceil((range.start - segStart) * sampleRate - 0.01));
        const endIndex = Math.min(y.length, Math.ceil((range.end - segStart) * sampleRate - 0.01));
        if (endIndex <= firstIndex) continue;

        const startTime = segStart + firstIndex / sampleRate;
        const sensitivity = getMetadataForChannel(metadata, stationData, startTime)?.scale ?? 1;
        const samples = new Float64Array(endIndex - firstIndex);
        for (let i = 0; i < samples.length; i++) {
          samples[i] = y[firstIndex + i] / sensitivity;
        }
        segments.push({ startTime, sampleRate, samples });
      }
    }
    return segments;
  }

  // --- Raw cache LRU helpers ---

  private getRawCache(key: string): RawCacheEntry | undefined {
    const value = this.rawCache.get(key);
    if (value !== undefined) {
      this.rawCacheOrder.delete(key);
      this.rawCacheOrder.set(key, true);
    }
    return value;
  }

  private setRawCache(key: string, value: RawCacheEntry): void {
    this.rawCache.set(key, value);
    this.rawCacheOrder.delete(key);
    this.rawCacheOrder.set(key, true);
    this.evictRawCache();
  }

  private hasRawCache(key: string): boolean {
    return this.rawCache.has(key);
  }

  private deleteRawCache(key: string): void {
    this.rawCache.delete(key);
    this.rawCacheOrder.delete(key);
  }

  /** Whether any caller is showing a raw chunk or envelope tile. */
  private isVisible(key: string): boolean {
    return [...this.visibleKeys.values()].some(keys => keys.has(key));
  }

  /**
   * Evict the least recently used chunks until the samples are within the limit. Chunks that are
   * being shown are kept, even if that leaves the cache over the limit. So are chunks that are
   * loading, since cancelStale cancels the loads of chunks that aren't shown.
   */
  private evictRawCache(): void {
    let total = 0;
    for (const entry of this.rawCache.values()) total += rawEntryBytes(entry);

    for (const key of [...this.rawCacheOrder.keys()]) {
      if (total <= this.maxRawCacheBytes) return;
      const entry = this.rawCache.get(key);
      if (this.isVisible(key)) continue;
      total -= rawEntryBytes(entry);
      this.deleteRawCache(key);
    }
  }

  // --- Cancellation helpers ---

  /**
   * Cancel the fetches that no caller is showing. A fetch is started by the first caller to need
   * its key, and other callers wait on it, so it is canceled only once none of them shows the key.
   */
  private cancelStale(): void {
    for (const [callerId, callerInflight] of [...this.inflightByCallerId]) {
      for (const [key, controller] of [...callerInflight]) {
        if (this.isVisible(key)) continue;
        controller.abort();
        this.removeInflight(callerId, key, controller);

        if (this.envelopeCache.get(key) === "loading") {
          this.envelopeCache.delete(key);
        }
        // We use rawCache.get rather than getRawCache here to avoid changing when the key was last accessed
        if (this.rawCache.get(key) === "loading") {
          this.deleteRawCache(key);
        }
      }
    }
  }

  private registerInflight(callerId: string, key: string, controller: AbortController): void {
    let callerMap = this.inflightByCallerId.get(callerId);
    if (!callerMap) {
      callerMap = new Map();
      this.inflightByCallerId.set(callerId, callerMap);
    }
    callerMap.set(key, controller);
  }

  private removeInflight(callerId: string, key: string, controller: AbortController): void {
    const callerMap = this.inflightByCallerId.get(callerId);
    // A canceled fetch can finish after the caller has started another for the same key. Leave that
    // one registered so it can still be canceled.
    if (callerMap?.get(key) === controller) {
      callerMap.delete(key);
      if (callerMap.size === 0) {
        this.inflightByCallerId.delete(callerId);
      }
    }
  }
}
