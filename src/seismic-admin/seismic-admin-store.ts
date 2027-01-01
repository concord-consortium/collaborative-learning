import { makeAutoObservable, runInAction } from "mobx";
import { FINEST_LEVEL } from "../../shared/seismic/envelopes/envelope-config";
import {
  classifyEnvelopeDayCoverage, EnvelopeTileUploads, listEnvelopeTiles
} from "../../shared/seismic/envelopes/envelope-coverage";
import { classifyDayCoverage } from "../../shared/seismic/models/event-database";
import { fetchModelMetadata, ModelListEntry } from "../../shared/seismic/models/model-metadata";
import { createOpfsCache, SeismicCache } from "../../shared/seismic/opfs-seismic-cache";
import { dayNeedsDownload } from "../../shared/seismic/raw-data-settle";
import { dayIndex, dayRange, SECONDS_PER_DAY, utcDayFromString } from "../../shared/seismic/seismic-day";
import { ModelMetadata, SeismicEvent } from "../../shared/seismic/models/seismic-model-types";
import { DayCoverageState, StationConfig, StationData, TimeRange } from "../../shared/seismic/seismic-types";
import { getStationChannelPrefix } from "../../shared/seismic/station-addressing";
import {
  createEnvelopeCredentialsProvider, createEnvelopeUploader, EnvelopeUploader
} from "../models/stores/seismic/envelope-uploader";
import { processUncoveredRanges, ProcessCoverageOptions } from "../models/stores/seismic/seismic-coverage-processor";
import { DONE, SeismicDownloadService } from "../models/stores/seismic/seismic-download-service";
import { processEnvelopeCoverage } from "../models/stores/seismic/seismic-envelope-processor";
import { getUncoveredRanges, loadEvents } from "../models/stores/seismic/seismic-event-service";
import { loadFilters, saveFilters } from "./utils/admin-persistence";
import { mergeStations, missingDayCount, getStationLabel } from "./utils/seismic-admin-utils";

type AdminCache = Pick<SeismicCache, "listStations" | "dayWrittenAt" | "stationRawBytes" | "deleteDaysInRange">;

export interface DownloadUpdate {
  completed: number;
  total: number;
  // The day that just landed in OPFS, absent on the final summary update.
  day?: number;
  // Bytes written for that day; 0 when its saved file was used.
  bytes?: number;
}

/** Reports a station's download as each day lands. */
export type DownloadProgress = (update: DownloadUpdate) => void;

/** Download one station's missing days into OPFS and wait for completion. Production default;
 *  tests inject their own to bypass the Web Worker.
 */
async function defaultDownloadStation(
  station: StationConfig, startSec: number, endSec: number, onProgress?: DownloadProgress
) {
  const service = new SeismicDownloadService();
  service.ensureRange({
    network: station.network, station: station.station, channel: station.channel,
    location: station.location ?? "", startSec, endSec, proxy: true,
  });
  // Drain the ready queue until the download reports done, reporting each day as it lands.
  let day: number | typeof DONE;
  while ((day = await service.nextReadyDay()) !== DONE) {
    onProgress?.({
      completed: service.completed, total: service.total, day, bytes: service.bytesForDay(day),
    });
  }
  onProgress?.({ completed: service.completed, total: service.total });
}

export interface SeismicAdminDeps {
  cache?: AdminCache;
  stations?: StationConfig[];
  models?: ModelListEntry[];
  fetchMetadata?: (metadataUrl: string) => Promise<ModelMetadata>;
  downloadStation?: (
    station: StationConfig, startSec: number, endSec: number, onProgress?: DownloadProgress
  ) => Promise<void>;
  eventService?: {
    getUncoveredRanges: (s: StationData, model: string, range: TimeRange, nowSec?: number) => Promise<TimeRange[]>;
    loadEvents: (s: StationData, model: string, range: TimeRange, nowSec?: number) => Promise<SeismicEvent[]>;
  };
  processCoverage?: (options: ProcessCoverageOptions) => Promise<{ processed: number; skipped: number; total: number }>;
  listEnvelopeTiles?: (s: StationData) => Promise<EnvelopeTileUploads>;
  processEnvelopes?: typeof processEnvelopeCoverage;
  envelopeUploader?: EnvelopeUploader;
}

