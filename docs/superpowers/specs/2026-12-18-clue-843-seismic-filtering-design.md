# CLUE-843: Filter seismic data and handle gaps so the earthquake model works as trained

Story: CLUE-843 (epic CLUE-835). Design date 2026-12-18. Revised 2026-12-31.

## Revisions (2026-12-31)

Four changes since the design was written, each marked "(Revised)" where it applies:

- **Two thresholds in place of one.** Events are stored down to a floor (0.7) and filtered to a
  detection threshold (0.95) when they are shown, so the detection threshold can change after a
  model is deployed. See "Thresholds" under Approaches, and sections 1, 3 and 4.
- **Retired and unavailable models are a separate story, CLUE-867.** Sections 4 and 6 still
  describe the behavior; that story builds it. Marking `compact-v2` and `compact-v1` as retired
  stays here.
- **The work lands as several pull requests.** See section 13.
- **The first pull request (#3136) built the preparation differently in two places.** Detrend
  and taper are written in CLUE, and the chain resamples with a new function. See section 2,
  which also has a question about the measurements that is still open.

## Why

The Wave Runner tile runs the Compact CNN (`compact-v2`) on raw station data. The lab trained
that model on data that was prepared first: each continuous stretch of data is detrended,
tapered, low-passed (when it is downsampled), resampled to 100 Hz and band-passed to 2–20 Hz.
CLUE skips all of that. It also glues every segment of a day together as if there were no gaps,
so windows after a gap get the wrong times and windows that straddle a gap mix unrelated data.

The result is a detector that misses known quakes and, at some stations, produces events the
model would not have produced on data prepared as it was trained. Students read these events
as science, so they should come from the model working as the lab intended.

## What we measured

A prototype (kept outside this repo, in `experiments/clue-filtering-and-retraining/` on the
`clue-retraining-experiments` branch of `concord-consortium/tiny-cnn-seismicML`, with the
measurement scripts under `code/clue-comparison/`) ran the model on 38 known quakes, 487 catalog quake/station pairs that
should be visible, and 125 random station-days. Results at the current threshold, 0.7:

| Preparation | Known quakes | Catalog | False events/day FIRE | PMR | Worst other station |
|---|---|---|---|---|---|
| CLUE today | 33/39\* | — | 0.1 | 0.7 | 8.2 (K213) |
| Lab chain, lab resampling (FFT, Hann window) | 38 | 284/487 | 20.1 | 50.1 | — |
| Lab chain, CLUE's resampling | 38 | 275/487 | 4.9 | 12.6 | 1.9 |

\* The first run counted 39 pairs, one of which is not plausibly visible.

- The lab's FFT resampling with a Hann window mutes the 10–20 Hz band at the 50 Hz stations
  (FIRE, PMR) and causes most of their false events. CLUE's resampling (a zero-phase low-pass
  then decimation, or linear interpolation when upsampling) avoids that. All three methods find
  the same quakes at FIRE and PMR.
- With CLUE's resampling, the lowest score among the 38 known quakes is 0.9755. At a threshold
  of **0.95**: all 38 known quakes, 238/487 catalog pairs, false events per day FIRE 2.4,
  PMR 3.7, other stations 0.09 on average and 0.57 at worst.
