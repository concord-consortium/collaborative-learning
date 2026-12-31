# CLUE-850: Wave Runner Multiple Models — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A student can select any number of models in the Wave Runner tile's Model dropdown and run them in sequence, with each model's label in front of the run status and every model's events in the one events table.

**Architecture:** The saved `selectedModelUrl` string becomes `selectedModelUrls`, an MST map used as a set, converted through the tile schema-version framework so history playback crosses the change. `runModel` loops over the selected models in unit-config order with one `AbortController`, tagging each detected event with its model's URL. `CustomSelect` gains an opt-in `multiSelect` mode that keeps its list open and shows every selected item in the header.

**Tech Stack:** TypeScript, React 18, MobX State Tree (Concord fork), Jest + @testing-library/react.

**Spec:** `docs/superpowers/specs/2026-12-30-clue-850-wave-runner-multiple-models-design.md`

**Status of the code below:** written from a read of the current source, not run. Treat each test's
first run as the check on the plan as well as on the code; where a step's expected result does not
happen, stop and find out why before going on.

---

## Before you start

- **Run Jest with `--no-watchman`** on this machine: `npm test -- --no-watchman <path>`.
- **Do not change any `.scss` file.** The dropdown header already truncates on one line
  (`src/plugins/wave-runner/components/_dropdown-appearance.scss`). If a style change seems
  needed, stop and ask.
- **`className` rule (CLAUDE.md):** any conditional class goes through `classNames(...)`.
- **Read first:** `docs/tile-schema-changes.md`. Tasks 1-3 follow its checklist.
- Commit after every task. Commit messages start with `CLUE-850`.

## File Structure

| File | Responsibility |
|---|---|
| `src/plugins/wave-runner/models/wave-runner-conversion.ts` *(create)* | Version constant; `getWaveRunnerTileVersion`; `convertWaveRunnerTileSnapshot` (plain JSON, no MST imports) |
| `src/plugins/wave-runner/models/wave-runner-conversion.test.ts` *(create)* | Converter unit tests; history crossing test |
| `src/plugins/wave-runner/models/fixtures/wave-runner-v1-history.json` *(create)* | A version 1 tile and version 1 history entries |
| `src/plugins/wave-runner/wave-runner-registration.ts` *(modify)* | Register `schemaVersion` and `tileSnapshotPreProcessor` |
| `src/plugins/wave-runner/models/wave-runner-content.ts` *(modify)* | `version`, `selectedModelUrls`, `selectedModels`, `toggleModel`, metadata cache, per-model events, sequential `runModel`, `runStatusPrefix` |
| `src/plugins/wave-runner/models/wave-runner-content.test.ts` *(modify)* | Updated for the new API; new multi-model tests |
| `src/clue/components/custom-select.tsx` *(modify)* | `multiSelect` mode |
| `src/clue/components/custom-select.test.tsx` *(modify)* | `multiSelect` tests |
| `src/plugins/wave-runner/components/data-setup.tsx` *(modify)* | Multi-select Model dropdown |
| `src/plugins/wave-runner/components/data-setup.test.tsx` *(modify)* | Toggle and header tests |
| `src/plugins/wave-runner/components/status-and-output.tsx` *(modify)* | Prefix on run messages; `isConfigured` |
| `src/plugins/wave-runner/components/status-and-output.test.tsx` *(modify)* | Prefix tests; snapshot updates |
| `src/plugins/wave-runner/wave-runner-toolbar.tsx` *(modify)* | Run disabled with no model |
| `docs/unit-configuration.md` *(modify)* | Document `models` and `defaultModel` |

---

### Task 1: The snapshot converter

**Files:**
- Create: `src/plugins/wave-runner/models/wave-runner-conversion.ts`
- Create: `src/plugins/wave-runner/models/wave-runner-conversion.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `src/plugins/wave-runner/models/wave-runner-conversion.test.ts`:

```ts
import {
  convertWaveRunnerTileSnapshot, getWaveRunnerTileVersion, kWaveRunnerStateVersion
} from "./wave-runner-conversion";

const kUrl = "https://models.example.com/v1/compact-v2/metadata.json";

const v1Tile = (content: Record<string, unknown> = {}) => ({
  id: "t1",
  content: { type: "WaveRunner", startDate: "2026-09-01", endDate: "2026-10-01", ...content }
});

describe("Wave Runner tile version", () => {
  it("reads content saved before the tile had a version as version 1", () => {
    expect(getWaveRunnerTileVersion(v1Tile())).toBe("1");
  });

  it("reads the saved version", () => {
    expect(getWaveRunnerTileVersion(v1Tile({ version: "2" }))).toBe("2");
  });
});