export type CoverageLoadState = "pending" | "loaded" | "error";

/** One station × model pair's event coverage, as loaded from the event database. */
export interface CoverageStats {
  state: CoverageLoadState;
  dayStates?: Map<number, DayCoverageState>;
  eventCount?: number;
}

/** One station's envelope coverage: the L2 tiles listed from S3. */
export interface EnvelopeCoverageStats {
  state: CoverageLoadState;
  tiles?: EnvelopeTileUploads;
}

export interface ModelStats {
  eventCount?: number;
  coveredDays: Map<string, Set<number>>; // Days fully covered for each station, keyed by station key
  partialDays: Map<string, Set<number>>; // Days partially covered for each station, keyed by station key
  coveredDayCount: number; // Total days fully covered for all stations
  partialDayCount: number; // Total days partially covered for all stations
  totalDays: number
}

export function coverageKey(stationKey: string, modelUrl: string) {
  return `${stationKey}|${modelUrl}`;
}

interface StationStats {
  bytes: number;
  /** The days that have a file. */
  cachedDays?: Set<number>;
  /** How many files the selected stations have in all. Only on the stats for all selected stations. */
  cachedCount?: number;
  /** The days a download would fetch: those with no file, and those whose file was written too soon. */
  missingCount: number;
}

export class SeismicAdminStore {
  startDate = "2026-01-01";
  endDate = "2026-01-31";
  stations = new Map<string, StationConfig>();   // keyed by getStationChannelPrefix
  selectedStations = new Set<string>();          // same keys
  stats = new Map<string, StationStats>();
  models = new Map<string, ModelListEntry>();    // keyed by metadataUrl
  selectedModels = new Set<string>();            // same keys; persisted
  modelMetadata = new Map<string, ModelMetadata | "error">();
  modelCoverage = new Map<string, CoverageStats>(); // keyed by coverageKey(stationKey, modelUrl)
  envelopeCoverage = new Map<string, EnvelopeCoverageStats>();   // keyed by stationKey
  feedback = "";
  authReady = false;
  portalReady = false;
  // True while a long-running operation (download/update/delete) is in flight, blocking other actions.
  isBusy = false;

  private cache: AdminCache;
  private envelopeUploader?: EnvelopeUploader;
  // True once a selection has been persisted, so refresh() won't re-select everything.
  private hasSavedStationSelection = false;
  private hasSavedModelSelection = false;

  constructor(private deps: SeismicAdminDeps = {}) {
    this.cache = deps.cache ?? createOpfsCache();

    const saved = loadFilters();
    if (saved.startDate) this.startDate = saved.startDate;
    if (saved.endDate) this.endDate = saved.endDate;
    if (saved.selectedStations) {
      this.selectedStations = new Set(saved.selectedStations);
      this.hasSavedStationSelection = true;
    }

    (deps.models ?? []).forEach(m => this.models.set(m.metadataUrl, m));
    if (saved.selectedModels) {
      // A restored selection may name models the catalog no longer declares.
      this.selectedModels = new Set(saved.selectedModels.filter(url => this.models.has(url)));
      this.hasSavedModelSelection = true;
    } else {
      // Select everything by default, but never override a selection the user saved.
      for (const url of this.models.keys()) this.selectedModels.add(url);
    }

    // `deps`, `cache`, and `envelopeUploader` are injected dependencies, not observable state.
    makeAutoObservable<SeismicAdminStore, "deps" | "cache" | "envelopeUploader">(
      this, { deps: false, cache: false, envelopeUploader: false }, { autoBind: true });
  }

  private save() {
    saveFilters({
      startDate: this.startDate, endDate: this.endDate,
      selectedStations: [...this.selectedStations], selectedModels: [...this.selectedModels],
    });
  }

  get selectedStationList() {
    const selectedStationList: StationConfig[] = [];
    this.selectedStations.forEach(key => {
      const station = this.stations.get(key);
      if (station) selectedStationList.push(station);
    });
    return selectedStationList;
  }

