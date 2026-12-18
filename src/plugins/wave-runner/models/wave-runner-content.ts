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
import { ensureClassDataset, fetchLabels } from "../../../models/stores/seismic/class-label-service";
import { ClassLabel, IClassLabelContext, stationKeyFor } from "../../../models/stores/seismic/class-labels";
import { ModelMetadata, SeismicEvent } from "../../../../shared/seismic/models/seismic-model-types";
import { IDataSet } from "../../../models/data/data-set";
import {
  addModelEventRows, applyLabelsToDataSet, createClassEventsDataSet, kEventTypeAttrName, kModelSource,
  kSourceAttrName
} from "../../shared-seismogram/class-events-dataset";
import { SharedDataSet, SharedDataSetType } from "../../../models/shared/shared-data-set";
import { ITileContentModel, TileContentModel } from "../../../models/tiles/tile-content";
import { ITileExportOptions } from "../../../models/tiles/tile-content-info";
import { getAppConfig, getSharedModelManager } from "../../../models/tiles/tile-environment";
import { SharedSeismogram, SharedSeismogramType } from "../../shared-seismogram/shared-seismogram";
import { StationModel, StationSnapshot } from "../../shared-seismogram/station-model";
import { kWaveRunnerTileType } from "../wave-runner-types";

// Exported so the date pickers' Clear can reset to the same dates the model defaults to.
export const kDefaultStartDate = "2026-09-01";
export const kDefaultEndDate = "2026-10-01";

export function defaultWaveRunnerContent(): WaveRunnerContentModelType {
  return WaveRunnerContentModel.create();
}

/** The ids of the rows a model detected. A dataset without a source column is all model rows. */
function modelEventCaseIds(dataSet: IDataSet): string[] {
  const sourceAttrId = dataSet.attrFromName(kSourceAttrName)?.id;
  const ids = dataSet.cases.map(aCase => aCase.__id__);
  return sourceAttrId ? ids.filter(id => dataSet.getValue(id, sourceAttrId) === kModelSource) : ids;
}