describe("convertWaveRunnerTileSnapshot", () => {
  it("turns a version 1 tile's selected model into a one-key map", () => {
    const tile = v1Tile({ selectedModelUrl: kUrl });
    const converted = convertWaveRunnerTileSnapshot(tile);

    expect(converted.content.version).toBe(kWaveRunnerStateVersion);
    expect(converted.content.selectedModelUrls).toEqual({ [kUrl]: true });
    expect("selectedModelUrl" in converted.content).toBe(false);
    // Everything else is carried over.
    expect(converted.id).toBe("t1");
    expect(converted.content.startDate).toBe("2026-09-01");
  });

  it("gives a version 1 tile with no model an empty map", () => {
    const converted = convertWaveRunnerTileSnapshot(v1Tile());
    expect(converted.content.version).toBe(kWaveRunnerStateVersion);
    expect(converted.content.selectedModelUrls).toEqual({});
  });

  it("does not modify the tile it is given", () => {
    const tile = v1Tile({ selectedModelUrl: kUrl });
    const before = JSON.stringify(tile);
    convertWaveRunnerTileSnapshot(tile);
    expect(JSON.stringify(tile)).toBe(before);
  });

  it("returns a current tile unchanged", () => {
    const tile = v1Tile({ version: "2", selectedModelUrls: { [kUrl]: true } });
    expect(convertWaveRunnerTileSnapshot(tile)).toBe(tile);
  });

  it("declines a version it does not know", () => {
    expect(convertWaveRunnerTileSnapshot(v1Tile({ version: "99" }))).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test -- --no-watchman src/plugins/wave-runner/models/wave-runner-conversion.test.ts`
Expected: FAIL — `Cannot find module './wave-runner-conversion'`.

- [ ] **Step 3: Write the converter**

Create `src/plugins/wave-runner/models/wave-runner-conversion.ts`:

```ts
// Plain functions on JSON, with no MST or store imports: document load and history playback call
// them outside MST. See docs/tile-schema-changes.md.

/**
 * Version 1 (no `version` property) held one model in `selectedModelUrl`.
 * Version 2 holds any number in `selectedModelUrls`, a map from metadata URL to `true`.
 */
export const kWaveRunnerStateVersion = "2";

export function getWaveRunnerTileVersion(tile: any): string {
  return tile?.content?.version ?? "1";
}

export function convertWaveRunnerTileSnapshot(tile: any) {
  if (!tile?.content) return tile;

  const version = getWaveRunnerTileVersion(tile);
  if (version === kWaveRunnerStateVersion) return tile;

  if (version !== "1") return undefined;

  const { selectedModelUrl, ...others } = tile.content;
  return {
    ...tile,
    content: {
      ...others,
      version: kWaveRunnerStateVersion,
      selectedModelUrls: selectedModelUrl ? { [selectedModelUrl]: true } : {}
    }
  };
}
```

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test -- --no-watchman src/plugins/wave-runner/models/wave-runner-conversion.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add src/plugins/wave-runner/models/wave-runner-conversion.ts src/plugins/wave-runner/models/wave-runner-conversion.test.ts
git commit -m "CLUE-850 Add the Wave Runner tile's version 1 to 2 snapshot converter"
```

---

### Task 2: A set of selected models in the content model

This task changes the saved property and everything that reads it, so that the code compiles and
every existing test passes again at the end. The run still processes one model at a time through
the new API; the loop comes in Task 5.

**Files:**
- Modify: `src/plugins/wave-runner/models/wave-runner-content.ts`
- Modify: `src/plugins/wave-runner/wave-runner-registration.ts`
- Modify: `src/plugins/wave-runner/wave-runner-toolbar.tsx:60`
- Modify: `src/plugins/wave-runner/components/status-and-output.tsx:30`
- Modify: `src/plugins/wave-runner/components/data-setup.tsx`
- Modify: `src/plugins/wave-runner/models/wave-runner-content.test.ts`
- Modify: `src/plugins/wave-runner/components/status-and-output.test.tsx`
- Modify: `src/plugins/wave-runner/components/data-setup.test.tsx`

- [ ] **Step 1: Write the failing tests**

In `wave-runner-content.test.ts`, add these imports:

```ts
import { createDocumentModelWithEnv } from "../../../models/document/document";
import { specAppConfig } from "../../../models/stores/spec-app-config";
```

(`createDocumentModel` is already imported from the same module; merge the import.)

Below `setupTileInDocument`, add a variant whose tile can see a unit's model list. The labels in
the run tests come from here:

```ts
const kModelA = { label: "Earthquake Model", metadataUrl: "https://models.example.com/v1/quake-v1/metadata.json" };
const kModelB = { label: "Traffic Model", metadataUrl: "https://models.example.com/v1/traffic-v1/metadata.json" };

// As setupTileInDocument, with a tile environment that carries the unit's model list - the tile
// reads it through getAppConfig(self).
function setupTileWithModels(models: ModelListEntry[] = [kModelA, kModelB]) {
  const appConfig = specAppConfig({ config: { settings: { "wave-runner": { models } } } as any });
  const docContent = DocumentContentModel.create({
    tileMap: { tile1: { id: "tile1", content: { type: kWaveRunnerTileType } } }
  });
  const docModel = createDocumentModelWithEnv(appConfig, {
    uid: "1", type: ProblemDocument, key: "test", content: docContent as any
  });
  docModel.treeMonitor!.enableMonitoring();
  return docContent.tileMap.get("tile1")!.content as WaveRunnerContentModelType;
}
```

Replace the test `"has no model selected initially"` with:

```ts
  it("has no model selected initially", () => {
    const content = WaveRunnerContentModel.create();
    expect(content.hasSelectedModels).toBe(false);
    expect(content.selectedModels).toEqual([]);
  });
```

Add a new `describe` inside `describe("WaveRunnerContent", ...)`:

```ts
  describe("model selection", () => {
    beforeEach(() => {
      // toggleModel starts a metadata fetch for a model it adds.
      jest.spyOn(global, "fetch").mockResolvedValue({
        ok: true, json: () => Promise.resolve({ ...mockCompactMetadata }),
      } as Response);
    });

    it("adds a model, then removes it", () => {
      const content = setupTileWithModels();
      content.toggleModel(kModelA.metadataUrl);
      expect(content.selectedModelUrls.has(kModelA.metadataUrl)).toBe(true);
      expect(content.hasSelectedModels).toBe(true);

      content.toggleModel(kModelA.metadataUrl);
      expect(content.selectedModelUrls.has(kModelA.metadataUrl)).toBe(false);
      expect(content.hasSelectedModels).toBe(false);
    });

    it("lists the selected models in the unit's order, not the order chosen", () => {
      const content = setupTileWithModels();
      content.toggleModel(kModelB.metadataUrl);
      content.toggleModel(kModelA.metadataUrl);
      expect(content.selectedModels).toEqual([kModelA, kModelB]);
    });

    it("puts a selected model the unit no longer lists last, named from its URL", () => {
      const content = setupTileWithModels([kModelA]);
      content.toggleModel(kModelB.metadataUrl);
      content.toggleModel(kModelA.metadataUrl);
      expect(content.selectedModels).toEqual([
        kModelA,
        { label: "traffic-v1", metadataUrl: kModelB.metadataUrl }
      ]);
    });

    it("clears the events table when the selection changes", () => {
      const content = setupTileWithModels();
      content.getOrCreateEventsDataSet();
      expect(content.eventsDataSet).toBeDefined();

      content.toggleModel(kModelA.metadataUrl);
      expect(content.eventsDataSet).toBeUndefined();
    });

    it("saves the selection as a map from URL to true, with the version", () => {
      const content = setupTileWithModels();
      content.toggleModel(kModelA.metadataUrl);
      const snapshot = getSnapshot(content) as any;
      expect(snapshot.version).toBe("2");
      expect(snapshot.selectedModelUrls).toEqual({ [kModelA.metadataUrl]: true });
    });

    it("only logs a metadata fetch that fails when a model is chosen", async () => {
      const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
      (global.fetch as jest.Mock).mockRejectedValue(new Error("offline"));
      const content = setupTileWithModels();

      content.toggleModel(kModelA.metadataUrl);
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(content.selectedModelUrls.has(kModelA.metadataUrl)).toBe(true);
      expect(content.runError).toBeNull();
      expect(consoleError).toHaveBeenCalled();
    });
  });
```

Replace the whole `describe("ensureModelMetadata", ...)` block with:

```ts
  describe("ensureModelMetadata", () => {
    const url = "https://models.example.com/v1/compact-v1/metadata.json";

    it("fetches metadata and resolves the relative weightsUrl, without selecting the model", async () => {
      const content = WaveRunnerContentModel.create();
      jest.spyOn(global, "fetch").mockResolvedValue({
        ok: true, json: () => Promise.resolve({ ...mockCompactMetadata }),
      } as Response);

      const metadata = await content.ensureModelMetadata(url);

      expect(metadata.id).toBe("compact-v1");
      expect(metadata.weightsUrl).toBe("https://models.example.com/v1/compact-v1/weights.json");
      expect(content.hasSelectedModels).toBe(false);
    });

    it("rejects when the fetch fails", async () => {
      const content = WaveRunnerContentModel.create();
      jest.spyOn(global, "fetch").mockResolvedValue({ ok: false, status: 404 } as Response);
      await expect(content.ensureModelMetadata(url)).rejects.toThrow("404");
    });

    it("rejects an unsupported schema version", async () => {
      const content = WaveRunnerContentModel.create();
      const badMetadata = { ...mockCompactMetadata, $schema: "https://example.com/schemas/seismic-model/v99.json" };
      jest.spyOn(global, "fetch").mockResolvedValue({
        ok: true, json: () => Promise.resolve(badMetadata),
      } as Response);
      await expect(content.ensureModelMetadata(url)).rejects.toThrow("Unsupported model schema");
    });

    it("fetches a model's metadata once", async () => {
      const content = WaveRunnerContentModel.create();
      const fetchSpy = jest.spyOn(global, "fetch").mockImplementation(() => Promise.resolve({
        ok: true, json: () => Promise.resolve({ ...mockCompactMetadata }),
      } as Response));

      await content.ensureModelMetadata(url);
      await content.ensureModelMetadata(url);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("fetches again after a failure", async () => {
      const content = WaveRunnerContentModel.create();
      const fetchSpy = jest.spyOn(global, "fetch")
        .mockResolvedValueOnce({ ok: false, status: 500 } as Response)
        .mockResolvedValueOnce({
          ok: true, json: () => Promise.resolve({ ...mockCompactMetadata }),
        } as Response);

      await expect(content.ensureModelMetadata(url)).rejects.toThrow("500");
      await expect(content.ensureModelMetadata(url)).resolves.toMatchObject({ id: "compact-v1" });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  });
```

- [ ] **Step 2: Update the existing tests to the new API**

These are mechanical. In `wave-runner-content.test.ts`:

1. Every `await content.ensureModelMetadata(PLACEHOLDER_MODEL_URL);` that *selects* the model for
   a run becomes `content.toggleModel(PLACEHOLDER_MODEL_URL);` (no `await`; the placeholder URL
   never fetches). Search for `ensureModelMetadata(` — every remaining use outside the
   `describe("ensureModelMetadata")` block above is one of these.
2. In `"exports a JSON string including persisted fields"`, create the content with
   `selectedModelUrls: { "https://example.com/model/metadata.json": true }` and assert
   `expect(parsed.selectedModelUrls).toEqual({ "https://example.com/model/metadata.json": true });`.
3. In `"fetches metadata automatically if URL is set but metadata is missing"`, the run now checks
   the station before it fetches. Give the content a station, and expect the model's name in the
   error:

   ```ts
    it("fetches a selected model's metadata when it runs", async () => {
      jest.spyOn(console, "error").mockImplementation(() => undefined);
      const content = WaveRunnerContentModel.create({
        station: { network: "AK", station: "K204", location: "", channel: "HNZ", label: "x" },
        selectedModelUrls: { "https://example.com/quake-v1/metadata.json": true }
      });
      jest.spyOn(global, "fetch").mockResolvedValue({ ok: false, status: 500 } as Response);

      await content.runModel();

      expect(content.runError).toContain("Failed to fetch model metadata");
      expect(content.isRunning).toBe(false);
    });
   ```
4. In the `it.each` under `"forgets the paused run when the %s changes"`, the `"model"` row becomes
   `["model", (content: any) => content.toggleModel("https://models.example.com/other/metadata.json")]`.
5. `"clears the pause when the run then fails"` expects `"Error running model: bad chunk"`. A
   failure now names the model, and the placeholder URL has no folder segment, so its name is the
   URL itself. Change the expectation to
   `expect(content.runError).toBe("Error running placeholder:random-weights: bad chunk");`.
   Search the file for any other `"Error running model:` and change it the same way.

In `status-and-output.test.tsx`, replace both
`selectedModelUrl: "https://models.example.com/v1/compact/metadata.json"` and
`selectedModelUrl: modelUrl` with the map form: `selectedModelUrls: { [url]: true }`. Update the
comment above `"turns black once both are chosen"`, which says `selectedModelUrl` has no setter.

In `data-setup.test.tsx`, `"keeps both the purpose and the chosen value in the model dropdown's
accessible name"` clicks the first model. With `defaultModel: 0` that model is already selected,
so the click would now deselect it. Remove the two lines that find and click `option`.

- [ ] **Step 3: Run the tests and see them fail**

Run: `npm test -- --no-watchman src/plugins/wave-runner`
Expected: FAIL — TypeScript errors such as `Property 'toggleModel' does not exist` and
`Property 'selectedModelUrls' does not exist`.

- [ ] **Step 4: Change the content model**

In `src/plugins/wave-runner/models/wave-runner-content.ts`:

Add the import:

```ts
import { kWaveRunnerStateVersion } from "./wave-runner-conversion";
```

Add, above `defaultWaveRunnerContent`:

```ts
/** A name for a model the unit's `models` list does not have: the model's folder in its URL. */
export function modelLabelFromUrl(metadataUrl: string) {
  const parts = metadataUrl.split("/");
  return parts.length > 1 ? parts[parts.length - 2] : metadataUrl;
}
```

Replace the `selectedModelUrl` prop:

```ts
    version: types.optional(types.literal(kWaveRunnerStateVersion), kWaveRunnerStateVersion),
    // A set: a model is selected when its metadata URL is a key. See wave-runner-conversion.ts.
    selectedModelUrls: types.map(types.literal(true)),
```

In `.volatile`, remove `selectedModelMetadata` and `modelLoadError` and add:

```ts
    // Fetched metadata by URL. Nothing renders from it, so it need not be observable.
    modelMetadata: new Map<string, ModelMetadata>(),
    // The model a run is on, or was on when it paused.
    currentModelUrl: undefined as string | undefined,
```

In the second `.views` block (the one with `hasStationData`), add:

```ts
    /** Whether any model is selected. */
    get hasSelectedModels() {
      return self.selectedModelUrls.size > 0;
    },
    /**
     * The selected models, in the order they run and are listed: the unit's `models` order, then
     * any selected model the unit no longer lists.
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
```

In `clearPausedRun`, add `self.currentModelUrl = undefined;` after `self.chunksTotal = 0;`.

Replace `ensureModelMetadata` with:

```ts
    /** The model's metadata, fetched once. Rejects if it cannot be loaded. */
    ensureModelMetadata: flow(function* (metadataUrl: string) {
      const cached = self.modelMetadata.get(metadataUrl);
      if (cached) return cached;

      const metadata: ModelMetadata = yield fetchModelMetadata(metadataUrl);
      if (isAlive(self)) self.modelMetadata.set(metadataUrl, metadata);
      return metadata;
    }),
```

In the next `.actions` block (the one with `recordDetectedEvents`), add `toggleModel`, and change
`recordDetectedEvents` to take its label from `selectedModels`:

```ts
    /** Selects the model, or deselects it if it is selected. */
    toggleModel(metadataUrl: string) {
      if (self.selectedModelUrls.has(metadataUrl)) {
        self.selectedModelUrls.delete(metadataUrl);
      } else {
        self.selectedModelUrls.set(metadataUrl, true);
        // Fetched now so a run need not wait for it. A failure here is only logged: the run
        // fetches again and reports it.
        self.ensureModelMetadata(metadataUrl)
          .catch((err: unknown) => console.error("Failed to load model metadata:", err));
      }
      self.clearEventsDataSet();
      self.clearPausedRun();
    },
```

In `recordDetectedEvents`, replace the two lines that compute `models` and `modelLabel` with:

```ts
        const modelLabel = self.selectedModels[0]?.label ?? "";
```

(Task 4 replaces this with a label per event.)

In `runModel`, replace everything from `if (!self.selectedModelUrl) {` down to and including
`const station = self.station;` with:

```ts
      const model = self.selectedModels[0];
      if (!model) {
        self.runError = "No model selected";
        return;
      }

      if (!self.station) {
        self.runError = "No station selected";
        return;
      }
      const station = self.station;
```

Then replace

```ts
      const metadata = self.selectedModelMetadata;
      const modelId = metadata.id;

      try {
```

with

```ts
      try {
        // Also covers the tile being deleted while the metadata loads.
        const metadata: ModelMetadata = yield self.ensureModelMetadata(model.metadataUrl);
        if (!isAlive(self)) return;
        const modelId = metadata.id;
```

and, in the `catch`, replace the `runError` line with:

```ts
        self.runError = `Error running ${model.label}: ${message}`;
```

`getAppConfig` and `ModelListEntry` are already imported.

- [ ] **Step 5: Register the schema version**

In `src/plugins/wave-runner/wave-runner-registration.ts`, add the import and the two properties:

```ts
import {
  convertWaveRunnerTileSnapshot, getWaveRunnerTileVersion, kWaveRunnerStateVersion
} from "./models/wave-runner-conversion";
```

```ts
registerTileContentInfo({
  type: kWaveRunnerTileType,
  displayName: "Wave Runner",
  modelClass: WaveRunnerContentModel,
  defaultContent: defaultWaveRunnerContent,
  defaultHeight: kWaveRunnerDefaultHeight,
  // Old content that enters through an action, such as a pasted tile, converts the same way a
  // loaded document does. A tile the converter declines goes to MST unchanged.
  tileSnapshotPreProcessor: tile => convertWaveRunnerTileSnapshot(tile) ?? tile,
  schemaVersion: {
    currentVersion: kWaveRunnerStateVersion,
    getVersion: getWaveRunnerTileVersion,
    convertSnapshot: convertWaveRunnerTileSnapshot
  }
});
```

- [ ] **Step 6: Update the three readers**

`src/plugins/wave-runner/wave-runner-toolbar.tsx`, in `RunButton`:

```ts
  const disabled = content.isLoadingData || !content.hasSelectedModels || !!content.eventsDataSet;
```

`src/plugins/wave-runner/components/status-and-output.tsx`:

```ts
  const isConfigured = !!model.station && model.hasSelectedModels;
```

`src/plugins/wave-runner/components/data-setup.tsx` — the minimum to compile; Task 7 finishes it:

```ts
  // Auto-set default model on mount
  useEffect(() => {
    if (!content.hasSelectedModels && modelConfigs?.length && defaultModelIndex != null) {
      const defaultModel = modelConfigs[defaultModelIndex];
      if (defaultModel) {
        content.toggleModel(defaultModel.metadataUrl);
      }
    }
  }, [content, modelConfigs, defaultModelIndex]);
```

```ts
  const modelPlaceholder = (modelConfigs ?? []).length === 0
    ? "No models configured"
    : (content.hasSelectedModels ? undefined : "Choose a model");
```

```ts
  const modelItems: ICustomDropdownItem[] = (modelConfigs ?? []).map(model => ({
    id: model.metadataUrl,
    text: model.label,
    selected: content.selectedModelUrls.has(model.metadataUrl),
    onClick: () => content.toggleModel(model.metadataUrl)
  }));
```

and in the Model `CustomSelect`, `"is-placeholder": !content.hasSelectedModels`.

- [ ] **Step 7: Run the tests and see them pass**

Run: `npm test -- --no-watchman src/plugins/wave-runner src/plugins/shared-seismogram src/plugins/timeline`
Expected: PASS.

Run: `npm run check:types`
Expected: no errors.

- [ ] **Step 8: Commit**

```bash
git add src/plugins/wave-runner
git commit -m "CLUE-850 Hold the Wave Runner's selected models as a set"
```

---

### Task 3: History playback across the conversion

Checklist items 4 and 5 of `docs/tile-schema-changes.md`: a fixture of old content with old
history, and a test that plays back across the conversion. Model it on
`src/models/history/tree-manager-conversion.test.ts`; `setupConvertedDocument` there is the
pattern for the setup below.

**Files:**
- Create: `src/plugins/wave-runner/models/fixtures/wave-runner-v1-history.json`
- Modify: `src/plugins/wave-runner/models/wave-runner-conversion.test.ts`

- [ ] **Step 1: Add the fixture**

Create `src/plugins/wave-runner/models/fixtures/wave-runner-v1-history.json`. The content is the
document as it was last saved at version 1; the two entries are the history that led to it.

```json
{
  "content": {
    "tileMap": {
      "t1": {
        "id": "t1",
        "content": {
          "type": "WaveRunner",
          "startDate": "2026-09-01",
          "endDate": "2026-10-01",
          "selectedModelUrl": "https://models.example.com/v1/model-b/metadata.json"
        }
      }
    }
  },
  "entries": [
    {
      "id": "old-1", "created": 1790000000000, "tree": "doc1", "model": "WaveRunnerTool",
      "action": "/content/tileMap/t1/content/setStartDate",
      "undoable": true, "state": "complete", "triggeringBatchIds": [],
      "records": [{
        "tree": "doc1", "action": "/content/tileMap/t1/content/setStartDate",
        "patches": [{ "op": "replace", "path": "/content/tileMap/t1/content/startDate", "value": "2026-09-01" }],
        "inversePatches": [{ "op": "replace", "path": "/content/tileMap/t1/content/startDate", "value": "2026-08-01" }]
      }]
    },
    {
      "id": "old-2", "created": 1790000001000, "tree": "doc1", "model": "WaveRunnerTool",
      "action": "/content/tileMap/t1/content/ensureModelMetadata",
      "undoable": true, "state": "complete", "triggeringBatchIds": [],
      "records": [{
        "tree": "doc1", "action": "/content/tileMap/t1/content/ensureModelMetadata",
        "patches": [{ "op": "replace", "path": "/content/tileMap/t1/content/selectedModelUrl", "value": "https://models.example.com/v1/model-b/metadata.json" }],
        "inversePatches": [{ "op": "replace", "path": "/content/tileMap/t1/content/selectedModelUrl", "value": "https://models.example.com/v1/model-a/metadata.json" }]
      }]
    }
  ]
}
```

- [ ] **Step 2: Write the crossing test**

Append to `wave-runner-conversion.test.ts`. Move the new imports to the top of the file.

```ts
import { cloneDeep } from "lodash";
import { Instance } from "mobx-state-tree";
import { createDocumentModel } from "../../../models/document/document";
import { ProblemDocument } from "../../../models/document/document-types";
import { CDocument, TreeManager } from "../../../models/history/tree-manager";
import { expectEntryToBeComplete } from "../../../models/history/undo-store-test-utils";
import { PLACEHOLDER_MODEL_URL } from "../../../../shared/seismic/models/model-metadata";
import { WaveRunnerContentModelType } from "./wave-runner-content";
import fixture from "./fixtures/wave-runner-v1-history.json";
import "../../../models/shared/shared-data-set-registration";
import "../../shared-seismogram/shared-seismogram-registration";
import "../wave-runner-registration";

const kModelAUrl = "https://models.example.com/v1/model-a/metadata.json";
const kModelBUrl = "https://models.example.com/v1/model-b/metadata.json";
const kTilePath = "/content/tileMap/t1";

describe("history playback across the version 1 to 2 conversion", () => {
  // A version 1 document with version 1 history, loaded and then edited. The edit records the
  // conversion entry and its own entry, so the history is: 2 old entries, conversion, edit.
  async function setupConvertedDocument() {
    const { content, entries } = cloneDeep(fixture);
    const document = createDocumentModel({ uid: "1", type: ProblemDocument, key: "doc1", content: content as any });
    const manager = document.treeManagerAPI as Instance<typeof TreeManager>;
    manager.setChangeDocument(CDocument.create({ history: entries as any }));
    manager.setNumHistoryEntriesApplied(entries.length);
    document.treeMonitor!.enableMonitoring();

    const tile = () => document.content!.tileMap.get("t1")!.content as WaveRunnerContentModelType;
    // The placeholder model's metadata is built in, so selecting it fetches nothing.
    tile().toggleModel(PLACEHOLDER_MODEL_URL);
    await expectEntryToBeComplete(manager, entries.length + 2);
    manager.setNumHistoryEntriesApplied(manager.document.history.length);
    return { manager, tile };
  }

  const selected = (tile: WaveRunnerContentModelType) => Array.from(tile.selectedModelUrls.keys()).sort();

  it("loads the version 1 tile with its model selected", async () => {
    const { manager, tile } = await setupConvertedDocument();
    expect(selected(tile())).toEqual([kModelBUrl, PLACEHOLDER_MODEL_URL].sort());
    expect(manager.document.history.some(entry => entry.isConversionEntry)).toBe(true);
  });

  it("plays back to the start and forward to the end", async () => {
    const { manager, tile } = await setupConvertedDocument();

    // [position, start date, selected models]. Position n is the state before entry n.
    const expected: Array<[number, string, string[]]> = [
      [3, "2026-09-01", [kModelBUrl]],                         // after the conversion entry
      [2, "2026-09-01", [kModelBUrl]],                         // before it: still model B
      [1, "2026-09-01", [kModelAUrl]],                         // before model B was chosen
      [0, "2026-08-01", [kModelAUrl]],                         // the start
      [4, "2026-09-01", [kModelBUrl, PLACEHOLDER_MODEL_URL]],  // the end
    ];
    for (const [position, startDate, urls] of expected) {
      await manager.goToHistoryEntryPosition(position);
      expect(manager.numHistoryEventsApplied).toBe(position);
      expect(tile().startDate).toBe(startDate);
      expect(selected(tile())).toEqual([...urls].sort());
    }
    expect(manager.historyPlaybackFailures).toEqual([]);
  });

  it("keeps each position's MST tile equal to its stored JSON converted", async () => {
    const { manager, tile } = await setupConvertedDocument();

    for (const position of [2, 1, 0, 1, 2, 3, 4]) {
      await manager.goToHistoryEntryPosition(position);
      const stored = manager.jsonHistoryCopy!.getJson(kTilePath);
      const converted = convertWaveRunnerTileSnapshot(cloneDeep(stored));
      expect(Object.keys(converted.content.selectedModelUrls).sort()).toEqual(selected(tile()));
      expect(converted.content.startDate).toBe(tile().startDate);
    }
    expect(manager.historyPlaybackFailures).toEqual([]);
  });
});
```

- [ ] **Step 3: Run the tests**

Run: `npm test -- --no-watchman src/plugins/wave-runner/models/wave-runner-conversion.test.ts`
Expected: PASS. Task 2 already registered the schema version, so these should pass as written.

If the `import fixture from "….json"` line fails to type-check, read the file instead, as
`src/models/history/dumb-rebuild.test.ts` does with `fs.readFileSync` and `JSON.parse`.

- [ ] **Step 4: Prove the test can fail**

Temporarily remove the `schemaVersion` property from `wave-runner-registration.ts` and run the
file again.
Expected: FAIL — the playback test reports a playback failure or a wrong selection at a position
before the conversion. Restore `schemaVersion` and confirm PASS.

- [ ] **Step 5: Commit**

```bash
git add src/plugins/wave-runner/models
git commit -m "CLUE-850 Test history playback across the Wave Runner's schema change"
```

---

### Task 4: Keep each detected event with its model

`addDetectedEvents` de-duplicates by window start and event type. Two models that report the same
type for the same window would lose one event.

**Files:**
- Modify: `src/plugins/wave-runner/models/wave-runner-content.ts`
- Modify: `src/plugins/wave-runner/models/wave-runner-content.test.ts`
- Modify: `src/plugins/wave-runner/components/status-and-output.test.tsx`

- [ ] **Step 1: Write the failing tests**

Replace `"addDetectedEvents drops events duplicating an existing windowStart+eventType"` with:

```ts
  describe("addDetectedEvents", () => {
    const evt = { windowStart: 1710720000000, windowEnd: 1710720060000, eventType: "traffic", confidence: 0.9 };

    it("drops a model's repeat of an event it already found", () => {
      const content = WaveRunnerContentModel.create();
      content.addDetectedEvents(kModelA.metadataUrl, [evt]);
      content.addDetectedEvents(kModelA.metadataUrl, [{ ...evt, confidence: 0.8 }, { ...evt, eventType: "train" }]);
      expect(content.detectedEvents.map(e => e.eventType)).toEqual(["traffic", "train"]);
    });

    it("keeps the same event type in the same window from two models", () => {
      const content = WaveRunnerContentModel.create();
      content.addDetectedEvents(kModelA.metadataUrl, [evt]);
      content.addDetectedEvents(kModelB.metadataUrl, [evt]);
      expect(content.detectedEvents.map(e => e.modelUrl)).toEqual([kModelA.metadataUrl, kModelB.metadataUrl]);
    });
  });

  it("labels each recorded event with the model that found it", () => {
    const content = setupTileWithModels();
    const evt = { windowStart: Date.UTC(2026, 1, 1, 1), windowEnd: Date.UTC(2026, 1, 1, 2),
      eventType: "traffic", confidence: 0.8 };
    content.addDetectedEvents(kModelA.metadataUrl, [evt]);
    content.addDetectedEvents(kModelB.metadataUrl, [evt]);

    content.recordDetectedEvents();

    const dataSet = content.eventsDataSet!.dataSet;
    const labelAttr = dataSet.attrFromName("modelLabel")!;
    expect(dataSet.cases.map(c => dataSet.getStrValue(c.__id__, labelAttr.id)))
      .toEqual(["Earthquake Model", "Traffic Model"]);
  });
```

- [ ] **Step 2: Update the existing callers**

`addDetectedEvents` gains a first argument. In `wave-runner-content.test.ts` and
`status-and-output.test.tsx`, change each remaining `content.addDetectedEvents([` to
`content.addDetectedEvents(PLACEHOLDER_MODEL_URL, [` (import `PLACEHOLDER_MODEL_URL` in
`status-and-output.test.tsx` if it calls the action). Where a test assigns `detectedEvents`
directly through `withVolatileState` or after `unprotect`, add `modelUrl: PLACEHOLDER_MODEL_URL`
to each event object.

- [ ] **Step 3: Run the tests and see them fail**

Run: `npm test -- --no-watchman src/plugins/wave-runner`
Expected: FAIL — `Expected 1 arguments, but got 2`.

- [ ] **Step 4: Implement**

In `wave-runner-content.ts`, add below the imports:

```ts
/** An event a run has found, with the model that found it. */
export interface DetectedEvent extends SeismicEvent {
  modelUrl: string;
}
```

Change the volatile declaration to `detectedEvents: [] as DetectedEvent[],`.

Replace `addDetectedEvents`:

```ts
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
```

In `recordDetectedEvents`, replace the `modelLabel` line and the `modelLabel,` property:

```ts
        const labels = new Map(self.selectedModels.map(model => [model.metadataUrl, model.label]));
        addCasesToDataSet(dataSet, self.detectedEvents.map(evt => ({
          windowStart: new Date(evt.windowStart).toISOString(),
          windowEnd: new Date(evt.windowEnd).toISOString(),
          [kEventTypeAttributeName]: evt.eventType,
          confidence: evt.confidence,
          modelLabel: labels.get(evt.modelUrl) ?? modelLabelFromUrl(evt.modelUrl),
        })));
```

In `runModel`, pass the model's URL at both call sites:

```ts
          self.addDetectedEvents(model.metadataUrl, prior);
```

```ts
          onEvents: events => isAlive(self) && self.addDetectedEvents(model.metadataUrl, events),
```

- [ ] **Step 5: Run the tests and see them pass**

Run: `npm test -- --no-watchman src/plugins/wave-runner src/plugins/shared-seismogram src/plugins/timeline`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/plugins/wave-runner
git commit -m "CLUE-850 Keep each event the Wave Runner detects with the model that found it"
```

---

### Task 5: Run the selected models in sequence

**Files:**
- Modify: `src/plugins/wave-runner/models/wave-runner-content.ts`
- Modify: `src/plugins/wave-runner/models/wave-runner-content.test.ts`

- [ ] **Step 1: Write the failing tests**

Add inside `describe("runModel", ...)` in `wave-runner-content.test.ts`:

```ts
    describe("with several models", () => {
      const feb1Sec = Date.UTC(2026, 1, 1) / 1000;
      const feb1Day = feb1Sec / SECONDS_PER_DAY;
      const threeDays = [feb1Day, feb1Day + 1, feb1Day + 2];

      // Each model gets its own metadata, told apart by the URL fetched.
      function mockMetadataFetch() {
        return jest.spyOn(global, "fetch").mockImplementation((input: any) => {
          const id = String(input).includes("quake-v1") ? "quake-v1" : "traffic-v1";
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ ...mockCompactMetadata, id, architecture: "placeholder" }),
          } as Response);
        });
      }

      function setupTwoModelRun() {
        mockMetadataFetch();
        jest.spyOn(SeismicModelRunner.prototype, "loadModel").mockResolvedValue(undefined);
        const fakeService = makeFakeDownloadService(threeDays);
        (SeismicDownloadService as jest.Mock).mockImplementation(() => fakeService);
        const content = setupTileWithModels();
        content.setStation({ network: "AK", station: "K204", location: "", channel: "HNZ", label: "x" });
        content.setStartDate("2026-02-01");
        content.setEndDate("2026-02-03");
        // Chosen out of order on purpose: they run in the unit's order.
        content.toggleModel(kModelB.metadataUrl);
        content.toggleModel(kModelA.metadataUrl);
        return { content, fakeService };
      }

      const makeEvent = (windowStart: number, eventType: string) => ({
        windowStart, windowEnd: windowStart + 60000, eventType, confidence: 0.9
      });

      beforeEach(() => {
        (loadEvents as jest.Mock).mockClear();
        (getUncoveredRanges as jest.Mock).mockClear();
      });

      it("runs each model over the range, in the unit's order", async () => {
        const { content } = setupTwoModelRun();
        const processChunk = jest.spyOn(SeismicModelRunner.prototype, "processChunk").mockResolvedValue([]);

        await content.runModel();

        expect(content.runError).toBeNull();
        expect(processChunk).toHaveBeenCalledTimes(6);
        expect((loadEvents as jest.Mock).mock.calls.map(call => call[1])).toEqual(["quake-v1", "traffic-v1"]);
        expect(content.isRunning).toBe(false);
        expect(content.currentModelUrl).toBeUndefined();
      });

      it("names the model it is on, and restarts the day count for each", async () => {
        const { content } = setupTwoModelRun();
        const seen: Array<[string, number]> = [];
        jest.spyOn(SeismicModelRunner.prototype, "processChunk").mockImplementation(async () => {
          seen.push([content.runStatusPrefix, content.chunksProcessed]);
          return [];
        });

        await content.runModel();

        expect(seen).toEqual([
          ["Earthquake Model: ", 0], ["Earthquake Model: ", 1], ["Earthquake Model: ", 2],
          ["Traffic Model: ", 0], ["Traffic Model: ", 1], ["Traffic Model: ", 2],
        ]);
        expect(content.runStatusPrefix).toBe("");
      });

      it("writes every model's events to the one table when the last model finishes", async () => {
        const { content } = setupTwoModelRun();
        const windowStart = Date.UTC(2026, 1, 1, 1);
        // The first call is the Earthquake Model's first day, the fourth the Traffic Model's.
        jest.spyOn(SeismicModelRunner.prototype, "processChunk")
          .mockResolvedValueOnce([makeEvent(windowStart, "Earthquake")])
          .mockResolvedValueOnce([]).mockResolvedValueOnce([])
          .mockImplementationOnce(async () => {
            // Nothing is in the table while a later model is still running.
            expect(content.eventsDataSet).toBeUndefined();
            return [makeEvent(windowStart, "Traffic")];
          })
          .mockResolvedValue([]);

        await content.runModel();

        const dataSet = content.eventsDataSet!.dataSet;
        const value = (name: string) => {
          const attr = dataSet.attrFromName(name)!;
          return dataSet.cases.map(c => dataSet.getStrValue(c.__id__, attr.id));
        };
        expect(value("eventType")).toEqual(["Earthquake", "Traffic"]);
        expect(value("modelLabel")).toEqual(["Earthquake Model", "Traffic Model"]);
        expect(content.eventsFound).toBe(2);
        expect(content.eventTypesFound.size).toBe(2);
      });

      it("names a single selected model too", async () => {
        const { content } = setupTwoModelRun();
        content.toggleModel(kModelB.metadataUrl);
        const seen: string[] = [];
        jest.spyOn(SeismicModelRunner.prototype, "processChunk").mockImplementation(async () => {
          seen.push(content.runStatusPrefix);
          return [];
        });

        await content.runModel();

        expect(seen).toEqual(["Earthquake Model: ", "Earthquake Model: ", "Earthquake Model: "]);
      });

      it("does not start the next model when paused, and names the paused model", async () => {
        const { content } = setupTwoModelRun();
        const processChunk = jest.spyOn(SeismicModelRunner.prototype, "processChunk")
          .mockImplementationOnce(async () => {
            content.pauseModel();
            return [];
          })
          .mockResolvedValue([]);

        await content.runModel();

        expect(processChunk).toHaveBeenCalledTimes(1);
        expect(content.isPaused).toBe(true);
        expect(content.isRunning).toBe(false);
        expect(content.runStatusPrefix).toBe("Earthquake Model: ");
        expect(content.eventsDataSet).toBeUndefined();
        expect((loadEvents as jest.Mock).mock.calls.map(call => call[1])).toEqual(["quake-v1"]);
      });

      it("stays paused when the pause lands on a model's last day and another model is left", async () => {
        const { content } = setupTwoModelRun();
        const processChunk = jest.spyOn(SeismicModelRunner.prototype, "processChunk")
          .mockResolvedValueOnce([]).mockResolvedValueOnce([])
          .mockImplementationOnce(async () => {
            content.pauseModel();
            return [];
          })
          .mockResolvedValue([]);

        await content.runModel();

        expect(processChunk).toHaveBeenCalledTimes(3);
        expect(content.isPaused).toBe(true);
        expect(content.eventsDataSet).toBeUndefined();
      });

      it("finishes every model when run again after a pause", async () => {
        const { content } = setupTwoModelRun();
        jest.spyOn(SeismicModelRunner.prototype, "processChunk")
          .mockImplementationOnce(async () => {
            content.pauseModel();
            return [];
          })
          .mockResolvedValue([]);
        await content.runModel();

        await content.runModel();

        expect(content.isPaused).toBe(false);
        expect(content.runError).toBeNull();
        expect(content.eventsDataSet).toBeDefined();
        expect(content.currentModelUrl).toBeUndefined();
      });

      it("stops the whole run when a model fails, naming it, and writes nothing", async () => {
        jest.spyOn(console, "error").mockImplementation(() => undefined);
        const { content } = setupTwoModelRun();
        const windowStart = Date.UTC(2026, 1, 1, 1);
        jest.spyOn(SeismicModelRunner.prototype, "processChunk")
          .mockResolvedValueOnce([makeEvent(windowStart, "Earthquake")])
          .mockResolvedValueOnce([]).mockResolvedValueOnce([])
          .mockRejectedValueOnce(new Error("bad chunk"));

        await content.runModel();

        expect(content.runError).toBe("Error running Traffic Model: bad chunk");
        expect(content.eventsDataSet).toBeUndefined();
        expect(content.isRunning).toBe(false);
        expect(content.isPaused).toBe(false);
        expect(content.runStatusPrefix).toBe("");
      });

      it("stops the run when a later model's metadata cannot be loaded", async () => {
        jest.spyOn(console, "error").mockImplementation(() => undefined);
        const { content } = setupTwoModelRun();
        (global.fetch as jest.Mock).mockImplementation((input: any) => String(input).includes("traffic-v1")
          ? Promise.resolve({ ok: false, status: 404 } as Response)
          : Promise.resolve({
              ok: true,
              json: () => Promise.resolve({ ...mockCompactMetadata, id: "quake-v1", architecture: "placeholder" }),
            } as Response));
        // toggleModel cached the metadata fetched when the models were chosen; this test needs
        // the run itself to fetch.
        content.modelMetadata.clear();
        jest.spyOn(SeismicModelRunner.prototype, "processChunk").mockResolvedValue([]);

        await content.runModel();

        expect(content.runError).toContain("Error running Traffic Model:");
        expect(content.runError).toContain("404");
        expect(content.eventsDataSet).toBeUndefined();
      });
    });