  get selectedModelList(): ModelListEntry[] {
    const list: ModelListEntry[] = [];
    this.selectedModels.forEach(url => {
      const model = this.models.get(url);
      if (model) list.push(model);
    });
    return list;
  }

  private get firstSec() {
    return utcDayFromString(this.startDate);
  }

  get firstDay() {
    const { firstSec } = this;
    if (firstSec !== undefined) return dayIndex(firstSec);
  }

  private get lastSec() {
    return utcDayFromString(this.endDate);
  }

  get lastDay() {
    const { lastSec } = this;
    if (lastSec) return dayIndex(lastSec);
  }

  /** endDate is inclusive: the range extends through the end of that UTC day (matches Wave Runner). */
  private get rangeSec(): TimeRange | undefined {
    const { firstSec, lastSec } = this;
    if (firstSec === undefined || lastSec === undefined) return;
    return { start: firstSec, end: lastSec + SECONDS_PER_DAY };
  }

  get selectedMissingRawDays() {
    let total = 0;
    this.selectedStations.forEach(key => {
      total += this.stats.get(key)?.missingCount ?? 0;
    });
    return total;
  }

  get selectedBytes() {
    let total = 0;
    this.selectedStations.forEach(key => {
      total += this.stats.get(key)?.bytes ?? 0;
    });
    return total;
  }

  setRange(start: string, end: string) {
    this.startDate = start;
    this.endDate = end;
    this.save();
    void this.loadAllStats();
    void this.loadAllCoverageStats();
  }

  toggleStation(key: string) {
    if (this.selectedStations.has(key)) {
      this.selectedStations.delete(key);
    } else {
      this.selectedStations.add(key);
    }
    this.hasSavedStationSelection = true;
    this.save();
    void this.loadAllCoverageStats();
  }

  toggleModel(url: string) {
    if (this.selectedModels.has(url)) {
      this.selectedModels.delete(url);
    } else {
      this.selectedModels.add(url);
    }
    this.hasSavedModelSelection = true;
    this.save();
    void this.loadAllCoverageStats();
  }

  /** Resolve (and cache) a model's metadata; undefined when it failed to load. */
  async ensureModelMetadata(url: string): Promise<ModelMetadata | undefined> {
    const cached = this.modelMetadata.get(url);
    if (cached === "error") return undefined;
    if (cached) return cached;
    try {
      const fetcher = this.deps.fetchMetadata ?? fetchModelMetadata;
      const metadata = await fetcher(url);
      runInAction(() => this.modelMetadata.set(url, metadata));
      return metadata;
    } catch (err) {
      console.warn("Failed to load model metadata:", url, err);
      runInAction(() => this.modelMetadata.set(url, "error"));
      return undefined;
    }
  }

  async loadCoverageStats(station: StationConfig, modelUrl: string) {
    const key = coverageKey(getStationChannelPrefix(station), modelUrl);
    const range = this.rangeSec;
    if (!this.authReady || !range) return;
    runInAction(() => this.modelCoverage.set(key, { state: "pending" }));

    const metadata = await this.ensureModelMetadata(modelUrl);
    if (!metadata) {
      runInAction(() => this.modelCoverage.set(key, { state: "error" }));
      return;
    }
    try {
      const svc = this.deps.eventService ?? { getUncoveredRanges, loadEvents };
      // One time for both, so they agree on which days' provisional results still stand.
      const nowSec = Date.now() / 1000;
      const gaps = await svc.getUncoveredRanges(station, metadata.id, range, nowSec);
      const events = await svc.loadEvents(station, metadata.id, range, nowSec);
      runInAction(() => this.modelCoverage.set(key, {
        state: "loaded",
        dayStates: classifyDayCoverage(gaps, range),
        eventCount: events.length,
      }));
    } catch (err) {
      console.warn("Failed to load coverage stats:", err);
      runInAction(() => this.modelCoverage.set(key, { state: "error" }));
    }
  }