- seisplotjs's Butterworth filters match scipy's `butter(4, …, output='sos')` + `sosfilt` to
  within 4.3e-6 (relative to the signal's standard deviation).
- Real days have gaps (K204 2025-10-20: 116 segments, about 23% of the day missing) and can mix
  sample rates (K204 2026-03-30: one 100 Hz segment in a 200 Hz day). No segments overlap.

## Goals

- Prepare data per continuous segment the way the lab does, with CLUE's resampling, for every
  model whose metadata asks for it.
- Never let a window straddle a gap, and time every window from its own segment.
- (Revised) Read two thresholds from the model's metadata: the score at which an event is stored
  (`compact-v2a` uses 0.7) and the default score at which it is shown (0.95). Let a unit override
  the second without a new model.
- Ship the prepared model as a new model id, `compact-v2a` ("Compact Model v2a"), with the same
  weights as `compact-v2`, so its events never mix with `compact-v2`'s in the shared event
  store.
- Keep saved tiles that used `compact-v2` readable and labeled "Compact Model v2", and make
  students switch to an active model before they can run.
- Make the model metadata say how its data must be prepared, so a CLUE that can't prepare data
  that way can't run the model.

## Non-goals

- Retraining or changing the model's weights.
- Changing the lab's repo. A pull request to the lab may come later; it is not part of this work.
- Matching the lab's FFT resampling. It is measurably worse on 50 Hz stations.
- Clearing or rewriting `compact-v2`'s existing events in Firestore.

## Anti-goals

- Events saved under `compact-v2a` that were produced without the filters. Anything that could
  write unfiltered or half-filtered events under that id (an old CLUE, a branch build of
  unfinished runner code) counts as failure, even if the tile looks right.
- In the released CLUE: a saved tile showing a model name other than the one that produced its
  events, or a student generating new `compact-v2` events. Old builds that stay reachable can't
  be changed; what they do is in section 7.

## Constraints

- Models on S3 are immutable: the deploy script refuses to overwrite one. `compact-v2a`'s files
  must be final before they are deployed.
- The event store (`services/seismic/versions/v1/...`) is shared by every CLUE build and app
  mode, branch builds included. Whatever runs a model writes coverage and events that later runs
  trust and do not redo.
- The tile only ever holds a model's URL. Saved tiles hold
  `https://models-resources.concord.org/tiny-cnn-seismicML/models/v1/compact-v2/metadata.json`,
  and tiles saved between April and July 2026 may hold `.../models/v1/compact-v1/metadata.json`.
- The model files' source is the ML repo. Concord's fork, `concord-consortium/tiny-cnn-seismicML`,
  is where Concord adds its own model folders.
- Waveform files are not added to the CLUE repo without asking Scott first.
- The lab is not contacted, and nothing is opened in its repo, without Scott's OK.

## Approaches

### Where the preparation happens

- **Inside the runner (picked).** `SeismicModelRunner.processChunk` already owns resampling,
  windowing and normalization, and every caller (the tile, the admin page's Update, the CLI)
  goes through it. Preparing segments there fixes all three at once and keeps the gap handling
  next to the windowing that depends on it.
- **A separate step before the runner.** Keeps the runner small, but every caller has to
  remember to call it, and the runner would still need to learn about segments to window
  correctly.

### How the metadata describes the preparation

- **A: optional fields in the v1 format.** Least work, but an old CLUE reads a v1 model that
  asks for filters, ignores what it doesn't know, and writes unfiltered events under the new id.
- **B: a new v2 format (picked).** `preprocessing` is required, with an explicit `"none"`.
  `compact-v2` is republished under `/v2/` with v2 metadata, and the new CLUE reads only v2.
  An old CLUE refuses v2 metadata, so it can never write events for `compact-v2a`. It costs a
  rewrite of saved v1 addresses on load, a republish of `compact-v2`, and publishing the v2
  schema. Scott picked B because more models with different preparation are likely and the
  required section stops a model from losing its settings by accident.

### Filter implementation

- **seisplotjs filters (picked).** Already a dependency, and measured to match scipy.
- **Our own filter code.** No benefit over a library that already matches.

### Resampling

- **CLUE's resampling, with a zero-phase anti-alias low-pass before decimation (picked).**
  Better than the lab's on 50 Hz stations, equal elsewhere.
- **The lab's FFT resampling with a Hann window.** Four times the false events at FIRE and PMR.

### Thresholds (Revised)

- **One threshold, applied before events are stored.** Only events at or above it are written,
  and covered days are never run again. A deployed model's metadata can't change, so moving the
  threshold (from 0.95 to 0.9, say) means a new model id and processing every day again.
- **A storage threshold and a detection threshold (picked).** Events are stored down to a floor
  and filtered to the detection threshold when they are shown. The floor is part of the model,
  because every build that writes events under a model id must store the same ones. The
  detection threshold has a default in the metadata and can be overridden in a unit's model
  list, so changing it is a configuration change. The cost is a few more stored events: at 0.7
  the prototype found 4.9 a day at FIRE, 12.6 at PMR and at most 1.9 elsewhere. A floor below
  0.7 has no measurement behind it.

## Design

### 1. Metadata format v2

`$schema`: `https://collaborative-learning.concord.org/schemas/seismic-model/v2.json`.

The fields of v1 carry over unchanged (`id`, `architecture`, `class_names`, `sampling_rate`,
`window_duration`, `instrument_types`, `weightsUrl`). Three are added:

- `detection_threshold` (optional, 0–1). (Revised) The default score at or above which an event
  is shown. Missing means 0.7. A unit's model list can override it (section 4).
- `storage_threshold` (optional, 0–1). (Revised) Events at or above it are stored. It must not
  be above `detection_threshold`, and missing means the same value as `detection_threshold`.
  `compact-v2a` sets 0.7.
- `preprocessing` (required). Either the string `"none"` or an object:

  ```json
  "preprocessing": {
    "taper_seconds": 2,
    "anti_alias": { "order": 4, "corner_hz": 40 },
    "bandpass": { "order": 4, "low_hz": 2, "high_hz": 20 },
    "min_segment_seconds": 70,
    "edge_seconds": 2
  }
  ```

  The object's meaning is fixed by the format: per segment, linear detrend and demean, a Hann
  taper of `taper_seconds` at each end, a zero-phase Butterworth low-pass when the segment's
  rate is above `sampling_rate`, resampling, a causal Butterworth band-pass, then windowing
  (section 2). All five keys are required in the object, and no other keys are allowed, at any
  level. A model that needs a different chain needs a v3.

`ModelMetadata` in `shared/seismic/models/seismic-model-types.ts` becomes the v2 shape, and
`npm run update:seismic-schema` generates `src/public/schemas/seismic-model/v2.json` from it.
`v1.json` stays in the repo unchanged, as the record of the published v1 format. (My call:
removing it gains nothing, and the deploy script can still validate a v1 file if ever needed.)

The model list itself goes through the same v1-to-v2 address rewrite as saved tiles
(section 5) when it is read, so a unit that overrides `wave-runner.models` with `/v1/`
addresses keeps working. (My call: no override was found in concord-consortium's GitHub, but
units in the authoring system couldn't be checked, and the rewrite is one call.)

`fetchModelMetadata` accepts only v2. Beyond the `$schema` check, it checks the
`preprocessing` value at load (`"none"`, or an object with exactly the five keys and numeric
values in sensible ranges) and refuses anything else, so a model whose preparation this CLUE
can't fully apply never runs. It also refuses a `storage_threshold` above the
`detection_threshold`. (My call: hand-written checks rather than bundling ajv into the
app.) `PLACEHOLDER_METADATA` moves to v2 with `preprocessing: "none"`.

### 2. Runner: per-segment preparation and windowing

`processChunk` stops concatenating segments. For each segment of the merged seismogram, using
the segment's own `sampleRate` and `startTime`:

1. Skip the segment if it is shorter than `min_segment_seconds`.
2. Linear detrend, then demean (seisplotjs `removeTrend`, `rMean`).
3. Hann taper of `taper_seconds` at each end (seisplotjs `taper`).
4. If the segment's rate is above `sampling_rate`: Butterworth low-pass at `corner_hz`,
   `order` poles, applied forward then backward for zero phase (seisplotjs
   `createButterworth` + `filterInPlace`, run on the reversed array for the second pass).
5. Resample to `sampling_rate` with the existing `resample()`.
6. Butterworth band-pass `low_hz`–`high_hz`, `order` poles, one forward pass (causal).
7. Cut windows of `window_duration` seconds that start on whole multiples of
   `window_duration` in UTC (minute boundaries for 60 s windows), the first at or after the
   segment's start. Skip a window that starts within `edge_seconds` of the segment's start or
   ends within `edge_seconds` of its end.
8. Z-score each window, as today.

Each window's time is its segment's `startTime` plus its sample offset, so times after a gap are
correct, and event ids (`${windowStart}_${eventType}`) are stable across runs.

With `preprocessing: "none"`, steps 1–4 and 6 are skipped but segments are still handled
separately and windows still never straddle a gap (my call: the gap fix is right for any model,
and only the retired `compact-v1` and `compact-v2` use `"none"`, and they no longer run in
the tile).

seisplotjs's `taper` takes a fraction of the segment's length rather than seconds, so the
runner converts `taper_seconds` per segment. The chain runs in Float32Array (seisplotjs's
filters work on it); the prototype ran in float64, so the CLI check below confirms the
results still hold.

(Revised) As built in #3136, steps 1–7 are `prepareSegment` and `cutWindows` in
`shared/seismic/models/signal-preparation.ts`, and two steps differ from the list above:

- **Steps 2 and 3 don't use seisplotjs.** Its `removeTrend` and `rMean` keep the input's array
  type, and station data arrives as integers, so their results are truncated to whole counts.
  Detrend and a half-Hann taper are written in CLUE instead, on float arrays. The Butterworth
  filters are still seisplotjs's, checked against scipy.
- **Step 5 doesn't use the existing `resample()`.** Its interpolation spreads the output from
  the first input sample to the last, so from 50 to 100 Hz the output runs up to 10 ms late,
  and it loses more of the 10–20 Hz band in the middle of a segment than near its ends (about
  5% more at 10 Hz and 19% more at 20 Hz). The chain uses a new `resampleToRate`, which keeps
  each output sample at its true time. `resample()` is unchanged, since `compact-v2` still
  runs through it.

Still open, from the review of #3136, and not yet checked against the prototype by the
builder:

- The prototype's "CLUE's resampling" runs are reported to interpolate on the exact grid, as
  `resampleToRate` does, and not as `resample()` does. If so, the FIRE and PMR numbers under
  "What we measured" describe the chain as now built.
- The lab's training code is reported to call `scipy.signal.resample` with no window, while the
  prototype's "lab resampling" runs used ObsPy's resampling, which applies a Hann window by
  default. Without a window, FFT resampling passes 10–20 Hz at full strength. So the "lab
  resampling" row may not be what the model was trained on.

Days are processed separately, as today, so the windows at 00:00 and 23:59 UTC fall inside the
edge rule and are skipped each day: two minutes a day. (My call: this matches the lab's own
inference code; the prototype found keeping edge windows changed nothing in the results, so
Scott can reverse this cheaply if the daily two-minute hole matters.)

The work stays batched as it is today. The builder should time a 200 Hz day in the browser and
keep the tile responsive.

### 3. Thresholds (Revised)

`SeismicModelRunner`'s default and `DETECTION_THRESHOLD` in `seismic-coverage-processor.ts` are
replaced by the model's storage threshold: `metadata.storage_threshold`, else
`metadata.detection_threshold`, else 0.7. The runner emits, and the coverage processor stores,
every event at or above it.

The detection threshold is the model list entry's `detectionThreshold` if it has one, else
`metadata.detection_threshold`, else 0.7. An override below the storage threshold is raised to
it, since events under the floor were never stored. The detection threshold is applied where
events enter a tile's events table, to events from a run and to events loaded from the store
alike. It is applied in the browser rather than in the Firestore query, so no index or rule
changes.

A saved tile keeps the events it was saved with. A later change to the detection threshold
affects new runs only.

### 4. Model list, labels and retired models

The `wave-runner` `models` setting in `src/clue/app-config.json` becomes:

```json
"models": [
  { "label": "Compact Model v2a", "metadataUrl": "https://models-resources.concord.org/tiny-cnn-seismicML/models/v2/compact-v2a/metadata.json" },
  { "label": "Compact Model v2", "metadataUrl": "https://models-resources.concord.org/tiny-cnn-seismicML/models/v2/compact-v2/metadata.json", "retired": true },
  { "label": "Compact Model v1", "metadataUrl": "https://models-resources.concord.org/tiny-cnn-seismicML/models/v2/compact-v1/metadata.json", "retired": true }
]
```

(Revised) `ModelListEntry` also gains `detectionThreshold?: number`, which overrides the
metadata's `detection_threshold` for that unit (section 3). No entry sets it at first.

(Revised) The behavior in the rest of this section, and in section 6, is built by CLUE-867.
This story adds the `/v2/` addresses and the `retired` flags above.

`ModelListEntry` gains `retired?: boolean`. In the tile:

- A retired model appears in the dropdown only on a tile already using it. Once a student
  switches away, it is gone from that tile's list.
- On a retired model, Run is blocked and the status line says "This model has been replaced.
  Choose another model to run." Load Data still works, since it doesn't use the model.
- Switching models clears the events table, as it does today.
- A saved URL that is in no list at all (neither active nor retired) gets the same treatment,
  shown as "Unavailable model". (My call. Today the dropdown falls back to the first entry's
  name, which is wrong; the station dropdown already handles an orphaned saved station, and
  models follow that pattern.)
- `defaultModel` must not point at a retired entry; such a default is ignored.
- The events table's `modelLabel` column keeps coming from the list's label, so new rows say
  "Compact Model v2a".

`docs/unit-configuration.md` gets `models`, `defaultModel` and `retired` documented under
Wave Runner (today only `stations` and `defaultStation` are).

### 5. Saved v1 addresses

When a Wave Runner tile's snapshot loads, a `selectedModelUrl` of the form
`https://models-resources.concord.org/tiny-cnn-seismicML/models/v1/<id>/metadata.json` is
rewritten to the same address with `/v2/`. Any other value, including
`placeholder:random-weights`, is left alone. The rewrite lives in one helper in
`shared/seismic/models/model-metadata.ts`, and the admin page applies it to its saved model
selection in `admin-persistence.ts` too (my call: otherwise its saved selection silently drops
`compact-v2`).

A tile that held `compact-v1` ends up pointing at `/v2/compact-v1/`, which is republished and
listed as retired, so it shows "Compact Model v1". Students used the tile in that period, so
Scott chose to keep those tiles' model name. A tile that held `standard-v1` shows "Unavailable
model"; that model was never deployed, so such a tile could never run.

### 6. Seismic admin page

The admin page reads the same model list. It keeps showing coverage for retired models, so
`compact-v2`'s existing coverage stays visible, but its Update skips retired models with
"Skipping Compact Model v2: retired." Selecting a retired model for coverage display is
allowed.

### 7. What an old CLUE does with a v2 model

Old builds stay reachable after the release: offerings pinned to a `/version/` URL, and branch
builds not based on this work. An old CLUE opening a document saved by the new one:

- Shows the saved events and waveforms as saved. Load Data works.
- Shows its own first model entry's name ("Compact Model") in the dropdown, because it has no
  entry for the v2 address. The name is wrong next to `compact-v2a` events, and an old build
  can't be fixed.
- Keeps Run disabled, because the tile has an events table (`wave-runner-toolbar.tsx`).
- If the student changes the date or station, the table is cleared and Run is enabled; Run
  then refuses the v2 metadata with "Unsupported model schema …". It never writes events for
  `compact-v2a`. This is the behavior the v2 format buys.
- If the student picks the old build's "Compact Model", it runs `compact-v2` from `/v1/` the
  old way and writes `compact-v2` events, as old builds do today. Those land under
  `compact-v2`'s id, so they never mix with `compact-v2a`'s.

### 8. Model files in the fork

In `concord-consortium/tiny-cnn-seismicML`:

1. Sync `main` with `upstream/main` (the fork is 81 commits behind and 15 ahead), following
   `FORK.md`.
2. Add `models/compact-v2a/` with v2 `metadata.json` (`id` `compact-v2a`, the preprocessing
   object above, `detection_threshold` 0.95, `storage_threshold` 0.7, other fields as deployed
   `compact-v2`), a copy of
   `compact-v2`'s `weights.json`, and a short README saying what it is and why it exists.
3. Rewrite `models/compact-v2/metadata.json` in the v2 format with `preprocessing: "none"` and
   no `detection_threshold`, matching the deployed v1 file field for field otherwise
   (`instrument_types` `["B"]` as deployed, not the lab's `["H"]`). (My call: editing the lab's
   file in place keeps the deploy script's one-folder-per-model layout; the lab doesn't change
   published model folders, so merge conflicts are unlikely.)
4. Rewrite `models/compact-v1/metadata.json` the same way: v2, `preprocessing: "none"`, no
   `detection_threshold`, otherwise as deployed. The fork's, the lab's and the deployed
   `compact-v1` files are identical today.
5. Note these in `FORK.md`'s list of what Concord owns.

### 9. Deploy scripts

- `scripts/seismic/deploy-model.sh` gets an option for the GitHub org/repo to fetch from, with
  `Denolle-Lab` as the default and the fork selectable. Its schema-version default becomes
  `v2`. It already validates against the checked-in schema, refuses to overwrite, and prints
  the commit it deployed.
- `scripts/seismic/deploy-model-schema.sh` runs the schema test at a path that no longer exists
  (`shared/seismic/seismic-model-schema.test.ts`; the test is in `shared/seismic/models/`), so
  it fails today. Fix the path, then use it to publish `v2`.

### 10. run-model-cli

`shared/seismic/models/run-model-cli.ts` hard-codes `compact-v1`'s v1 address. Replace that
with a metadata option that takes a URL or a local path, defaulting to `compact-v2a`'s v2
address, and use the metadata's thresholds: it prints every event at or above the storage
threshold with its score, and says which reach the detection threshold. A local path or the
fork's raw GitHub URL lets the model be checked before it is deployed. The CLI writes nothing
to the event store.

### 11. Docs

- `docs/seismic/models/deploy-model-for-clue.md`: v2 format and field reference, the repo
  option, the model table (`compact-v1`, `compact-v2`, `compact-v2a`), and the order below.
- `docs/seismic/ml-model-integration-design.md`: describe the preparation and gap handling as
  built, and v2 as the current format.
- `docs/unit-configuration.md`: section 4. CLUE-867 documents `models`, `defaultModel` and
  `retired`; this story adds `detectionThreshold`.

### 12. Tests

- A 10 Hz tone passes the chain; a 30 Hz tone is strongly reduced.
- A 70 Hz tone at 200 Hz (which would fold to 30 Hz when decimated) is removed by the
  anti-alias step.
- Two segments with a gap: window times follow each segment's start, no window straddles the
  gap, and windows near the edges and segments under the minimum are skipped.
- A day mixing 100 Hz and 200 Hz segments.
- Window alignment to minute boundaries, and stable event ids for the same input.
- The filters against a small set of reference values computed with scipy (builder chooses the
  fixture size).
- Metadata: v2 accepted, v1 refused, unknown or missing `preprocessing` keys refused, the
  threshold defaults, a storage threshold above the detection threshold refused.
- Thresholds: an event between the two is stored and not shown, from a run and from the store;
  a model list override changes what is shown; an override below the storage threshold is
  raised to it.
- The v1-to-v2 address rewrite, including values it must leave alone.
- Retired and unavailable models: hidden, shown when current, Run blocked, Load Data allowed;
  the admin Update skips retired models. (Revised: these tests are CLUE-867's.)
- The schema test compares the generated schema with `v2.json`.

Manual check before deploying `compact-v2a`: run the CLI with the fork's `compact-v2a`
metadata on the 38 known quakes and on a sample of days at FIRE, PMR and one other station.
Report the lowest known-quake score and false events per day next to the prototype's numbers
to Scott, who decides before anything is deployed. As agreed, the detection threshold stays
0.95 if all 38 score at least 0.95, and falls back to 0.9 if one drops below. (Revised) That
choice sets the default in `compact-v2a`'s metadata; it can still be overridden in the model
list after the deploy. The storage threshold is the value that can't change afterwards, so the
report also gives events per day at 0.7 for each station checked. The quake list and waveforms
stay outside the repo.

### 13. Order of work and release

1. Fork changes (section 8), pushed.
2. CLUE runner, metadata and CLI changes, verified with the CLI against the fork's files
   (no event-store writes) and reported to Scott (section 12).
3. Tile testing with a model whose metadata uses a throwaway id (for example
   `compact-v2a-dev`), so no events land under `compact-v2a`.
4. Code review of the PR, through approval. The runner is frozen from here.
5. Publish the v2 schema; deploy `compact-v1`, `compact-v2` and `compact-v2a` under `/v2/`
   from the fork.
6. A final check of the tile on the branch build against the real `compact-v2a`. This writes
   real events.
7. Merge. Before the release, use the admin page's Update to fill `compact-v2a` coverage for
   the stations and dates the curriculum uses, so students mostly download events rather than
   generate them.
8. Release CLUE.

If the runner's output has to change after step 5, the change ships with a new model id
(`compact-v2b`), deployed the same way, and `compact-v2a` is retired; its events are not
cleaned up. (My call: it matches "models are immutable" and needs no Firestore cleanup script.)
(Revised) A change to the detection threshold is not such a change: it is an override in the
model list. Lowering the storage threshold is, since days already covered hold no events below
the old one.

#### Pull requests (Revised)

The CLUE work in steps 2–4 lands as four pull requests, so that master is coherent after each
one and nothing a student sees changes before the last:

1. **Signal preparation as pure functions.** Detrend, taper, the anti-alias low-pass, the
   band-pass, the resampling change and cutting a segment into windows, with their tests
   (section 12). Nothing calls them yet.
2. **Runner, metadata v2 and thresholds, with the v1 path kept.** The runner prepares per
   segment for a model whose metadata has `preprocessing`. The v2 types, schema and load-time
   checks, the two thresholds, the CLI option (section 10) and the deploy script changes
   (section 9) land here. The loader accepts v1 and v2 for now, and a v1 model runs exactly as
   it does today: `compact-v2` is still the active model, and running it through the new
   windowing would put differently timed events under its existing id. This is the pull request
   the CLI check in step 2 runs against.
3. **Retired and unavailable models (CLUE-867).** Independent of the others, branched from
   master. No entry is marked retired yet.
4. **The switch.** The model list moves to the `/v2/` addresses with `compact-v2` and
   `compact-v1` retired, the v1-to-v2 address rewrite (section 5) goes in, and v1 support and
   the concatenating path come out. This is the pull request that steps 5–8 gate, and it needs
   3 merged first.

Pull request 2 overlaps the coverage processor changes in the pull request that replaces
results made before a day's data settled (#3135), so it starts from master after that merges.

The PR touches no Firebase functions, rules, indexes or migration scripts, so it needs no
Deploy timing callout. Its description should still state that the S3 steps (3) come before
the merge, because master's model list points at `/v2/` addresses.

The `/v1/` model files stay on S3, so old builds keep working as described in section 7. Scott
accepted that those builds can keep writing `compact-v2` events; deleting the files would
break Run in them.

## Left to the builder

- How the preparation code is split into functions, and where the per-segment loop sits
  relative to the existing batching.
- How the tile shows the blocked Run (disabled button, status text, or both), within the
  message above.
- Exact sample rounding for window alignment, as long as event ids are stable.
- Fixture size for the scipy reference values.
- Wording of the docs.