```

`setupTwoModelRun` calls `toggleModel` synchronously, so the metadata fetches it starts are still
pending when the run begins. `ensureModelMetadata` only caches a finished fetch, so the run may
fetch a second time; the tests above do not count fetches.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test -- --no-watchman src/plugins/wave-runner/models/wave-runner-content.test.ts -t "with several models"`
Expected: FAIL — `runStatusPrefix` does not exist, and only one model runs.

- [ ] **Step 3: Add `runStatusPrefix`**

In `wave-runner-content.ts`, in the third `.views` block (with `eventsFound`), add:

```ts
    get runStatusPrefix() {
      if (!self.currentModelUrl) return "";

      const label = self.selectedModels.find(model => model.metadataUrl === self.currentModelUrl)?.label;
      return label ? `${label}: ` : "";
    },
```

- [ ] **Step 4: Rewrite `runModel`**

Replace the whole `runModel` action with:

```ts
    runModel: flow(function* () {
      if (self.isRunning || self.isLoadingData) return;

      // loadEnvelopeData and run are independent operations with independent errors, but the tile
      // shows only one status line (see status-and-output.tsx) with errors first in priority.
      // This must run before the guards below, not after them: a bail-out on "no model", "no
      // station", etc. is still a completed run attempt, and leaving a stale loadDataError in
      // place would let a failed load keep masking that attempt's own (possibly nonexistent)
      // result indefinitely.
      self.loadDataError = null;

      const models = self.selectedModels;
      if (models.length === 0) {
        self.runError = "No model selected";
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
      // Every run starts from empty progress and from the first model. A resumed run gets the
      // paused run's events back from the database when it can reach it, and skips the days and
      // models it has already covered.
      self.isPaused = false;
      self.isDayInProgress = false;
      self.detectedEvents = [];
      self.chunksProcessed = 0;
      self.chunksTotal = 0;
      self.currentModelUrl = undefined;
      const abortController = new AbortController();
      self.runAbortController = abortController;

      // The model being run, for the error message.
      let currentModel = models[0];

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
          currentModel = model;
          self.currentModelUrl = model.metadataUrl;
          // Each model counts its own days.
          self.chunksProcessed = 0;
          self.chunksTotal = 0;
          self.isDayInProgress = false;

          const metadata: ModelMetadata = yield self.ensureModelMetadata(model.metadataUrl);
          if (!isAlive(self)) return;
          const modelId = metadata.id;

          // Load previously stored events and coverage; fall back to a full local run if unavailable.
          let uncovered: TimeRange[] = [rangeSec];
          try {
            const prior: SeismicEvent[] = yield loadEvents(station, modelId, rangeSec);
            if (!isAlive(self)) return;
            self.addDetectedEvents(model.metadataUrl, prior);
            uncovered = yield getUncoveredRanges(station, modelId, rangeSec);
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
            // Stay paused, keeping the events found so far for display, if anything is left to
            // do: a day of this model, or a later model. An abort that left nothing (a pause
            // during the last day of the last model, or any pause on a fully covered range) falls
            // through and completes the run.
            const isLastModel = model === models[models.length - 1];
            if (!isLastModel || days.processed + days.skipped < days.total) return;
            self.isPaused = false;
          }
        }

        self.recordDetectedEvents();
      } catch (err: unknown) {
        console.error("Wave Runner runModel error:", err);
        if (!isAlive(self)) return;
        const message = err instanceof Error ? err.message : String(err);
        self.runError = `Error running ${currentModel.label}: ${message}`;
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
```