  /** Not gated on authReady — the S3 listing is anonymous. The listing is also
   *  range-independent: day states are derived against the current range on read. */
  async loadEnvelopeCoverage(station: StationConfig) {
    const key = getStationChannelPrefix(station);
    runInAction(() => this.envelopeCoverage.set(key, { state: "pending" }));
    try {
      const list = this.deps.listEnvelopeTiles ?? listEnvelopeTiles;
      const tiles = await list(station);
      runInAction(() => this.envelopeCoverage.set(key, { state: "loaded", tiles }));
    } catch (err) {
      console.warn("Failed to list envelope tiles:", err);
      runInAction(() => this.envelopeCoverage.set(key, { state: "error" }));
    }
  }

  envelopeCoverageFor(stationKey: string): EnvelopeCoverageStats {
    return this.envelopeCoverage.get(stationKey) ?? { state: "pending" };
  }

  /** Sequential on purpose: avoids a request stampede across stations × models. */
  async loadAllCoverageStats() {
    for (const station of this.selectedStationList) {
      await this.loadEnvelopeCoverage(station);
      for (const url of this.selectedModels) {
        await this.loadCoverageStats(station, url);
      }
    }
  }

  coverageFor(stationKey: string, modelUrl: string): CoverageStats {
    return this.modelCoverage.get(coverageKey(stationKey, modelUrl)) ?? { state: "pending" };
  }

  private pairFullyCovered(stats: CoverageStats | undefined): boolean {
    return stats?.state === "loaded" && !!stats.dayStates &&
      [...stats.dayStates.values()].every(s => s === "covered");
  }

  /** Pending or errored envelope listings are NOT fully covered — unknown ≠ covered. */
  envelopesFullyCovered(stationKey?: string): boolean {
    const stationKeys = stationKey ? [stationKey] : [...this.selectedStations];
    if (stationKeys.length === 0) return false;
    return stationKeys.every(sk => {
      const dayStates = this.envelopeDayStates(sk);
      return !!dayStates && [...dayStates.values()].every(s => s === "covered");
    });
  }

  /** Pending or errored stats are NOT fully covered — unknown ≠ covered. */
  isFullyCovered(stationKey?: string): boolean {
    if (!this.envelopesFullyCovered(stationKey)) return false;
    if (this.selectedModels.size === 0) return false;
    const stationKeys = stationKey ? [stationKey] : [...this.selectedStations];
    if (stationKeys.length === 0) return false;
    return stationKeys.every(sk =>
      [...this.selectedModels].every(url => this.pairFullyCovered(this.modelCoverage.get(coverageKey(sk, url)))));
  }

  get rangeDays() {
    const { firstDay, lastDay } = this;
    return firstDay !== undefined && lastDay !== undefined ? lastDay - firstDay + 1 : 0;
  }

  /** Accumulate covered/partial day sets and counts across stations. Shared by modelStats and envelopeStats. */
  private collectDayStats(
    stationKeys: Set<string>,
    getDayStates: (stationKey: string) => Map<number, DayCoverageState> | undefined
  ): ModelStats {
    const coveredDays = new Map<string, Set<number>>();
    const partialDays = new Map<string, Set<number>>();
    let coveredDayCount = 0;
    let partialDayCount = 0;
    let totalDays = 0;
    const { rangeDays } = this;

    stationKeys.forEach(sk => {
      totalDays += rangeDays;
      const dayStates = getDayStates(sk);
      if (!dayStates) return;

      const stationCoveredDays = new Set<number>();
      coveredDays.set(sk, stationCoveredDays);
      const stationPartialDays = new Set<number>();
      partialDays.set(sk, stationPartialDays);
      dayStates.forEach((state, day) => {
        if (state === "covered") {
          stationCoveredDays.add(day);
          coveredDayCount++;
        } else if (state === "partial") {
          stationPartialDays.add(day);
          partialDayCount++;
        }
      });
    });

    return { coveredDays, partialDays, coveredDayCount, partialDayCount, totalDays };
  }

