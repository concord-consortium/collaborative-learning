import { DateTime } from "luxon";
import stringify from "json-stringify-pretty-compact";
import { cast, flow, getSnapshot, isAlive, types, Instance } from "mobx-state-tree";
import { EnvironmentName } from "@concord-consortium/token-service";
import { eventDocId } from "../../../../shared/seismic/models/event-database";
import { fetchModelMetadata, ModelListEntry } from "../../../../shared/seismic/models/model-metadata";
import { SECONDS_PER_DAY } from "../../../../shared/seismic/seismic-day";
import { EnvelopeTileData, TimeRange } from "../../../../shared/seismic/seismic-types";
import {
  createEnvelopeCredentialsProvider, createEnvelopeUploader, EnvelopeUploader
} from "../../../models/stores/seismic/envelope-uploader";
import { processUncoveredRanges } from "../../../models/stores/seismic/seismic-coverage-processor";
import { processEnvelopeCoverage } from "../../../models/stores/seismic/seismic-envelope-processor";
import { getUncoveredRanges, loadEvents } from "../../../models/stores/seismic/seismic-event-service";
import { DetectedEvent, ModelMetadata, SeismicEvent } from "../../../../shared/seismic/models/seismic-model-types";
import { addCasesToDataSet } from "../../../models/data/data-set";
import { addEventNumberColumn } from "../../shared-seismogram/event-number-column";
import { createEventsDataSet, getEventSource } from "../../shared-seismogram/events-table";
import { SharedDataSet, SharedDataSetType } from "../../../models/shared/shared-data-set";
import { ITileContentModel, TileContentModel } from "../../../models/tiles/tile-content";
import { ITileExportOptions } from "../../../models/tiles/tile-content-info";
import { getAppConfig, getSharedModelManager } from "../../../models/tiles/tile-environment";
import { SharedSeismogram, SharedSeismogramType } from "../../shared-seismogram/shared-seismogram";
import { StationModel, StationSnapshot } from "../../shared-seismogram/station-model";
import { kWaveRunnerTileType } from "../wave-runner-types";
import { kWaveRunnerStateVersion } from "./wave-runner-conversion";

const kEventTypeAttributeName = "eventType";

// Exported so the date pickers' Clear can reset to the same dates the model defaults to.
export const kDefaultStartDate = "2026-09-01";
export const kDefaultEndDate = "2026-10-01";

// Use the folder from the URL if the model doesn't have a label defined in the unit.
export function modelLabelFromUrl(metadataUrl: string) {
  const parts = metadataUrl.split("/");
  return parts.length > 1 ? parts[parts.length - 2] : metadataUrl;
}

export function defaultWaveRunnerContent(): WaveRunnerContentModelType {
  return WaveRunnerContentModel.create();
}

export interface ILoadEnvelopeDataOptions {
  /** Exchanges the session's portal credentials for a token-service firebase JWT. */
  getJwt: () => Promise<string>;
  /** Token-service environment; "production" default. */
  env?: EnvironmentName;
  /** Called after a run that may have uploaded tiles so cached envelope data can be refreshed. */
  onEnvelopesUpdated?: () => void;
  /** Test seams; production defaults construct real ones. */
  processEnvelopes?: typeof processEnvelopeCoverage;
  uploader?: EnvelopeUploader;
}