export interface IRunModelOptions {
  /** When given, the run's events dataset also gets the class's live labels for its station and range. */
  classLabels?: IClassLabelContext;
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
    selectedModelUrl: types.maybe(types.string),
  })
  .volatile(() => ({
    isRunning: false,
    // Set by pauseModel. While isRunning is still true the run is stopping, after the day in
    // progress if there is one.
    isPaused: false,
    // True from when a day's data is ready until the model has processed it.
    isDayInProgress: false,
    // True once a run has processed every day and is fetching the class's labels and recording its
    // events. There is nothing left to pause then.
    isFinishingRun: false,
    runAbortController: null as AbortController | null,
    chunksProcessed: 0,
    chunksTotal: 0,
    runError: null as string | null,
    isLoadingData: false,
    loadDaysDone: 0,
    loadDaysTotal: 0,
    loadDataError: null as string | null,
    detectedEvents: [] as SeismicEvent[],
    selectedModelMetadata: null as ModelMetadata | null,
    modelLoadError: null as string | null,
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
    /** The model's events only: the class's label rows sit beside them in the dataset. */
    get eventsFound() {
      if (self.isRunning || self.isPaused) return self.detectedEvents.length;
      const dataSet = self.eventsDataSet?.dataSet;
      return dataSet && modelEventCaseIds(dataSet).length;
    },
    get eventTypesFound() {
      if (self.isRunning || self.isPaused) {
        return new Set(self.detectedEvents.map(event => event.eventType).filter(type => !!type));
      } else {
        const typesFound = new Set<string>();

        const dataSet = self.eventsDataSet?.dataSet;
        const attrId = dataSet?.attrFromName(kEventTypeAttrName)?.id;
        if (dataSet && attrId) {
          modelEventCaseIds(dataSet).forEach(caseId => {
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
    addDetectedEvents(events: SeismicEvent[]) {
      const seen = new Set(self.detectedEvents.map(eventDocId));
      const fresh = events.filter(evt => {
        const key = eventDocId(evt);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      self.detectedEvents = [...self.detectedEvents, ...fresh];
    },
    getOrCreateEventsDataSet(): SharedDataSetType | undefined {
      if (self.eventsDataSet) return self.eventsDataSet;

      const smm = getSharedModelManager(self);
      if (!smm?.isReady) return undefined;

      const sharedDataSet = SharedDataSet.create({ dataSet: createClassEventsDataSet() });
      smm.addTileSharedModel(self, sharedDataSet);
      return sharedDataSet;
    },
    ensureModelMetadata: flow(function* (metadataUrl: string) {
      // Already loaded for this URL
      if (self.selectedModelUrl === metadataUrl && self.selectedModelMetadata) return;

      self.selectedModelUrl = metadataUrl;
      self.selectedModelMetadata = null;
      self.modelLoadError = null;
      self.clearEventsDataSet();
      self.clearPausedRun();

      try {
        const metadata: ModelMetadata = yield fetchModelMetadata(metadataUrl);
        if (isAlive(self)) self.selectedModelMetadata = metadata;
      } catch (err: unknown) {
        console.error("Failed to load model metadata:", err);
        if (!isAlive(self)) return;
        const message = err instanceof Error ? err.message : String(err);
        self.modelLoadError = message;
      }
    }),
  }))
  .actions(self => ({
    /** The one place the Wave Runner writes the shared dataset: a run's detections, then the
     *  class's live labels for the run's station and range. */
    recordDetectedEvents(labels: ClassLabel[] = []) {
      const dataSet = self.getOrCreateEventsDataSet()?.dataSet;
      if (dataSet) {
        const models = getAppConfig(self)?.getSetting("models", "wave-runner") as ModelListEntry[] | undefined;
        const modelLabel = models?.find(m => m.metadataUrl === self.selectedModelUrl)?.label ?? "";
        const modelId = self.selectedModelMetadata?.id ?? "";
        addModelEventRows(dataSet, self.detectedEvents.map(evt => ({
          eventId: eventDocId(evt),
          modelId,
          modelLabel,
          windowStart: evt.windowStart,
          windowEnd: evt.windowEnd,
          eventType: evt.eventType,
          confidence: evt.confidence,
        })));
        applyLabelsToDataSet(dataSet, labels);
      }
      self.detectedEvents = [];
    },
  }))
  .actions(self => ({
    runModel: flow(function* (options: IRunModelOptions = {}) {
      if (self.isRunning || self.isLoadingData) return;

      // loadEnvelopeData and run are independent operations with independent errors, but the tile
      // shows only one status line (see status-and-output.tsx) with errors first in priority.
      // This must run before the guards below, not after them: a bail-out on "no model", "no
      // station", etc. is still a completed run attempt, and leaving a stale loadDataError in
      // place would let a failed load keep masking that attempt's own (possibly nonexistent)
      // result indefinitely.
      self.loadDataError = null;

      if (!self.selectedModelUrl) {
        self.runError = "No model selected";
        return;
      }

      // Fetch metadata if not already loaded (e.g., after page reload)
      yield self.ensureModelMetadata(self.selectedModelUrl);
      // The tile may have been deleted, or a second click may have started a run, while the
      // metadata was loading.
      if (!isAlive(self) || self.isRunning) return;
      if (!self.selectedModelMetadata) {
        self.runError = self.modelLoadError || "Failed to load model metadata";
        return;
      }

      if (!self.station) {
        self.runError = "No station selected";
        return;
      }
      const station = self.station;

      self.clearEventsDataSet();
      self.runError = null;
      self.isRunning = true;
      // Every run starts from empty progress. A resumed run gets the paused run's events back
      // from the database when it can reach it.
      self.isPaused = false;
      self.isDayInProgress = false;
      self.detectedEvents = [];
      self.chunksProcessed = 0;
      self.chunksTotal = 0;
      const abortController = new AbortController();
      self.runAbortController = abortController;

      const metadata = self.selectedModelMetadata;
      const modelId = metadata.id;

      try {
        const startDate = new Date(`${self.startDate}T00:00:00Z`);
        const endDate = new Date(`${self.endDate}T00:00:00Z`);
        const startMs = startDate.getTime();
        const endMs = endDate.getTime();

        // endDate is inclusive, so start == end is a valid single-day range, matching loadEnvelopeData.
        if (isNaN(startMs) || isNaN(endMs) || endMs < startMs) {
          self.runError = "Invalid date range. End date must not be before start date.";
          self.isRunning = false;
          return;
        }

        // endDate is inclusive: the range extends through the end of that UTC day.
        const rangeSec: TimeRange = { start: startMs / 1000, end: endMs / 1000 + SECONDS_PER_DAY };

        // Load previously stored events and coverage; fall back to a full local run if unavailable.
        let uncovered: TimeRange[] = [rangeSec];
        try {
          const prior: SeismicEvent[] = yield loadEvents(station, modelId, rangeSec);
          if (!isAlive(self)) return;
          self.addDetectedEvents(prior);
          uncovered = yield getUncoveredRanges(station, modelId, rangeSec);
        } catch (err) {
          console.warn("Seismic event database unavailable; processing the full range:", err);
        }
        if (!isAlive(self)) return;

        // Count days already covered by earlier (e.g. paused) runs as done, so progress is
        // reported against the whole range.
        const rangeDays = (rangeSec.end - rangeSec.start) / SECONDS_PER_DAY;
        const days: Awaited<ReturnType<typeof processUncoveredRanges>> = yield processUncoveredRanges({
          stationData: station, metadata, range: rangeSec, uncovered,
          onEvents: events => isAlive(self) && self.addDetectedEvents(events),
          onProgress: (progress, total) =>
            isAlive(self) && self.updateChunkProgress(rangeDays - total + progress, rangeDays),
          onDayDownloaded: () => isAlive(self) && self.startDay(),
          signal: abortController.signal,
        });
        if (!isAlive(self)) return;
        // Keep the events found so far for display. An abort that left no day unprocessed (a
        // pause during the last day, or any pause on a fully covered range) falls through and
        // completes the run.
        if (abortController.signal.aborted) {
          if (days.processed + days.skipped < days.total) return;
          self.isPaused = false;
        }
        self.isFinishingRun = true;

        // The labels are extra: a failure to reach them leaves the run with the model's events. A tile
        // with no shared model manager can't record anything, so it doesn't ask.
        let labels: ClassLabel[] = [];
        if (options.classLabels && getSharedModelManager(self)?.isReady) {
          try {
            const datasetId: string = yield ensureClassDataset(options.classLabels);
            labels = yield fetchLabels(options.classLabels, datasetId, stationKeyFor(station),
              { windowStart: rangeSec.start * 1000, windowEnd: rangeSec.end * 1000 });
          } catch (err) {
            console.warn("Class labels unavailable; recording the model's events only:", err);
          }
          if (!isAlive(self)) return;
        }

        self.recordDetectedEvents(labels);
      } catch (err: unknown) {
        console.error("Wave Runner runModel error:", err);
        if (!isAlive(self)) return;
        const message = err instanceof Error ? err.message : String(err);
        self.runError = `Error running model: ${message}`;
        self.isPaused = false;
      } finally {
        if (isAlive(self)) {
          self.isRunning = false;
          self.isDayInProgress = false;
          self.isFinishingRun = false;
          self.runAbortController = null;
        }
      }
    }),
    /** Stops the run after the day in progress, if any, so Run can resume it. */
    pauseModel() {
      if (!self.isRunning || self.isPaused || self.isFinishingRun) return;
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