  /** Derived per-day envelope coverage for a station; undefined until its listing loads. */
  envelopeDayStates(stationKey: string): Map<number, DayCoverageState> | undefined {
    const stats = this.envelopeCoverage.get(stationKey);
    const range = this.rangeSec;
    if (stats?.state !== "loaded" || !stats.tiles || !range) return;
    return classifyEnvelopeDayCoverage(stats.tiles, range);
  }

  /** Envelope coverage stats for one station, or all selected stations when stationKey is absent. */
  envelopeStats(stationKey?: string): ModelStats {
    const stations = stationKey ? new Set([stationKey]) : this.selectedStations;
    return this.collectDayStats(stations, sk => this.envelopeDayStates(sk));
  }

  /** Coverage stats for a single model. When stationKey is present, the stats are just
   *  for that station. When it is absent, stats are for all selected stations.
   */
  modelStats(modelUrl: string, stationKey?: string): ModelStats {
    const stations = stationKey ? new Set([stationKey]) : this.selectedStations;
    let eventCount = 0;
    stations.forEach(sk => {
      const stats = this.modelCoverage.get(coverageKey(sk, modelUrl));
      if (stats?.state === "loaded") eventCount += stats.eventCount ?? 0;
    });
    const dayStats = this.collectDayStats(stations,
      sk => this.modelCoverage.get(coverageKey(sk, modelUrl))?.dayStates);
    return { eventCount, ...dayStats };
  }

  async refresh() {
    const opfs = await this.cache.listStations();
    const merged = mergeStations(opfs, this.deps.stations ?? []);
    runInAction(() => {
      this.stations = merged;
      // A restored selection may name stations that no longer exist.
      for (const key of [...this.selectedStations]) {
        if (!merged.has(key)) this.selectedStations.delete(key);
      }
      // Select everything by default, but never override a selection the user saved.
      if (this.selectedStations.size === 0 && !this.hasSavedStationSelection) {
        for (const key of merged.keys()) this.selectedStations.add(key);
      }
      // A cached metadata failure may have been transient; refresh retries it.
      // Successful entries stay cached.
      for (const [url, value] of [...this.modelMetadata]) {
        if (value === "error") this.modelMetadata.delete(url);
      }
    });
    await this.loadAllStats();
    await this.loadAllCoverageStats();
  }

  async loadAllStats() {
    for (const s of this.stations.values()) await this.loadStats(s);
  }

  get allStats(): StationStats {
    let cachedCount = 0;
    this.selectedStations.forEach(key => {
      cachedCount += this.stats.get(key)?.cachedDays?.size ?? 0;
    });
    return {
      bytes: this.selectedBytes,
      cachedCount,
      missingCount: this.selectedMissingRawDays
    };
  }

  statsFor(key: string): StationStats {
    return this.stats.get(key) ?? { bytes: 0, missingCount: 0 };
  }

  private async loadStats(s: StationConfig) {
    const { firstDay, lastDay } = this;
    if (firstDay === undefined || lastDay === undefined) return;

    const bytes = await this.cache.stationRawBytes(s, firstDay, lastDay);
    const nowSec = Date.now() / 1000;
    const cachedDays = new Set<number>();
    let currentDays = 0;
    for (let day = firstDay; day <= lastDay; day++) {
      const writtenAt = await this.cache.dayWrittenAt(s, day);
      if (writtenAt === null) continue;
      cachedDays.add(day);
      if (!dayNeedsDownload(dayRange(day).end, writtenAt, nowSec)) currentDays++;
    }
    const missingCount = missingDayCount(currentDays, firstDay, lastDay);
    runInAction(() => {
      this.stats.set(getStationChannelPrefix(s), { cachedDays, bytes, missingCount });
    });
  }

  /** Tracks whether a long-running public operation is underway,
   *  blocking additional simultaneous operations via the gui. */
  private async withBusy(operation: () => Promise<void>) {
    if (this.isBusy) return;
    this.isBusy = true;
    try {
      await operation();
    } finally {
      runInAction(() => { this.isBusy = false; });
    }
  }

  async deleteRaw(key: string) {
    await this.withBusy(() => this.deleteRawForStation(key));
  }