Two differences from the old body are deliberate:

- The invalid-range branch no longer sets `self.isRunning = false` itself; the `finally` does.
- The old second guard, `if (!isAlive(self) || self.isRunning) return;` after the metadata fetch,
  is gone. `isRunning` is now set before any `yield`, so a second click returns at the first line.

- [ ] **Step 5: Run the tests and see them pass**

Run: `npm test -- --no-watchman src/plugins/wave-runner/models/wave-runner-content.test.ts`
Expected: PASS, including every pre-existing `runModel`, pause, and "cross-operation error
clearing" test. If a pre-existing test fails, compare what it asserts with the two deliberate
differences above before changing the test.

- [ ] **Step 6: Commit**

```bash
git add src/plugins/wave-runner/models
git commit -m "CLUE-850 Run the Wave Runner's selected models in sequence"
```

---

### Task 6: A multi-select mode for CustomSelect

`useDropdown` (from `@concord-consortium/accessibility-tools`) closes its list after every
selection — in the item's `onClick` and in the list's Enter/Space handler — and has no option to
keep it open. `CustomSelect` therefore replaces both for this mode.

**Files:**
- Modify: `src/clue/components/custom-select.tsx`
- Modify: `src/clue/components/custom-select.test.tsx`

- [ ] **Step 1: Write the failing tests**

