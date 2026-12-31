# CLUE-850: Wave Runner Multiple Models — Design

**Status:** approved for planning
**Jira:** CLUE-850

## Goal

Let a student pick any number of models in the Wave Runner tile and run them in sequence over the
same station and date range, with every model's events landing in the one events table.

Today the tile holds a single `selectedModelUrl` and a run processes exactly one model.

## Background

- The model list comes from the unit config, `settings["wave-runner"].models`, as
  `{ label, metadataUrl }` entries (`ModelListEntry` in `shared/seismic/models/model-metadata.ts`).
- Three models are deployed and listed in the QA unit
  (`src/public/demo/units/qa/content.json`):

  | Label | Model id | Event types |
  |---|---|---|
  | Earthquake Model | `compact-v2` | Earthquake |
  | Traffic Model | `compact-v6` | Traffic |
  | Traffic, Train & Aircraft Model | `compact-v4` | Traffic, Train, Aircraft |

- The events table already has a `modelLabel` column, so rows from different models can be told
  apart without a schema change.

## Scope

**In**

- Multi-select in the Model dropdown.
- Sequential runs of the selected models, with the model's name in the status line.
- Conversion of saved documents from the single-model property.
- Documentation of the `models` and `defaultModel` settings, which `docs/unit-configuration.md`
  currently omits.

**Out**

- `defaultModel` stays a single index into `models`. A unit cannot preselect several models.
- Running models in parallel.
- Any change to the Timeline, the events table columns, or the event database.
- SCSS changes. The dropdown header already renders on one line with an ellipsis
  (`_dropdown-appearance.scss`). If that proves insufficient, the change is proposed separately.

## Design

### Saved state

`WaveRunnerContentModel` replaces

```ts
selectedModelUrl: types.maybe(types.string)
```

with a set of URLs. MST has no set type, so it is a map from metadata URL to `true`:

```ts
selectedModelUrls: types.map(types.literal(true))
```

A URL is selected when it is a key of the map; deselecting deletes the key. Saved, it reads
`"selectedModelUrls": { "https://…/compact-v2/metadata.json": true }`.

A map is used rather than an array for two reasons. It cannot hold a URL twice. And each toggle is
a patch on that URL's own key, so two students toggling different models in a group document do
not collide on array indexes.

**Order.** The map's own order is not used. Wherever order matters — the run sequence and the
closed dropdown's text — the tile uses the order of the unit's `models` list, through one view:

```ts
get selectedModels(): ModelListEntry[]
```

It returns the unit's `models` entries whose URL is selected, in config order. A selected URL that
is not in the unit config follows them, labeled with the model folder name from its URL (for
example `compact-v2`). Such a model still runs, as an unlisted `selectedModelUrl` does today, and
the dropdown lists it so the student can deselect it.

### Converting saved documents

This is a change to the tile's saved format, so it follows
[tile-schema-changes.md](../../tile-schema-changes.md). Without that, playback of an older
document's history stops at the first entry that touches `selectedModelUrl`.

- The content gains a `version` property, `"2"`. Content saved before this has none and is read as
  version `"1"`.
- A plain function on JSON, `convertWaveRunnerTileSnapshot`, takes a version 1 tile to version 2:
  `selectedModelUrl: "x"` becomes `selectedModelUrls: { "x": true }`, the old key is dropped, and
  `version` is set. A version 1 tile with no model selected only gains the version. JSON at a
  version the release does not know returns `undefined`.
- The tile registers `schemaVersion` with that function, and a `tileSnapshotPreProcessor` that
  calls it, so a pasted old tile converts the same way.
- A fixture of a version 1 tile with version 1 history, and a crossing test over it, prove
  playback works across the change.

### Model metadata

The single volatile `selectedModelMetadata` / `modelLoadError` pair becomes a volatile cache keyed
by metadata URL. `ensureModelMetadata(url)` returns the cached metadata or fetches it; it no longer
changes the selection.

Selection is a separate action:

```ts
toggleModel(metadataUrl: string)
```

It adds or removes the URL, then clears the events table and any paused run, as changing the model
does today. When it adds a URL it also starts the metadata fetch so the run does not wait for it. A
fetch failure at that point is only logged; the run fetches again and reports the error.

### Dropdown

`CustomSelect` gains an opt-in `multiSelect` prop. Its other eight callers are unaffected.

In this mode:

- Selection is controlled entirely by the caller through each item's `selected` flag. The
  component's own single-value state is not used.
- Clicking an item, or pressing Enter or Space on it, calls the item's `onClick` and leaves the
  list open. `useDropdown` closes the list after every selection, so `CustomSelect` supplies its
  own item click handler and intercepts Enter and Space ahead of the hook's list key handler.
- Escape, Tab, a click outside, and a click on the header close the list, as they do now.
- Every selected item shows its checkmark and carries `aria-selected="true"`. The list carries
  `aria-multiselectable="true"`.
- The header text is `title` if given, otherwise the selected items' text joined with `", "`. The
  header also gets that text as its `title` attribute, so a truncated list can be read in the
  tooltip. The existing `aria-labelledby` wiring already includes the header's text in its
  accessible name.