  private async deleteRawForStation(key: string) {
    const { firstDay, lastDay } = this;
    const s = this.stations.get(key);
    if (!s || firstDay === undefined || lastDay === undefined) return;

    await this.cache.deleteDaysInRange(s, firstDay, lastDay);
    await this.loadStats(s);
  }

  setFeedback(message: string) {
    this.feedback = message;
  }

  setAuthReady(ready = true) {
    this.authReady = ready;
    // Coverage loads are gated on auth; kick them off only when auth becomes ready.
    if (ready) void this.loadAllCoverageStats();
  }

  /** Wire up the S3 upload path once a portal JWT source exists. env selects the
   *  token-service environment ("production" default; "staging" for testing). */
  setPortalAuth(getJwt: () => Promise<string>, env?: "staging" | "production") {
    this.envelopeUploader = this.deps.envelopeUploader ??
      createEnvelopeUploader({ getCredentials: createEnvelopeCredentialsProvider({ getJwt, env }) });
    this.portalReady = true;
  }

  async downloadStation(key: string) {
    await this.withBusy(async () => {
      const s = this.stations.get(key);
      if (!s) return;

      await this.download(s);
      this.setFeedback(`Finished downloading data for ${getStationLabel(s)}.`);
    });
  }

  async deleteAllSelected() {
    await this.withBusy(async () => {
      // Snapshot the live selection: a header toggle mid-run must not change this run's set.
      for (const key of [...this.selectedStations]) await this.deleteRawForStation(key);
    });
  }

  async downloadAllSelected() {
    await this.withBusy(async () => {
      // Download stations sequentially to ensure shared-proxy limit is respected
      const stations = this.selectedStationList;
      for (let i = 0; i < stations.length; i++) {
        await this.download(stations[i], `Station ${i + 1} of ${stations.length} — `);
      }
      this.setFeedback(`Finished downloading data for ${stations.length} station${stations.length === 1 ? "" : "s"}.`);
    });
  }

  async updateStation(key: string) {
    await this.withBusy(async () => {
      const s = this.stations.get(key);
      if (!s) return;
      const ok = await this.updateSingleStation(key);
      this.setFeedback(ok
        ? `Finished updating ${getStationLabel(s)}.`
        : `Finished updating ${getStationLabel(s)} with failures.`);
    });
  }

  async updateAllSelected() {
    await this.withBusy(async () => {
      const stationKeys = [...this.selectedStations];
      let failures = 0;
      for (let i = 0; i < stationKeys.length; i++) {
        const ok = await this.updateSingleStation(stationKeys[i], `Station ${i + 1} of ${stationKeys.length} — `);
        if (!ok) failures++;
      }
      const n = stationKeys.length;
      this.setFeedback(failures
        ? `Finished updating ${n} station${n === 1 ? "" : "s"}; ${failures} had failures.`
        : `Finished updating ${n} station${n === 1 ? "" : "s"}.`);
    });
  }