Append to `custom-select.test.tsx`:

```tsx
describe("CustomSelect multiSelect", () => {
  // The caller owns the selection, as a real one does: each click toggles its item.
  function MultiHarness({ initial = [] as string[], title }: { initial?: string[], title?: string }) {
    const [chosen, setChosen] = React.useState(initial);
    const items: ICustomDropdownItem[] = ["January", "February", "March"].map(text => ({
      text,
      selected: chosen.includes(text),
      onClick: () => setChosen(prev => prev.includes(text) ? prev.filter(t => t !== text) : [...prev, text])
    }));
    return <CustomSelect multiSelect items={items} title={title} />;
  }

  const header = () => screen.getByTestId("custom-select-header");
  const option = (name: string) => screen.getAllByRole("option").find(o => o.textContent === name)!;

  it("toggles an item on a click and leaves the list open", async () => {
    render(<MultiHarness />);
    openList();
    await flushOpenEffect();

    fireEvent.click(option("February"));
    expect(option("February")).toHaveAttribute("aria-selected", "true");
    expect(header()).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(option("February"));
    expect(option("February")).not.toHaveAttribute("aria-selected");
    expect(header()).toHaveAttribute("aria-expanded", "true");
  });

  it("marks every selected item, and the list as multi-selectable", async () => {
    render(<MultiHarness initial={["January", "March"]} />);
    openList();
    await flushOpenEffect();

    expect(screen.getByRole("listbox")).toHaveAttribute("aria-multiselectable", "true");
    expect(option("January")).toHaveAttribute("aria-selected", "true");
    expect(option("February")).not.toHaveAttribute("aria-selected");
    expect(option("March")).toHaveAttribute("aria-selected", "true");
    expect(option("March")).toHaveClass("selected");
  });

  it("lists the selected items in the header, in item order, and in its tooltip", () => {
    render(<MultiHarness initial={["March", "January"]} />);
    expect(header()).toHaveTextContent("January, March");
    expect(header()).toHaveAttribute("title", "January, March");
  });

  it("shows nothing selected rather than defaulting to the first item", () => {
    render(<MultiHarness />);
    expect(header()).not.toHaveTextContent("January");
  });

  it("shows a title in place of the selected items", () => {
    render(<MultiHarness initial={["January"]} title="Choose months" />);
    expect(header()).toHaveTextContent("Choose months");
  });

  it.each([["Enter", "Enter"], ["Space", " "]])("toggles the focused item on %s and stays open", async (_name, key) => {
    render(<MultiHarness />);
    openList();
    await flushOpenEffect();

    option("February").focus();
    fireEvent.keyDown(option("February"), { key });

    expect(option("February")).toHaveAttribute("aria-selected", "true");
    expect(header()).toHaveAttribute("aria-expanded", "true");
  });

  it("still closes on Escape", async () => {
    render(<MultiHarness />);
    openList();
    await flushOpenEffect();

    option("January").focus();
    fireEvent.keyDown(option("January"), { key: "Escape" });

    expect(header()).toHaveAttribute("aria-expanded", "false");
  });

  it("leaves a single-select list closing on a click", async () => {
    render(<CustomSelect items={makeItems("March")} />);
    openList();
    await flushOpenEffect();

    fireEvent.click(screen.getAllByRole("option").find(o => o.textContent === "April")!);

    expect(header()).toHaveAttribute("aria-expanded", "false");
    expect(header()).toHaveTextContent("April");
  });
});
```

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test -- --no-watchman src/clue/components/custom-select.test.tsx`
Expected: FAIL — `Property 'multiSelect' does not exist`; with the prop added but unimplemented,
the list closes on a click.

- [ ] **Step 3: Implement**

In `custom-select.tsx`:

Add to `IProps`:

```ts
  /** Any number of items can be selected. The caller marks each chosen item `selected` and toggles
   *  it in the item's `onClick`; the component keeps no selection of its own. A click, Enter or
   *  Space toggles an item and leaves the list open. The header lists every selected item. */
  multiSelect?: boolean;