export const WaveRunnerContentModel = TileContentModel
  .named("WaveRunnerTool")
  .props({
    type: types.optional(types.literal(kWaveRunnerTileType), kWaveRunnerTileType),
    startDate: types.optional(types.string, kDefaultStartDate),
    endDate: types.optional(types.string, kDefaultEndDate),
    station: types.maybe(StationModel),
    version: types.optional(types.literal(kWaveRunnerStateVersion), kWaveRunnerStateVersion),
    // Keyed by selected model metadata URL.
    selectedModelUrls: types.map(types.literal(true)),
  })
  .volatile(() => ({
    isRunning: false,
    // Set by pauseModel. While isRunning is still true the run is stopping, after the day in
    // progress if there is one.
    isPaused: false,
    // True from when a day's data is ready until the model has processed it.
    isDayInProgress: false,
    runAbortController: null as AbortController | null,
    chunksProcessed: 0,
    chunksTotal: 0,
    runError: null as string | null,
    isLoadingData: false,
    loadDaysDone: 0,
    loadDaysTotal: 0,
    loadDataError: null as string | null,
    detectedEvents: [] as DetectedEvent[],
    // Fetched metadata by URL.
    modelMetadata: new Map<string, ModelMetadata>(),
    // The model a run is on, or was on when it paused.
    currentModelUrl: undefined as string | undefined,
  }))
  .views(self => ({
    get isUserResizable() {
      return true;
    },
    exportJson(options?: ITileExportOptions) {
      return stringify(getSnapshot(self), {maxLength: 200});
    },
    get sharedSeismogram(): SharedSeismogramType | undefined {
      const smm = getSharedModelManager(self);
      if (!smm?.isReady) return;
      return smm.getTileSharedModelsByType(self, SharedSeismogram)[0] as SharedSeismogramType | undefined;
    },
    get startDateISO() {
      return DateTime.fromISO(`${self.startDate}T00:00:00Z`, { zone: "utc" });
    },
    get endDateISO() {
      // The end date is inclusive (run and loadEnvelopeData add SECONDS_PER_DAY to cover the
      // whole end day), so this returns the END of that day, not its start. Otherwise a single-day
      // range collapses start and end to the same instant, giving the seismogram viewport and the
      // shared seismogram (see loadData) zero width and nothing to render.
      return DateTime.fromISO(`${self.endDate}T00:00:00Z`, { zone: "utc" }).plus({ seconds: SECONDS_PER_DAY });
    },
    get eventsDataSet(): SharedDataSetType | undefined {
      const smm = getSharedModelManager(self);
      if (!smm?.isReady) return;
      return smm.getTileSharedModelsByType(self, SharedDataSet)[0] as SharedDataSetType | undefined;
    }
  }))
  .views(self => ({
    get hasStationData() {
      return !!self.sharedSeismogram?.station;
    },
    get hasSelectedModels() {
      return self.selectedModelUrls.size > 0;
    },
    /**
     * The selected models, in the order they run and are listed:
     * the unit's `models` order, then any selected model the unit no longer lists.
     */
    get selectedModels(): ModelListEntry[] {
      const configured =
        (getAppConfig(self)?.getSetting("models", "wave-runner") as ModelListEntry[] | undefined) ?? [];
      const configuredUrls = new Set(configured.map(model => model.metadataUrl));
      const listed = configured
        .filter(model => self.selectedModelUrls.has(model.metadataUrl))
        .map(({ label, metadataUrl }) => ({ label, metadataUrl }));
      const unlisted = Array.from(self.selectedModelUrls.keys())
        .filter(url => !configuredUrls.has(url))
        .map(url => ({ label: modelLabelFromUrl(url), metadataUrl: url }));
      return [...listed, ...unlisted];
    },
    /** The model's rows: a Timeline sharing the table adds students' events to it. */
    get modelEventCaseIds(): string[] {
      const dataSet = self.eventsDataSet?.dataSet;
      return dataSet?.cases.map(c => c.__id__).filter(id => getEventSource(dataSet, id) === "model") ?? [];
    }
  }))
  .views(self => ({
    get selectedModel() {
      return self.selectedModels.find(model => model.metadataUrl === self.currentModelUrl);
    }
  }))
  .views(self => ({
    get runStatusPrefix() {
      if (!self.currentModelUrl) return "";

      const label = self.selectedModel?.label;
      return label ? `${label}: ` : "";
    },
    get eventsFound() {
      return self.isRunning || self.isPaused
        ? self.detectedEvents.length
        : self.eventsDataSet && self.modelEventCaseIds.length;
    },
    get eventTypesFound() {
      if (self.isRunning || self.isPaused) {
        return new Set(self.detectedEvents.map(event => event.eventType).filter(type => !!type));
      } else {
        const typesFound = new Set<string>();

        const dataSet = self.eventsDataSet?.dataSet;
        const attrId = dataSet?.attrFromName(kEventTypeAttributeName)?.id;
        if (attrId) {
          self.modelEventCaseIds.forEach(caseId => {
            const type = dataSet.getStrValue(caseId, attrId);
            if (type) typesFound.add(type);
          });
        }

        return typesFound;
      }
    }
  }))
  .actions(self => ({
    async loadData() {
      if (!self.station) return;

      let sharedSeismogram = self.sharedSeismogram;
      if (!sharedSeismogram) {
        const smm = getSharedModelManager(self);
        if (!smm?.isReady) return;

        sharedSeismogram = SharedSeismogram.create();
        smm.addTileSharedModel(self, sharedSeismogram, true);
      }

      const { network, station, label, location, channel } = self.station;
      sharedSeismogram.setStation({ network, station, label, location, channel });
      // Timeline It! copies this range, and the Timeline refuses a view whose start is not before
      // its end, so the end must cover the whole inclusive end day (see endDateISO).
      sharedSeismogram.setTimeRange(
        `${self.startDate}T00:00:00Z`,
        self.endDateISO.toISO() ?? `${self.endDate}T00:00:00Z`
      );
    },
    clearEventsDataSet() {
      if (!self.eventsDataSet) return;

      const smm = getSharedModelManager(self);
      if (smm?.isReady) smm.removeTileSharedModel(self, self.eventsDataSet);

      // TODO: Delete the shared dataset if it's orphaned
    },
    /** Forget a paused run's progress, e.g. because the settings it ran with have changed. */
    clearPausedRun() {
      if (!self.isPaused || self.isRunning) return;
      self.isPaused = false;
      self.detectedEvents = [];
      self.chunksProcessed = 0;
      self.chunksTotal = 0;
      self.currentModelUrl = undefined;
    }
  }))
  .actions(self => ({
    setStartDate(date: string) {
      if (self.startDate === date) return;

      self.startDate = date;
      self.loadData();
      self.clearEventsDataSet();
      self.clearPausedRun();
    },
    setEndDate(date: string) {
      if (self.endDate === date) return;

      self.endDate = date;
      self.loadData();
      self.clearEventsDataSet();
      self.clearPausedRun();
    },
    setStation(station: StationSnapshot) {
      if (self.station?.equals(station)) return;

      self.station = cast(station);
      self.loadData();
      self.clearEventsDataSet();
      self.clearPausedRun();
    },
    updateChunkProgress(done: number, total: number) {
      self.chunksProcessed = done;
      self.chunksTotal = total;
      self.isDayInProgress = false;
    },
    startDay() {
      self.isDayInProgress = true;
    },
    updateLoadProgress(done: number, total: number) {
      self.loadDaysDone = done;
      self.loadDaysTotal = total;
    },
    addDetectedEvents(modelUrl: string, events: SeismicEvent[]) {
      const key = (url: string, evt: SeismicEvent) => `${url}|${eventDocId(evt)}`;
      const seen = new Set(self.detectedEvents.map(evt => key(evt.modelUrl, evt)));
      const fresh: DetectedEvent[] = [];
      events.forEach(evt => {
        const eventKey = key(modelUrl, evt);
        if (seen.has(eventKey)) return;
        seen.add(eventKey);
        fresh.push({ ...evt, modelUrl });
      });
      self.detectedEvents = [...self.detectedEvents, ...fresh];
    },
    getOrCreateEventsDataSet(): SharedDataSetType | undefined {
      if (self.eventsDataSet) return self.eventsDataSet;

      const smm = getSharedModelManager(self);
      if (!smm?.isReady) return undefined;

      const sharedDataSet = SharedDataSet.create({ dataSet: createEventsDataSet() });
      smm.addTileSharedModel(self, sharedDataSet);
      return sharedDataSet;
    },
    /** The model's metadata, fetched once. Rejects if it cannot be loaded. */
    ensureModelMetadata: flow(function* (metadataUrl: string) {
      const cached = self.modelMetadata.get(metadataUrl);
      if (cached) return cached;

      const metadata: ModelMetadata = yield fetchModelMetadata(metadataUrl);
      if (isAlive(self)) self.modelMetadata.set(metadataUrl, metadata);
      return metadata;
    }),
  }))
  .actions(self => ({
    /** Selects the model, or deselects it if it is selected. */
    toggleModel(metadataUrl: string) {
      if (self.selectedModelUrls.has(metadataUrl)) {
        self.selectedModelUrls.delete(metadataUrl);
      } else {
        self.selectedModelUrls.set(metadataUrl, true);
        // Fetched now so a run need not wait for it.
        // A failure here is only logged: the run fetches again and reports it.
        self.ensureModelMetadata(metadataUrl)
          .catch((err: unknown) => console.error("Failed to load model metadata:", err));
      }
      self.clearEventsDataSet();
      self.clearPausedRun();
    },
    /** The one place events enter the shared dataset: a run's detections, and the column that
     *  numbers them. */
    recordDetectedEvents() {
      const dataSet = self.getOrCreateEventsDataSet()?.dataSet;
      if (dataSet) {
        const labels = new Map(self.selectedModels.map(model => [model.metadataUrl, model.label]));
        addCasesToDataSet(dataSet, self.detectedEvents.map(evt => ({
          windowStart: new Date(evt.windowStart).toISOString(),
          windowEnd: new Date(evt.windowEnd).toISOString(),
          [kEventTypeAttributeName]: evt.eventType,
          confidence: evt.confidence,
          modelLabel: labels.get(evt.modelUrl) ?? modelLabelFromUrl(evt.modelUrl),
        })));
        // Adding it is all the Wave Runner ever does about the numbers: the formula keeps them in
        // step afterwards, including when a linked table it knows nothing about edits the events.
        addEventNumberColumn(dataSet);
      }
      self.detectedEvents = [];
    },
  }))
  .actions(self => ({
    runModel: flow(function* () {
      if (self.isRunning || self.isLoadingData) return;

      // loadEnvelopeData and run are independent operations with independent errors, but the tile
      // shows only one status line (see status-and-output.tsx) with errors first in priority.
      // This must run before the guards below, not after them: a bail-out on "no model", "no
      // station", etc. is still a completed run attempt, and leaving a stale loadDataError in
      // place would let a failed load keep masking that attempt's own (possibly nonexistent)
      // result indefinitely.
      self.loadDataError = null;

      if (!self.hasSelectedModels) {
        self.runError = "No model selected";
        return;
      }
      const models = self.selectedModels;

      if (!self.station) {
        self.runError = "No station selected";
        return;
      }
      const station = self.station;

      self.clearEventsDataSet();
      self.runError = null;
      self.isRunning = true;
      // Every run starts from empty progress and from the first model.
      // A resumed run gets the paused run's events back from the database when it can reach it,
      // and skips the days and models it has already covered.
      self.isPaused = false;
      self.isDayInProgress = false;
      self.detectedEvents = [];
      self.chunksProcessed = 0;
      self.chunksTotal = 0;
      self.currentModelUrl = undefined;
      const abortController = new AbortController();
      self.runAbortController = abortController;

      // The label of the model being run, for the error message.
      let currentModelLabel = models[0].label;

      try {
        const startDate = new Date(`${self.startDate}T00:00:00Z`);
        const endDate = new Date(`${self.endDate}T00:00:00Z`);
        const startMs = startDate.getTime();
        const endMs = endDate.getTime();

        // endDate is inclusive, so start == end is a valid single-day range, matching loadEnvelopeData.
        if (isNaN(startMs) || isNaN(endMs) || endMs < startMs) {
          self.runError = "Invalid date range. End date must not be before start date.";
          return;
        }

        // endDate is inclusive: the range extends through the end of that UTC day.
        const rangeSec: TimeRange = { start: startMs / 1000, end: endMs / 1000 + SECONDS_PER_DAY };
        const rangeDays = (rangeSec.end - rangeSec.start) / SECONDS_PER_DAY;

        for (const model of models) {
          currentModelLabel = model.label;
          self.currentModelUrl = model.metadataUrl;
          self.updateChunkProgress(0, rangeDays);

          const metadata: ModelMetadata = yield self.ensureModelMetadata(model.metadataUrl);
          if (!isAlive(self)) return;
          const modelId = metadata.id;

          // Load previously stored events and coverage; fall back to a full local run if unavailable.
          let uncovered: TimeRange[] = [rangeSec];
          try {
            // One time for both, so they agree on which days' provisional results still stand.
            const nowSec = Date.now() / 1000;
            const prior: SeismicEvent[] = yield loadEvents(station, modelId, rangeSec, nowSec);
            if (!isAlive(self)) return;
            self.addDetectedEvents(model.metadataUrl, prior);
            uncovered = yield getUncoveredRanges(station, modelId, rangeSec, nowSec);
          } catch (err) {
            console.warn("Seismic event database unavailable; processing the full range:", err);
          }
          if (!isAlive(self)) return;

          // Count days already covered by earlier (e.g. paused) runs as done, so progress is
          // reported against the whole range.
          const days: Awaited<ReturnType<typeof processUncoveredRanges>> = yield processUncoveredRanges({
            stationData: station, metadata, range: rangeSec, uncovered,
            onEvents: events => isAlive(self) && self.addDetectedEvents(model.metadataUrl, events),
            onProgress: (progress, total) =>
              isAlive(self) && self.updateChunkProgress(rangeDays - total + progress, rangeDays),
            onDayDownloaded: () => isAlive(self) && self.startDay(),
            signal: abortController.signal,
          });
          if (!isAlive(self)) return;

          if (abortController.signal.aborted) {
            // If anything is left to do, stay paused, keeping the events found so far for display.
            // An abort that left nothing falls through and completes the run.
            const isLastModel = model === models[models.length - 1];
            const moreDaysToProcess = days.processed + days.skipped < days.total;
            if (!isLastModel || moreDaysToProcess) return;

            self.isPaused = false;
          }
        }

        self.recordDetectedEvents();
      } catch (err: unknown) {
        console.error("Wave Runner runModel error:", err);
        if (!isAlive(self)) return;
        const message = err instanceof Error ? err.message : String(err);
        self.runError = `Error running ${currentModelLabel}: ${message}`;
        self.isPaused = false;
      } finally {
        if (isAlive(self)) {
          self.isRunning = false;
          self.isDayInProgress = false;
          self.runAbortController = null;
          // A paused run keeps its model so the status can name it.
          if (!self.isPaused) self.currentModelUrl = undefined;
        }
      }
    }),
    /** Stops the run after the day in progress, if any, so Run can resume it. */
    pauseModel() {
      if (!self.isRunning || self.isPaused) return;
      self.isPaused = true;
      self.runAbortController?.abort();
    },
    beforeDestroy() {
      self.runAbortController?.abort();
    },
    /** Generate + upload any missing envelope tiles for the current station and date range
     *  so the waveform display has data. */
    loadEnvelopeData: flow(function* (options: ILoadEnvelopeDataOptions) {
      if (self.isRunning || self.isLoadingData) return;
      if (!self.station) return;
      const station = self.station;

      // Keep the shared seismogram in sync (the pre-upload behavior of Load Data).
      self.loadData();

      const startMs = new Date(`${self.startDate}T00:00:00Z`).getTime();
      const endMs = new Date(`${self.endDate}T00:00:00Z`).getTime();
      // endDate is inclusive, so equal dates are a valid single-day range.
      if (isNaN(startMs) || isNaN(endMs) || endMs < startMs) {
        self.loadDataError = "Invalid date range. End date must not be before start date.";
        return;
      }
      const range: TimeRange = { start: startMs / 1000, end: endMs / 1000 + SECONDS_PER_DAY };

      // See the matching comment in runModel: the two operations' errors must not outlive
      // each other, since the status line shows whichever is set with no way to tell it is stale.
      self.loadDataError = null;
      self.runError = null;
      self.isLoadingData = true;
      self.loadDaysDone = 0;
      self.loadDaysTotal = 0;

      const uploader = options.uploader ?? createEnvelopeUploader({
        getCredentials: createEnvelopeCredentialsProvider({ getJwt: options.getJwt, env: options.env }),
      });

      // Assume tiles may have landed unless the run reports otherwise: a thrown error can
      // still have uploaded tiles first, so refresh conservatively.
      let uploadedTiles = 1;
      try {
        const run = options.processEnvelopes ?? processEnvelopeCoverage;
        const result = yield run({
          stationData: station, range,
          uploadTile: (level: number, tileIndex: number, tile: EnvelopeTileData) =>
            uploader.uploadTile(station, level, tileIndex, tile),
          onProgress: (done: number, total: number) => self.updateLoadProgress(done, total),
        });
        uploadedTiles = result.uploadedTiles;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        self.loadDataError = `Error loading data: ${message}`;
        console.error("Wave Runner loadEnvelopeData error:", err);
      } finally {
        self.isLoadingData = false;
        if (uploadedTiles > 0) options.onEnvelopesUpdated?.();
      }
    }),
  }));

export interface WaveRunnerContentModelType extends Instance<typeof WaveRunnerContentModel> {}

export function isWaveRunnerContentModel(model?: ITileContentModel): model is WaveRunnerContentModelType {
  return model?.type === kWaveRunnerTileType;
}