  /** Generate + upload missing envelopes, then generate events for each selected model's
   *  uncovered days. Each step downloads only the raw days it needs. Returns false if
   *  anything failed. */
  private async updateSingleStation(key: string, prefix = ""): Promise<boolean> {
    const stationData = this.stations.get(key);
    const range = this.rangeSec;
    if (!stationData || !range || !this.authReady) return false;

    const uploader = this.envelopeUploader;
    if (!this.portalReady || !uploader) return false;

    this.setFeedback(`${prefix}Updating ${getStationLabel(stationData)}...`);

    let ok = true;

    // 1) Envelopes for days not fully covered in S3.
    try {
      const run = this.deps.processEnvelopes ?? processEnvelopeCoverage;
      await run({
        stationData, range, proxy: true,
        uploadTile: (level, tileIndex, tile) => uploader.uploadTile(stationData, level, tileIndex, tile),
        onProgress: (done, total) => this.setFeedback(
          `${prefix}${getStationLabel(stationData)} — envelopes: day ${done} of ${total}`),
        onDayDownloaded: (day, bytes) => this.markDayCached(key, day, bytes),
        onTileUploaded: (level, tileIndex) => {
          if (level === FINEST_LEVEL) this.markTileUploaded(key, tileIndex);
        },
      });
    } catch (err) {
      console.warn("Envelope update failed:", err);
      this.setFeedback(`${prefix}Envelope update failed for ${getStationLabel(stationData)}.`);
      ok = false;
    }
    // Reconcile with the actual listing; the incremental updates above are an estimate.
    await this.loadEnvelopeCoverage(stationData);

    // 2) Events for uncovered days, model by model. Snapshot the live selection:
    // a header toggle mid-run must not change this run's set.
    for (const url of [...this.selectedModels]) {
      const label = this.models.get(url)?.label ?? url;
      const metadata = await this.ensureModelMetadata(url);
      if (!metadata) {
        this.setFeedback(`${prefix}Skipping ${label}: model metadata unavailable.`);
        ok = false;
        continue;
      }
      try {
        const run = this.deps.processCoverage ?? processUncoveredRanges;
        await run({
          stationData, metadata, range,
          proxy: true,
          onProgress: (progress, total) => this.setFeedback(
            `${prefix}${getStationLabel(stationData)} — ${label}: day ${progress} of ${total}`),
          onDayCovered: day => this.markDayCovered(key, url, day),
          onDayDownloaded: (day, bytes) => this.markDayCached(key, day, bytes),
        });
      } catch (err) {
        console.warn("Update failed:", err);
        this.setFeedback(`${prefix}Update failed for ${getStationLabel(stationData)} — ${label}.`);
        ok = false;
      }
      await this.loadCoverageStats(stationData, url);
    }
    // Reconcile with what's actually on disk; both steps may have downloaded raw days
    // and the incremental markDayCached updates above are an estimate.
    await this.loadStats(stationData);
    return ok;
  }

  /** Fold a freshly-covered day into a pair's coverage stats so its timeline fills in live.
   *  Ignored unless that pair's coverage is already loaded — the post-model reload
   *  reconciles, and an unloaded pair must not have an entry synthesized for it. */
  markDayCovered(stationKey: string, modelUrl: string, day: number) {
    const stats = this.modelCoverage.get(coverageKey(stationKey, modelUrl));
    if (stats?.state !== "loaded" || !stats.dayStates) return;
    stats.dayStates.set(day, "covered");
  }

  /** Fold a freshly-uploaded L2 tile into a station's envelope coverage so its timeline
   *  fills in live. Ignored unless that station's coverage is already loaded — the
   *  post-upload reload reconciles. */
  markTileUploaded(stationKey: string, tileIndex: number) {
    const stats = this.envelopeCoverage.get(stationKey);
    if (stats?.state !== "loaded" || !stats.tiles) return;
    stats.tiles.set(tileIndex, Date.now() / 1000);
  }

  /** Fold a freshly-downloaded day into a station's stats so its timeline fills in live. */
  markDayCached(key: string, day: number, bytes: number) {
    const stats = this.stats.get(key);
    // Guard against a repeated day: it would double-count bytes and drive missingCount negative.
    if (!stats?.cachedDays || stats.cachedDays.has(day)) return;

    stats.cachedDays.add(day);
    stats.missingCount--;
    stats.bytes += bytes;
  }

  private async download(s: StationConfig, prefix = "") {
    if (this.firstSec === undefined || this.lastSec === undefined) return;

    const run = this.deps.downloadStation ?? defaultDownloadStation;
    const name = getStationLabel(s);
    const key = getStationChannelPrefix(s);
    const genericFeedback = `${prefix}Downloading data for ${name}...`;
    this.setFeedback(genericFeedback);
    await run(s, this.firstSec, this.lastSec, ({ completed, total, day, bytes }) => {
      if (day !== undefined) this.markDayCached(key, day, bytes ?? 0);
      // `total` is 0 until the first progress event arrives.
      this.setFeedback(total > 0
        ? `${prefix}Downloading day ${completed} of ${total} for ${name}`
        : genericFeedback);
    });
    // Reconcile against what's actually on disk; the incremental updates above are an estimate.
    await this.loadStats(s);
  }
}