```

Add `multiSelect` to the destructured props.

Replace `handleSelect` so that it does not move the single selection in this mode:

```ts
  const handleSelect = useCallback((_element: HTMLElement, index: number) => {
    const item = items[index];
    if (!item || item.disabled) return;
    item.onClick?.(item);
    if (!item.isAction && !multiSelect) {
      setSelected(item.text);
    }
  }, [items, multiSelect]);
```

Replace the three lines that compute `selectedItem` and `titleText`:

```ts
  const isItemSelected = (item: ICustomDropdownItem) =>
    multiSelect ? !!item.selected : selected === item.text;
  const selectedText = multiSelect
    ? items.filter(item => item.selected).map(item => item.text).join(", ")
    : items.find(i => i.text === selected)?.text;
  const titleText = title || selectedText;
```

Add, below them, the list key handler for this mode:

```ts
  // useDropdown closes the list after every selection, with no option to keep it open. In
  // multiSelect mode Enter and Space toggle the focused item here, and never reach the hook.
  const hookListKeyDown = dropdown?.listProps.onKeyDown;
  const handleListKeyDown = (e: React.KeyboardEvent) => {
    if (multiSelect && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      const itemElements = Array.from(listRef.current?.querySelectorAll<HTMLElement>(".list-item") ?? []);
      const focused = itemElements.findIndex(element => element === document.activeElement);
      const index = focused >= 0 ? focused : (dropdown?.activeIndex ?? -1);
      if (index >= 0) handleSelect(itemElements[index], index);
      return;
    }
    hookListKeyDown?.(e);
  };