`DataSetup` passes `multiSelect`, marks each model item `selected` from `selectedModelUrls`, calls
`toggleModel` on click, and supplies the "Choose a model" placeholder title only while nothing is
selected — the pattern it already uses.

The default-model effect calls `toggleModel` when nothing is selected and `defaultModel` is set.

### Running

`runModel` runs `selectedModels` one after another:

1. Guard as today: not already running or loading, at least one model selected, a station chosen,
   a valid date range.
2. Clear the events table and reset progress.
3. For each model in order:
   1. Set the volatile `currentModelUrl` and reset `chunksProcessed` / `chunksTotal`.
   2. Fetch its metadata.
   3. Load its prior events and uncovered ranges from the event database, falling back to the full
      range if the database is unavailable.
   4. Process the uncovered ranges with the run's single `AbortController`.
   5. If the run was aborted with days left, stop here and leave the run paused.
4. After the last model, write all detected events to the events table.

**Detected events are kept per model.** `detectedEvents` is de-duplicated by `eventDocId`, which is
window start plus event type. The Traffic model and the Traffic, Train & Aircraft model can both
report "Traffic" for the same window, and with the current key the second would be dropped. Each
detected event therefore records the URL of the model that found it, and the de-duplication key
includes that URL. `recordDetectedEvents` looks up each row's `modelLabel` from its own model
rather than from a single selected model.

**Counts.** "Events Identified" is the number of detected events across all models. "Event
Categories" is the number of distinct event types across them. Both views already read
`detectedEvents` during a run and the table afterwards, so they need no change beyond the new
event shape.

### Status line

A view supplies the prefix:

```ts
get runStatusPrefix(): string   // "Earthquake Model: " or ""
```

It is the current model's label followed by `": "` while a run has a current model — running,
pausing or paused — and empty otherwise. It applies however many models are selected, so a
single-model run is prefixed too.

`StatusAndOutput` puts the prefix in front of the three run messages:

| State | Text |
|---|---|
| Processing | `Earthquake Model: Processing day 3 of 30...` |
| Pausing | `Earthquake Model: Pausing after day 3 of 30...` |
| Paused | `Earthquake Model: Model paused at day 3 of 30. Run to continue.` |

The label is used as configured, without changing its case. "Ready to run the model.",
"Run complete." and error messages are not prefixed.

The visually hidden `role="status"` region uses the same text, so a screen reader hears which
model is pausing or paused. Per-day progress is still not announced.

### Pause and resume

Pause aborts the run's controller. The current model stops after its day in progress, later models
do not start, and `currentModelUrl` is kept so the paused message can name the model.

Run after a pause starts again from the first model. Models and days already processed are
skipped through the event database's coverage records, exactly as a resumed single-model run works
today. If the database is unreachable, the earlier models are processed again in full; this is the
existing fallback, now multiplied by the number of models.

`clearPausedRun` also clears `currentModelUrl`.

### Failure

If any model fails — its metadata or weights cannot be loaded, or processing throws — the whole
run stops:

- `runError` names the model: `Error running Traffic Model: <message>`.
- Nothing is written to the events table, including events from models that had already finished.
- Days already processed remain in the event database, so the next Run does not repeat them.

### Other readers of the selection

Code that only needs to know whether anything is selected reads a `hasSelectedModels` view on the
content model rather than the size of `selectedModelUrls`.

- `wave-runner-toolbar.tsx`: Run is disabled when no model is selected.
- `status-and-output.tsx`: the graph area counts as configured when a station and at least one
  model are chosen.

## Testing

Jest only; no Cypress spec is added.

- **`wave-runner-content.test.ts`**
  - `toggleModel` adds and removes a key, and clears the events table and a paused run.
  - `selectedModels` follows config order, with URLs missing from the config after them.
  - A two-model run processes the models in config order and writes rows with each model's label.
  - Two models reporting the same event type for the same window produce two rows.
  - Pause during the first model leaves the second unstarted; a second Run completes both.
  - A failure in the second model sets `runError` naming it and writes no rows.
  - `runStatusPrefix` names the current model during a run, with one model selected or several,
    and is empty when no run is in progress or paused.
- **`wave-runner-conversion.test.ts`** (new)
  - `convertWaveRunnerTileSnapshot` converts a version 1 tile with and without a selected model,
    returns a version 2 tile unchanged, and declines an unknown version.
  - Crossing test: a version 1 document with version 1 history loads, takes a new edit, and plays
    back to its start and forward to its end with no playback failures.
- **`custom-select.test.tsx`**
  - In `multiSelect` mode a click and an Enter key press toggle an item and leave the list open.
  - The header joins the selected items' text; `title` overrides it.
  - `aria-multiselectable` and per-item `aria-selected` are set.
  - Single-select behavior is unchanged.
- **`data-setup.test.tsx`**
  - Clicking model items calls `toggleModel`; the placeholder shows only with no selection.
- **`status-and-output.test.tsx`**
  - The three run messages carry the current model's label, with one model selected and with two.

## Documentation

`docs/unit-configuration.md`, Wave Runner section: add `models` (array of `{ label, metadataUrl }`)
and `defaultModel` (index into `models`; preselects that one model in a new tile).