```

On the header `div`, add the tooltip after `aria-labelledby`:

```tsx
        title={multiSelect ? titleText : undefined}
```

On the list `div`, after the `aria-labelledby` spread, add:

```tsx
          onKeyDown={handleListKeyDown}
          aria-multiselectable={multiSelect ? true : undefined}
```

In the item loop, replace `const selectedClass = selected === item.text ? "selected" : "";` with:

```ts
            const selectedClass = isItemSelected(item) ? "selected" : "";
```

and on the item `div`, replace the `aria-selected` line and add the click override. Both must come
after `{...itemProps}`:

```tsx
                aria-selected={isItemSelected(item) ? true : undefined}
                // The hook's own onClick selects and then closes the list.
                {...(multiSelect ? { onClick: (e: React.MouseEvent<HTMLElement>) => handleSelect(e.currentTarget, i) } : {})}
```

Keep the long existing comment above `aria-selected`; it still explains why the attribute is
overridden.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test -- --no-watchman src/clue/components/custom-select.test.tsx`
Expected: PASS, including the pre-existing accessibility, action-item and `allowNoSelection` tests.

- [ ] **Step 5: Run the other callers' tests**

`CustomSelect` has eight other callers. Run:
`npm test -- --no-watchman src/clue/components src/components/navigation src/components/document src/plugins/timeline src/plugins/wave-runner`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/clue/components/custom-select.tsx src/clue/components/custom-select.test.tsx
git commit -m "CLUE-850 Add a multi-select mode to CustomSelect"
```

---

### Task 7: The multi-select Model dropdown

**Files:**
- Modify: `src/plugins/wave-runner/components/data-setup.tsx`
- Modify: `src/plugins/wave-runner/components/data-setup.test.tsx`

- [ ] **Step 1: Write the failing tests**

In `data-setup.test.tsx`, the shared `stores` has one model and `defaultModel: 0`. Add a second
store and render helper for these tests, below `renderSetup`:

```tsx
const kQuake = { label: "Earthquake Model", metadataUrl: "https://models.example.com/v1/quake-v1/metadata.json" };
const kTraffic = { label: "Traffic Model", metadataUrl: "https://models.example.com/v1/traffic-v1/metadata.json" };

const multiModelStores = specStores({
  appConfig: specAppConfig({
    config: { settings: { "wave-runner": { stations: [], models: [kQuake, kTraffic] } } }
  })
});

function renderMultiModelSetup(content: WaveRunnerContentModelType = defaultWaveRunnerContent()) {
  const model = TileModel.create({ content });
  const utils = render(
    <Provider stores={multiModelStores}>
      <TileModelContext.Provider value={model}>
        <DataSetup />
      </TileModelContext.Provider>
    </Provider>
  );
  return { content, container: utils.container };
}
```

Add the tests (import `WaveRunnerContentModel` from `../models/wave-runner-content`):

```tsx
describe("DataSetup model dropdown", () => {
  beforeEach(() => {
    // Choosing a model starts a metadata fetch.
    jest.spyOn(global, "fetch").mockResolvedValue({ ok: false, status: 404 } as Response);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const modelHeader = (container: HTMLElement) =>
    container.querySelector('[data-testid="wave-runner-model-header"]')!;
  const modelOption = (container: HTMLElement, label: string) =>
    Array.from(container.querySelectorAll('[data-testid="wave-runner-model-list"] .list-item'))
      .find(item => item.textContent === label)!;

  it("asks for a model while none is chosen", () => {
    const { container } = renderMultiModelSetup();
    expect(modelHeader(container)).toHaveTextContent("Choose a model");
    expect(container.querySelector('[data-testid="wave-runner-model"]')).toHaveClass("is-placeholder");
  });

  it("selects each model clicked and lists them all in the closed control", () => {
    const { content, container } = renderMultiModelSetup();
    fireEvent.click(modelHeader(container));

    fireEvent.click(modelOption(container, "Traffic Model"));
    fireEvent.click(modelOption(container, "Earthquake Model"));

    expect(content.selectedModelUrls.has(kQuake.metadataUrl)).toBe(true);
    expect(content.selectedModelUrls.has(kTraffic.metadataUrl)).toBe(true);
    // The unit's order, not the order clicked.
    expect(modelHeader(container)).toHaveTextContent("Earthquake Model, Traffic Model");
    expect(container.querySelector('[data-testid="wave-runner-model"]')).not.toHaveClass("is-placeholder");
  });

  it("deselects a selected model on a second click", () => {
    const { content, container } = renderMultiModelSetup();
    fireEvent.click(modelHeader(container));
    fireEvent.click(modelOption(container, "Traffic Model"));

    fireEvent.click(modelOption(container, "Traffic Model"));

    expect(content.hasSelectedModels).toBe(false);
    expect(modelHeader(container)).toHaveTextContent("Choose a model");
  });

  it("lists a selected model the unit no longer has, so it can be deselected", () => {
    const orphanUrl = "https://models.example.com/v1/retired-v1/metadata.json";
    const content = WaveRunnerContentModel.create({ selectedModelUrls: { [orphanUrl]: true } });
    const { container } = renderMultiModelSetup(content);
    expect(modelHeader(container)).toHaveTextContent("retired-v1");

    fireEvent.click(modelHeader(container));
    fireEvent.click(modelOption(container, "retired-v1"));

    expect(content.hasSelectedModels).toBe(false);
  });
});
```

The existing helper `listLabels` and test `"lists the configured models"` stay as they are.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test -- --no-watchman src/plugins/wave-runner/components/data-setup.test.tsx`
Expected: FAIL — the list closes after the first click, so the second `modelOption` click finds
nothing to act on or the header shows one label; the orphan test finds no `retired-v1` item.

- [ ] **Step 3: Implement**

In `data-setup.tsx`, replace the `modelPlaceholder` block and the
`modelItems` block from Task 2 with:

```tsx
  // A selected model the unit no longer lists still runs (see selectedModels), so it is listed
  // here too: otherwise the student could never deselect it.
  const modelOptions = useMemo(() => {
    const configured = modelConfigs ?? [];
    const configuredUrls = new Set(configured.map(config => config.metadataUrl));
    const unlisted = content.selectedModels.filter(model => !configuredUrls.has(model.metadataUrl));
    return [...configured, ...unlisted];
  }, [modelConfigs, content.selectedModels]);

  const modelPlaceholder = modelOptions.length === 0
    ? "No models configured"
    : (content.hasSelectedModels ? undefined : "Choose a model");
```

```tsx
  const modelItems: ICustomDropdownItem[] = modelOptions.map(model => ({
    id: model.metadataUrl,
    text: model.label,
    selected: content.selectedModelUrls.has(model.metadataUrl),
    onClick: () => content.toggleModel(model.metadataUrl)
  }));
```

Update the comment above `stationPlaceholder` — the Model dropdown no longer resolves its header
from a single selected item:

```tsx
  // CustomSelect resolves its header as `title ||` the selected text, so a non-empty title would
  // permanently mask the chosen station or models. Supply one only while nothing is selected.
```

Add `multiSelect` to the Model `CustomSelect`:

```tsx
          <CustomSelect
            className={classNames("wave-runner-dropdown", { "is-placeholder": !content.hasSelectedModels })}
            dataTestId="wave-runner-model"
            items={modelItems}
            title={modelPlaceholder}
            ariaLabelledBy="wave-runner-model-label"
            isDisabled={content.isRunning || content.isLoadingData}
            multiSelect
          />
```

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test -- --no-watchman src/plugins/wave-runner/components`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/plugins/wave-runner/components/data-setup.tsx src/plugins/wave-runner/components/data-setup.test.tsx
git commit -m "CLUE-850 Let the Wave Runner's Model dropdown select several models"
```

---

### Task 8: The model's name in the status line

**Files:**
- Modify: `src/plugins/wave-runner/components/status-and-output.tsx`
- Modify: `src/plugins/wave-runner/components/status-and-output.test.tsx`

- [ ] **Step 1: Write the failing tests**

Add inside `describe("StatusAndOutput status line priority", ...)`. A bare content has no unit
config, so the model's name is its folder in the URL — `quake-v1` here.

```tsx
  describe("naming the model being run", () => {
    const quakeUrl = "https://models.example.com/v1/quake-v1/metadata.json";
    const trafficUrl = "https://models.example.com/v1/traffic-v1/metadata.json";

    function runningContent(urls: string[], state: Partial<WaveRunnerContentModelType>) {
      const content = WaveRunnerContentModel.create({
        station, selectedModelUrls: Object.fromEntries(urls.map(url => [url, true]))
      });
      return withVolatileState(content, { chunksProcessed: 2, chunksTotal: 5, ...state });
    }

    it.each([
      ["one model selected", [quakeUrl]],
      ["two models selected", [quakeUrl, trafficUrl]],
    ])("puts the model's name before the progress, with %s", (_case, urls) => {
      renderStatus(runningContent(urls, { isRunning: true, currentModelUrl: quakeUrl }));
      expect(screen.getByText("quake-v1: Processing day 3 of 5...")).toBeInTheDocument();
    });

    it("names the model that is pausing, to screen readers too", () => {
      renderStatus(runningContent([quakeUrl, trafficUrl],
        { isRunning: true, isPaused: true, isDayInProgress: true, currentModelUrl: trafficUrl }));
      expect(screen.getByText("traffic-v1: Pausing after day 3 of 5...", { selector: ".status-line" }))
        .toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("traffic-v1: Pausing after day 3 of 5...");
    });

    it("names the model a paused run stopped on", () => {
      renderStatus(runningContent([quakeUrl, trafficUrl], { isPaused: true, currentModelUrl: trafficUrl }));
      expect(screen.getByText("traffic-v1: Model paused at day 2 of 5. Run to continue.",
        { selector: ".status-line" })).toBeInTheDocument();
    });

    it("does not name a model before a run", () => {
      renderStatus(runningContent([quakeUrl], {}));
      expect(screen.getByText("Ready to run the model.")).toBeInTheDocument();
    });
  });
```

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test -- --no-watchman src/plugins/wave-runner/components/status-and-output.test.tsx`
Expected: FAIL — `Unable to find an element with the text: quake-v1: Processing day 3 of 5...`.

- [ ] **Step 3: Implement**

In `status-and-output.tsx`:

```tsx
  // The model the run is on, e.g. "Earthquake Model: ". Empty when no run is in progress or paused.
  const prefix = model.runStatusPrefix;

  // Run state changes, announced to screen readers. The per-day progress is not, so a long
  // run doesn't announce every day.
  function runStateMessage() {
    if (isRunning) {
      if (!isPaused) return "";
      return isDayInProgress ? `${prefix}Pausing after ${currentDay}...` : `${prefix}Pausing...`;
    }
    if (isPaused) return `${prefix}Model paused at day ${chunksProcessed} of ${chunksTotal}. Run to continue.`;
    return eventsDataSet ? "Run complete." : "";
  }
```

and in `statusMessage`:

```tsx
    || (isRunning && !isPaused && `${prefix}Processing ${currentDay}...`)
```

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test -- --no-watchman src/plugins/wave-runner`
Expected: PASS. The pre-existing `"Processing day 3 of 5..."` test still passes: it sets no
`currentModelUrl`, so the prefix is empty.

- [ ] **Step 5: Commit**

```bash
git add src/plugins/wave-runner/components/status-and-output.tsx src/plugins/wave-runner/components/status-and-output.test.tsx
git commit -m "CLUE-850 Name the model in the Wave Runner's run status"
```

---

### Task 9: Document the settings

**Files:**
- Modify: `docs/unit-configuration.md` (the "Wave Runner" section, near line 610)

- [ ] **Step 1: Add the two settings**

After the `defaultStation` bullet, add:

```markdown
- `models`: array of model objects, each with `label` and `metadataUrl` properties. These define the models available in the model dropdown, in the order they are listed and run. `label` is shown in the dropdown, in the run status, and in the events table's `modelLabel` column. `metadataUrl` is the URL of the model's `metadata.json`; see [deploy-model-for-clue.md](seismic/models/deploy-model-for-clue.md). A student can select any number of models, and a run processes them one after another.
- `defaultModel`: index into the `models` array specifying one model to select by default in a tile with no model selected.
```

- [ ] **Step 2: Commit**

```bash
git add docs/unit-configuration.md
git commit -m "CLUE-850 Document the Wave Runner's models and defaultModel settings"
```

---

### Task 10: Verify the whole change

- [ ] **Step 1: Type check and lint**

Run: `npm run check:types`
Expected: no errors.

Run: `npm run lint:build`
Expected: no errors or warnings in the files this plan touched.

- [ ] **Step 2: Run the affected test suites**

Run: `npm test -- --no-watchman src/plugins/wave-runner src/plugins/shared-seismogram src/plugins/timeline src/clue/components src/models/history src/seismic-admin`
Expected: PASS.

- [ ] **Step 3: Try it in the browser**

Start the dev server (`npm start`) and open the local QA unit, which lists three models:

`http://localhost:8080/?appMode=qa&fakeClass=5&problem=1.1&unit=./demo/units/qa/content.json`

Add a Wave Runner tile and check each of these:

1. The Model dropdown reads "Choose a model". Open it, click two models: both get a checkmark
   and the list stays open. Escape closes it; the header lists both, in the unit's order.
2. Select all three: the header truncates with an ellipsis on one line, and hovering it shows
   the full list. The Data Setup layout does not move.
3. Choose a station and a short date range (two or three days), then Run. The status reads
   `Earthquake Model: Processing day 1 of N...`, then the next model's name with the count
   restarting at day 1.
4. Pause during the first model. The status names that model as pausing, then paused. Run again:
   it finishes every model.
5. When the run completes, open the table (toolbar "Table"). Rows from each model carry that
   model's label in `modelLabel`.
6. With one model selected, the status still starts with the model's name.
7. Reload the page. The selection is kept.
8. Open the document's history and scrub back past the model selections and forward again: no
   failure banner.

If any of 1-8 fails, fix it under the task it belongs to before finishing.

- [ ] **Step 4: Report**

State which of the checks in Step 3 were run and what was seen. Do not describe the feature as
working on the strength of the Jest suites alone.

---

## Notes for the pull request

- **Deploy timing:** this change touches no Firebase functions, rules, indexes or migration
  scripts, so it needs no Deploy timing callout.
- **Known limit, from `docs/tile-schema-changes.md`:** group and class-wide documents do not
  record conversion entries. A Wave Runner tile in one of those, saved at version 1, converts
  correctly on load, but history playback across the conversion is not covered there.
- **`defaultModel`** re-selects its model whenever a tile mounts with nothing selected, so a
  student who deselects every model sees the default return the next time the tile is opened.
  This follows from the existing effect and is unchanged in kind; it is out of scope here.
