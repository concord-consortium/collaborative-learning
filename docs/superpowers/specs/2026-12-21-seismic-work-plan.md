# Seismic ML work plan: what's left, in pieces you can estimate

For Leslie, Kirk and Teale. Written by Scott on 2026-12-21, the day before he leaves until January
4, so that the three of you can turn it into stories and decide the order without him.

## The short version

- The work splits into **ten packages**. Each has an end state, what already exists, the tasks
  that remain, what it depends on, and a rough estimate in developer-days.
- All of it comes to roughly **13–22 developer-days**: 11–18.5 for Kirk and 2–3.5 for Leslie's UI
  work, including finishing CLUE-446. The budget is about 25 developer-days: about 15 from the
  SeismicML project and about 10 from the Youth Quake project. The Youth Quake days are why this
  work is happening now: that money has to be spent in December, with the work finishing up in
  the first two weeks of January. The SeismicML days can be spent later.
- The packages are grouped into **four milestones**. Each milestone is useful on its own, so we
  can stop after any of them if the budget runs out. Leslie picks the order.
- **Fixing the filtering (CLUE-843) is the biggest single improvement:** all of Chris's quakes found,
  and fewer false events at most stations than today. Retraining (CLUE-444) builds on it.
- **First, an hour's discussion** among Teale, Kirk and Leslie, right away: corrections, event
  numbers, the edit actions, and who finishes CLUE-446.
- **Kirk's next ~4 seismic days (before Jan 4):** after that discussion, review and merge the
  read-only datasets PR, then start CLUE-843 (filtering), and take on the class labels PR once
  CLUE-446 merges. None of them needs Scott's input. Leslie's CLUE-850 (combined models) depends on CLUE-843, so it
  should come after it.
- **Leslie builds the editing UI,** and probably finishes CLUE-446 too, though she and Kirk may
  decide he takes it over. A section below sets out the interface between her work and
  Kirk's, who owns which files, and the order the PRs merge in.
- A handful of **decisions** (listed at the end) need Leslie, Chris, or Teale with Kirk and Leslie
  before the stories can be final. None of them blocks Kirk's first four days.

Estimates assume the code is generated from a design or plan, which takes hours. What's left is
mostly the developer's time to learn the code they're changing, review what was generated and test
it by hand, plus steps that take real time: deploys, filling coverage, code review. A package with
no design yet needs about half a day for one. Treat the estimates as ranges to argue with, not
commitments.

## What exists today

| Piece | Where | State |
|---|---|---|
| Read-only datasets in Table, Data Card, Graph | PR #3114 | Ready for review. Changes nothing until something sets `readOnly`. |
| Class-wide labels: Firestore store, rules, events dataset, Timeline refresh | PR #3113 (draft), doc `docs/seismic/class-labels.md` on that branch | Working, tested, with a few known issues listed in the PR. Not reviewed. |
| Editing class labels from the Timeline (delete, change type, notes, add by dragging) | PR #3115, a demo that is never to be merged | Shows two students editing together. Its operation layer (`class-event-edits.ts`) is meant to be reused. The editing UI is throwaway. |
| Leslie's event creation UI (CLUE-446) | PR #3116 | In code review. Saves student events straight into the document's events table, not to the class store. |
| Design for class labels and trained models | `docs/superpowers/specs/2026-12-18-clue-838-seismic-class-events-design.md` on the `CLUE-838-seismic-student-retraining` branch | Written. The plan the branch was built from is in `docs/superpowers/plans/` there. |
| Filtering design (CLUE-843) | `docs/superpowers/specs/2026-12-18-clue-843-seismic-filtering-design.md` on the `CLUE-843-filter-seismic-data` branch | Written, no code yet. |
| Filtering and retraining experiments (CLUE-838, CLUE-843) | `experiments/clue-filtering-and-retraining/` on the `clue-retraining-experiments` branch of our fork, `concord-consortium/tiny-cnn-seismicML`, with a README | Done. Results in WP2 and WP9. The retraining runs need repeating; see WP9. |

## First: an hour's discussion

Teale with Kirk and Leslie, right away, before any other work goes on. Nothing has to be finished
first, and WP5 and WP6 both build on what it settles.

- **Corrections (D1):** store them as positive labels, and decide what "delete" and "correct the
  type" mean to a student on a model event.
- **Event numbers (D11).** Today an event's number comes from its place in time order, so adding
  an event renumbers every event after it, and a class has nothing stable to call an event by in a
  discussion. Scott raised this in #seismic-ml-dev on Dec 18 with no conclusion. Letting the
  numbers change is an acceptable answer, as long as it's a decision.
- **The edit actions:** check "The edit actions" below against the demo in #3115 and agree any
  changes before Leslie builds on them.
- **Who finishes CLUE-446 (D10):** Leslie and Kirk.

## The work packages

### WP1. Read-only datasets: merge PR #3114

- **End state:** a `DataSet` can be marked read-only, and Table, Data Card and Graph then don't let
  students change it (no cell edits, no new rows or columns, no sort, no dragging points).
  Attributes can be hidden.
- **Remaining tasks:** code review; check whether CODAP's attribute-level locking covers any of
  this, so we don't end up with two kinds of locking (Kirk's question from the meeting; attribute
  locks alone wouldn't stop adding rows, but they may share code); fixes; merge.
- **Depends on:** nothing. Generally useful outside seismic.
- **Estimate:** 0.5 day including review fixes.
- **Who:** Kirk. He knows the dataset code best.

### WP2. Models work as trained: CLUE-843

- **Why:** CLUE feeds the model unfiltered data, while the lab's models were trained on data
  filtered to 2–20 Hz. With the filtering fixed, `compact-v2` finds all 38 of Chris's quakes
  (33 today) and nearly twice as many real catalog quakes. Every later model, including Traffic and
  any model we train, needs this too.
- **End state:** the Wave Runner prepares data the way the lab does (detrend, taper, anti-alias,
  resample, 2–20 Hz band-pass, one window sequence per unbroken stretch of data so gaps don't
  shift the times). The settings come from a v2 model metadata format. A new model id,
  `compact-v2a`, replaces `compact-v2` in the unit list, and old tiles keep working.
- **Remaining tasks:** all of them. The design's "Order of work" section lists them: fork changes,
  the v2 metadata and schema, the runner, the threshold from metadata, retired models in the model
  menu, rewriting saved v1 model addresses, deploy scripts, the CLI, docs, tests, checking against
  the 38 quakes, deploying, then filling coverage with the admin page.
- **Depends on:** nothing.
- **Estimate:** 1.5–2.5 days, which fits the story's 2 points. Generating the code from the design
  takes hours. The rest is learning the runner and metadata code, reviewing the result, syncing the
  fork with the lab's repo, checking the 38 quakes, the S3 deploys (models there can't be replaced,
  so they need care) and filling coverage.
- **Who:** Kirk. The design is detailed enough to work from without Scott. Where the design says
  "report to Scott", the rule is already agreed: threshold 0.95 if all 38 quakes score at least
  0.95, otherwise 0.9. Kirk can apply it.
- **False events per day** (threshold 0.7 today, 0.95 with filtering; from the CLUE-843 design):

  | | Fire Island | Palmer | Other seven stations |
  |---|---|---|---|
  | CLUE today | 0.1 | 0.7 | up to 8.2 (South Anchorage, K213) |
  | With filtering | 2.4 | 3.7 | 0.09 on average, 0.57 at worst |

  Fire Island and Palmer go up a little; everywhere else goes down. The design resamples the
  way CLUE does, not with the lab's FFT method, which caused most of the false events at those
  two 50 Hz stations.

### WP3. A standard benchmark for models and data preparation (new story)

- **Why:** every change to a model or to how CLUE prepares data (WP2's filtering, WP7's Traffic
  model, WP9's tuning, WP10's class models) needs the same question answered: does it still find
  the known quakes, and how many false events does it give at each station? Today the answer
  comes from one-off scripts in the experiments folder, which use the lab's Python preparation
  rather than CLUE's, or from the manual check in the CLUE-843 design.
- **End state:** one command in the CLUE repo, for example
  `npm run seismic:benchmark -- --metadata <url or local path>`, runs a model through CLUE's own
  runner (the same code the Wave Runner uses) and reports:
  - Chris's known quakes found, and the lowest score among them;
  - USGS catalog quakes found at our stations;
  - false events per day for each station.
  
  The cases are checked in: a JSON file of the known quakes and "nothing" minutes from Chris's
  sheet (CLUE-482), the catalog quake/station pairs, and the station-days used for false events,
  taken from the experiments' `events.json`, `quakes.json` and `days.json`. The sheet isn't
  fetched at run time. The waveforms are fetched through our seismic data proxy, as the Wave
  Runner does, and cached locally outside git. Results for the deployed models are checked in too,
  so a run shows what changed. It doesn't run on every build; it is run by hand when working on
  models or anything that could change their output.
- **Remaining tasks:**
  1. The case file, from the experiments' lists and Chris's sheet, with a note on how it was made
     and how to add cases. A few hours.
  2. The benchmark script, built on `run-model-cli.ts` once WP2 lets it take any metadata. A few
     hours.
  3. Run it for `compact-v2` and `compact-v2a` and check in the results. The first full run is
     mostly waiting on downloads.
  4. A short how-to in `docs/seismic/`.
- **Depends on:** WP2's CLI change (the metadata option). WP2's manual check before deploying
  `compact-v2a` can be this benchmark's first run if it is ready by then.
- **Estimate:** 1–1.5 days.
- **Who:** Kirk, with WP2, since he'll use it for WP2's check and for WP9.

### WP4. Students add events: finish and merge CLUE-446 (PR #3116)

- **End state:** students mark an event on the Timeline and pick its type (Earthquake, Noise,
  Traffic, Train, Aircraft, Unknown). For now the event is saved as a row in the document's events
  table, marked as the student's; WP5 later sends it to the class store instead.
- **Remaining tasks:**
  1. Finish code review and merge as it is (D4). Teale reviews.
  2. Check that the pending event window follows time, not pixels, when zooming (Scott saw it stay
     put during the meeting).
- **Depends on:** nothing.
- **Estimate:** 0.5–1 day for review fixes and the zoom check.
- **Who:** Leslie or Kirk, for the two of them to decide (D10). Leslie keeping it is probably
  best, since it is mostly UI and she knows the PR. Kirk taking it over would put it on his time,
  but he would resolve the conflicts with #3113 in WP5 either way.

### WP5. Class labels, mergeable: PR #3113

- **End state:** what students say about events ("this is an earthquake", "this isn't") is stored
  once per class in Firestore. Every student's Timeline and tables show it live. The events dataset
  in documents is read-only and kept up to date by the Timeline. The Timeline model has one action
  per kind of edit, which Leslie's UI calls (see "Working alongside Leslie's UI work").
- **Remaining tasks:**
  1. Rebase onto master after CLUE-446 (#3116) merges, and resolve the conflicts in the Timeline
     and Wave Runner models. Both PRs change `timeline-content.ts`, `timeline-tile.tsx`,
     `timeline-types.ts` and `wave-runner-content.ts`, and both make the Wave Runner count only
     model rows. 0.5 day.
  2. Store corrections as positive labels instead of "isNot", as settled in the first discussion
     (D1): change the label model, rules and Timeline hiding rule. A few hours plus review.
  3. Apply the event numbering decided in the first discussion (D11), then fix the Event Number
     formula's recalculation, which lands on the undo stack after a background refresh (two
     options in the PR). If the numbers become stable, they may no longer come from a formula, and
     the fix may change or go away. A few hours, more if the numbering changes.
  4. Build the edit actions described under "The edit actions" from the demo in #3115, without
     the demo bar: `class-event-edits.ts`, which turns one edit into label writes, and the
     Timeline model's actions and status. A few hours.
  5. Switch CLUE-446's Save Event from adding a row to the document's table to calling the add
     action. A few hours.
  6. Review, fixes, deploy the rules and index before the client release.

  No unit setting is needed to keep the events table editable: students don't rely on editing it
  (D3).
- **Depends on:** WP1 and WP4.
- **Estimate:** 1.5–2.5 days, mostly reviewing a large PR (about 2,700 lines).
- **Who:** Kirk, as soon as WP4 merges. The design doc, the PR description and the demo
  (#3115), which Scott walked through in the meeting, should be enough to work from. The one choice
  with lasting effects is the Event Number fix in task 3: whatever is recorded in history from it
  is stored in student documents, so pick the fix before #3113 releases, not after.

### WP6. Students remove and correct class events: CLUE-841, plus a new story (Leslie)

- **End state:** students remove events (CLUE-841) and correct an event's type (new story) on the
  Timeline, alongside adding them (WP4). The UI calls the Timeline model's edit actions from WP5,
  which write to the class store and report "saving" and conflicts ("Sam changed this event").
- **Remaining tasks:**
  1. **CLUE-841 (delete):** select an event, the trash can, the confirmation dialog. It calls the
     delete action, which writes a correction (see D1) or soft-deletes a student label. Its
     "Deletions can be undone" criterion conflicts with the design (see D2).
  2. **New story: correct an event's type** ("this is actually traffic"), and maybe notes. It calls
     the change-type action.
  3. Saving and conflict messages styled to fit the tile, from the action's status.
- **Depends on:** the first discussion for the design, and WP5's edit actions to merge. The UI
  parts can be built before WP5 merges (see below).
- **Estimate:** 1.5–2.5 days of development, including testing with two browsers side by side.
  Not counted in Kirk's time.
- **Who:** Leslie designs and builds it. Teale reviews her PRs, since he knows the Timeline code;
  that keeps the reviews off Kirk's time.

### WP7. Combined models, earthquake + traffic: CLUE-850

- **End state:** the model menu can list an entry made of several models. Run runs them one after
  another ("Earthquake model: Processing day 3", then "Traffic model: Processing day 1"), and all
  their events go into the one events dataset, each row labeled with its model. The Timeline
  already orders events by time and colors them by type, so it needs no change to show them.
- **Remaining tasks:**
  1. A short design or plan first, since the story has none yet. 0.5 day.
  2. A list entry shape for a combined model, e.g. `{ "label": "Earthquake + Traffic",
     "models": [ "<metadataUrl>", "<metadataUrl>" ] }`, and docs for it in
     `docs/unit-configuration.md`.
  3. The run loop, the per-model status messages, the counts, and "Run complete" only at the end.
     The event cache in Firestore is per model id, so each model's cached days are reused.
  4. Deploy a Traffic model (`compact-v6` or `standard-v5`, Noise/Traffic) in the v2 format, and
     fill its coverage with the admin page.
  5. Check how two overlapping events from different models look on the Timeline (Teale's
     question). The event labels already pile up when events are close; that may need a small fix.
  6. CLUE-850's last criterion: retire or repurpose the disabled Clear & Reset button.
- **Depends on:** WP2. The Traffic models were trained on filtered data, so they only work once
  CLUE filters.
- **Which combinations can actually ship:** only **Earthquake + Traffic** today. The lab's Train
  and Aircraft models are not usable. The lab's open issue #25 explains why: the aircraft training
  data was filtered differently from the rest, and the train and aircraft data each come from a
  single site, so the models learn the site rather than the source. "Earthquake + Noise" doesn't
  apply, because noise is what every model reports when it finds nothing. See D5.
- **Estimate:** 1.5–2.5 days: the design, review, deploying the Traffic model and filling its
  coverage. Leslie's estimate is 5 points.
- **Who:** Kirk (already assigned), after WP2.

### WP8. One model that finds several types: CLUE-733

- **End state:** the `compact-v3` model (Noise/Traffic/Earthquake) is on the menu, which shows that
  one model can produce several event types. CLUE supports this, but no multi-class model has ever
  been added.
- **Remaining tasks:** deploy it in the v2 format, add it to the list, and check the runner's
  multi-class path and the Timeline with real output.
- **Depends on:** WP2.
- **Estimate:** 0.5 day.
- **Recommendation:** low priority. WP7 should give students better results, since each two-class
  model makes only one decision, though nobody has measured `compact-v3` against it. It is cheap
  to do alongside WP7 if wanted.

### WP9. A better earthquake model for our stations: CLUE-444

- **End state:** a new earthquake model, fine-tuned from `compact-v2` on data from our nine
  Anchorage stations, with fewer false events than WP2 gives and no lost quakes.
  It is deployed under a new id and replaces `compact-v2a` in the unit list. The scripts that made
  it are in our fork of the lab repo, so it can be rebuilt.
- **What the experiment found** (5 repeats, tested on days not used in training). **These runs
  resampled with the lab's FFT method**, which WP2 doesn't use, so they start from far more false
  events at Fire Island and Palmer than WP2 leaves (2.4 and 3.7 a day). How much fine-tuning adds
  on top of WP2 is not known yet:

  | | False/day Fire Island | False/day Palmer | False/day other 7 | Chris's 38 found |
  |---|---|---|---|---|
  | `compact-v2`, FFT resampling, threshold 0.7 | 18.8 | 29.4 | 0.3 | 38 |
  | `compact-v2`, FFT resampling, threshold 0.99 | 6.0 | 4.2 | 0.05 | 36 |
  | Fine-tuned, FFT resampling, threshold 0.7 | 2.7 | 2.3 | 0.07 | 38 |
  | For comparison: WP2, threshold 0.95 | 2.4 | 3.7 | 0.09 | 38 |

  The fine-tuning mixes four things: the lab's original training data, so the model doesn't
  forget; minutes at Fire Island and Palmer that the model flagged but that have no quake in the
  USGS catalog, labeled noise; recent catalog quakes at our stations, labeled earthquake; and an
  "anchor" term that keeps the other answers close to the original model's. Training takes about
  30 seconds a model on Scott's laptop.
- **The catch to work on:** at the other seven stations the fine-tuned model found fewer of the
  small catalog quakes (37% instead of 46%). Most of those are too small for students to notice,
  but it needs a look before the model ships.
- **Remaining tasks:**
  1. Rerun the fine-tuning (`step9.py`) with CLUE's resampling (`clue_chain()` in
     `code/clue-comparison/variants.py`). If it no longer beats WP2 by much, stop here and tell
     Leslie and Chris (see D6). 0.5 day.
  2. Get comfortable with the scripts and the lab's training code. Claude is good at driving this,
     but the person directing it needs to understand what it is doing. 0.5–1 day.
  3. Judge candidates with WP3's benchmark, exporting each one to TF.js and running it through
     CLUE's runner, so the numbers are what students would get. Chris's sheet marks a few minutes
     as "nothing" where the catalog has a small quake, so the catalog should be the referee.
  4. Tune: the mix, the threshold, and the network size (the lab also has "standard" models, which
     are bigger). Timebox this. 1–2 days: runs take minutes, but judging them takes longer.
  5. Export in the v2 format, deploy, fill coverage. 0.5–1 day.
- **Depends on:** WP2 to ship the model, and WP3 to judge it; not to start, since the Python side
  already filters.
- **Estimate:** 3–4 days, timeboxed, or 1 day if the rerun says to stop. Experiments shrink less
  than code does, because most of the time goes into judging results.
- **Who:** Kirk (already assigned). This is also how someone besides Scott learns the training
  process, which WP10 needs.

### WP10. A model trained on a class's labels

- **End state:** a teacher asks (through Chris) for a model trained on their class's labels. A
  developer runs one script, and a few days later the class sees a new model in the Wave Runner's
  menu, already run over the stations and dates they use. Other classes don't see it.
- **Remaining tasks:**
  1. **Training script, in the fork.** Reads the dataset's live labels from Firestore with the
     service account, saves a snapshot of them next to the model, downloads the waveforms around
     each label, fine-tunes the WP9 model with the WP9 recipe plus the labels, and exports and
     deploys a model whose id names the dataset. 1 day, mostly running it end to end on a test
     dataset.
  2. **Who sees it.** The script also writes a record of the model (`seismicModels/{id}`, with the
     dataset it came from). The Wave Runner's menu adds the trained models whose dataset is the
     class's dataset. Rules let only that dataset's classes read the record. 0.5–1 day, with rules
     tests.
  3. **Teachers sharing a dataset** (the two Anchorage teachers). A class record whose active
     dataset someone sets by hand in the Firebase console, the way teacher networks are set up
     today. WP5 currently always uses the class's default dataset. 0.5 day.
  4. **Running it over the data.** Chris runs the admin page's Update for the new model. The admin
     page reads the unit's model list, so it needs to see trained models too. A few hours.
  5. A short how-to for the developer and for Chris. A few hours.
- **Depends on:** WP5 (labels exist), WP9 (the recipe and someone who knows it), WP2.
- **Estimate:** 3–4 days.
- **Not included:** training in the browser, an admin UI for teachers, choosing models per
  class. The design covers those as later steps.
- **Evidence it is worth it:** in the experiment, 20 student-style corrections at one station cut
  its false events by about 80%, even with 20% of the corrections wrong. A control with no
  corrections didn't improve. Those runs used the FFT resampling too (see WP9), so WP9's rerun
  should repeat this one as well. Whether real students pick useful events is the research question.

## Working alongside Leslie's UI work

Leslie builds the editing UI (WP6) while Kirk does the rest. These rules keep the two from
blocking each other or editing the same code at the same time.

**One seam: the Timeline model's edit actions.** The UI never writes to Firestore or to the
events dataset itself. It calls one action per edit and shows the status the action reports. The
interface is below. WP5 builds it from the demo in #3115, so Leslie can code against it now.

### The edit actions

On the Timeline's content model (`TimelineContentModel`). `TimelineEvent` is the type the Timeline
already draws from; `window` is `{ windowStart: number; windowEnd: number }` in ms since the epoch.

```ts
// Views
canEditClassEvents: boolean        // false: hide or disable the editing controls
classEditStatus: ClassEditStatus   // what the last edit is doing; observable
classEventTypes: string[]          // the types to offer in a type picker

// Actions. Each returns a Promise that resolves once the write is done or has failed; the
// status says which. While the status is "saving", further edits are ignored.
addClassEvent(window, eventType: string): Promise<void>
deleteClassEvent(event: TimelineEvent): Promise<void>
changeClassEventType(event: TimelineEvent, eventType: string): Promise<void>
moveClassEvent(event: TimelineEvent, window): Promise<void>
setClassEventNotes(event: TimelineEvent, notes: string): Promise<void>

type ClassEditStatus =
  | { state: "idle" }
  | { state: "saving" }
  | { state: "saved" }
  | { state: "conflict"; reason: "changed" | "deleted"; by: string | null }
  | { state: "error"; message: string };

describeEditStatus(status: ClassEditStatus): string   // plain text, e.g. "Changed by someone else"
```

What the UI can count on:

- **Saving lasts until the change shows.** An edit stays "saving" until the Timeline's events show
  it, or for 15 seconds at most. Disable the editing controls while it does; a second edit made
  from the old copy would conflict with the student's own write.
- **The edited event stays selected.** Once saved, the Timeline selects the event that now stands
  for the one edited (a correction on a model event shows up as a new event). The UI doesn't need
  to track ids.
- **No-op edits write nothing.** Changing an event to its own type, or notes to the same text,
  leaves the status "idle".
- **Conflicts name who.** `by` is a user id for now. Mapping it to a name is UI work if wanted.
- **What delete means is hidden from the UI.** On a student's event it removes the event. On a
  model event it records a correction, and the model event stops being drawn. How a correction is
  stored (D1) doesn't change this interface.
- **Edits are not undoable** (D2). They are shared with the class, so they stay out of the
  student's undo stack.
- **Where editing is off.** `canEditClassEvents` is false in read-only views, teacher views,
  history and group documents, and for Timelines whose events don't come from a Wave Runner run
  (authored or demo data). What CLUE-446's Add Event does in that last case today, adding a local
  row, is WP5's call to keep or drop.

How it differs from the demo, as WP5 will build it:

- In the demo the UI passes in the Firestore context and a function from `class-event-edits.ts`
  (`content.runClassEventEdit(ctx, t => deleteClassEvent(t, record))`). Here the Timeline model
  keeps the context, which the tile already gets, so the UI passes only the event and the new
  values.
- The demo offers Earthquake, Manmade and Unknown. `classEventTypes` should come from the same list
  as CLUE-446's type picker.

For tests, Leslie can stub these on a content model, or mock them with `jest.spyOn`, and set
`classEditStatus` to each state to check what the UI shows.

### Who owns which files

| Area | Owner | Files |
|---|---|---|
| Timeline UI: toolbar, overlays, plot, dialogs, styles | Leslie | `src/plugins/timeline/components/`, `timeline-toolbar.tsx`, `timeline-event-styles.tsx`, `*.scss` |
| Timeline and events models, label service, rules | Kirk | `timeline-content.ts`, `timeline-types.ts`, `src/plugins/shared-seismogram/`, `src/models/stores/seismic/`, `firestore.rules` |
| Wave Runner and the model runner (WP2, WP7) | Kirk | `src/plugins/wave-runner/`, `shared/seismic/models/` |

If one of them needs a change in the other's area, they ask the owner rather than making it in
their own PR. CLUE-850's "retire or repurpose the Clear & Reset button" lands in the Wave Runner
toolbar, so Kirk does it.

### Merge order

1. #3114, read-only datasets (Kirk reviews).
2. #3116, CLUE-446 as it is (WP4; Teale reviews). It is closer to done, and merging it first
   means the conflicts in the shared model files are resolved once, by Kirk, in WP5, instead of in
   #3116.
3. #3113, class labels with the edit actions (WP5), which also switches Save Event to the add
   action.
4. Leslie's CLUE-841 and the correct-type story, on top of it.

### Before WP5 merges

WP5 can merge a few days after WP4 does, depending on Kirk's other work. Until then, Leslie
can design CLUE-841 and the correct-type story and build their UI against the actions in "The edit
actions", with the actions faked in tests. Her branch picks up the real actions once WP5 is on
master.

## Milestones: where it is safe to stop

Each milestone gives the project something it can use, even if nothing after it is built.

| Milestone | Packages | Gets the project | Days |
|---|---|---|---|
| **M1. Models that work as trained** | WP2 + WP3 | All of Chris's quakes found, few false events at most stations. Answers "are Marine's models broken?" | 2.5–4 |
| **M2. Students label events as a class** | WP1 + WP4 + WP5 + WP6 | Students add, remove and correct events together. Chris has said the labeling alone is valuable, even without retraining. | 2–3 for Kirk, 2–3.5 for Leslie (WP4 moves to Kirk if he takes it over) |
| **M3. More than earthquakes** | WP7 (+ WP8) | Students see traffic events next to earthquakes. | 2–3 |
| **M4. A class's own model** | WP9 + WP10 | A better base model, then students see what their labels did to it. As Scott understands it, this is why Amy moved the Youth Quake money here. | 4–8 |

Rules for stopping:

- Don't start WP10 until M2 is merged and WP9 has produced a deployed model. Both its inputs come
  from them.
- If WP9's rerun shows fine-tuning doesn't help on properly prepared data, report that and
  reconsider WP10, which uses the same recipe. WP2 stands on its own either way.
- M3 is independent of M2 and M4 and can move earlier or later freely.

Scott's suggested order is M1, M2, then M4 or M3, whichever the project leaders value more.
M1 comes first because it is the most certain, it needs Scott least, and everything after it
assumes models that work. With about 25 days of budget, the money covers all four milestones.
Only the Youth Quake days have a deadline: about 10 developer-days to spend between now and
mid-January, a window of about three weeks. The SeismicML days can be spent later. M1 and M2
together come to about 6.5–10.5 days (Kirk's and Leslie's), so they roughly use up the Youth
Quake days, and M3 and M4 can follow on SeismicML days after mid-January. The risk in the window
is spending the Youth Quake days too slowly, not running out. Writing code is unlikely to be what
slows things down. Review time, Leslie's UI design for WP6, and the deploy and coverage steps are.

## The next two weeks

**Kirk, before Jan 4 (about 4 seismic days):**

1. The first discussion, with Teale and Leslie (see "First: an hour's discussion"). Right away.
2. WP1: review and merge #3114. Half a day.
3. WP2: turn the CLUE-843 design into a plan and build it, in the order its "Order of work"
   section gives. 1.5–2.5 days. The deploy and the final checks can wait for Scott if needed.
4. WP3, the benchmark, once WP2's CLI change is in, ideally in time to be WP2's check before
   `compact-v2a` is deployed. 1–1.5 days.
5. WP5, once WP4 merges.
6. With the time left: write the short design for WP7 (CLUE-850) and start it once WP2's models
   are deployed. If WP2 is stuck on something only Scott knows, do WP9's first two steps instead
   (the rerun and learning the scripts), which need no CLUE code.

**Teale:** review #3116 now and Leslie's later UI PRs, since he knows the Timeline code, and lead
the first discussion.

**Leslie:** finish and merge CLUE-446 (WP4), unless Kirk takes it over, then design CLUE-841 and
the correct-type story and build their UI against the edit actions (see "The edit actions").
Reassign CLUE-843 to Kirk if you agree with this order.

**Scott, after Jan 4:** answer whatever questions are left, and walk Kirk through WP9's scripts.

## Decisions needed

| # | Question | Who | Scott's recommendation | What it changes |
|---|---|---|---|---|
| D1 | When a student says "that's not an earthquake", store it as a positive label ("this is noise", or "this is traffic") instead of "isNot earthquake"? | Teale, with Kirk and Leslie | Yes. It is clearer for training, and changing the type becomes one label instead of two. Teale raised it and Scott agrees; Chris already agreed to the "noise" approach, so he needn't be in it. What's left is a UI that fits it: what "delete" on a model event means to a student ("this is nothing"?), and how it differs from correcting the type. Settled in the first discussion. | WP5 task 2, wording in WP6 |
| D2 | CLUE-841 says deletions can be undone during the session. Class edits are shared, so undoing one student's delete would also change everyone else's view. Drop that criterion? | Leslie | Drop it; keep the confirmation dialog. A "restore" can come later. | WP6 |
| D3 | Do students edit the events table in the current curriculum? After WP5, it is read-only. | Chris | **Decided:** it can be read-only. The current students are done for now, and Chris says they don't really use the table. | WP5 needs no unit setting |
| D4 | Merge CLUE-446 (#3116) as it is, or only once it writes to the class store? | Leslie | Merge it as it is, first. The current students are done for now, so few documents will get student rows in the events table before WP5 switches Save Event to the class store, and the shared model files then conflict only once. | Merge order |
| D5 | Cut CLUE-850's list to "Earthquake" and "Earthquake + Traffic" for now? | Leslie | Yes. Train and Aircraft wait for the lab (issue #25) or for our own training after WP9. | WP7 |
| D6 | Is WP9 still worth doing once WP2 is in? | Leslie, Chris | Decide after its half-day rerun. WP10 needs the same recipe, so if fine-tuning still helps, WP9 is the cheapest way to build it. | WP9, WP10 |
| D7 | What counts as good enough for WP9? | Chris | All 38 found, and no station above about 2 false events a day. | WP9's end |
| D8 | Who trains class models, and how long can a teacher wait? | Leslie, Chris | A developer trains; Chris runs the admin Update; a few days' turnaround. | WP10 |
| D9 | Which teachers share one dataset? | Chris | The two Anchorage teachers, set by hand. | WP10 task 3 |
| D10 | Who finishes CLUE-446 (#3116): Leslie, or Kirk taking it over? | Leslie, Kirk | Probably Leslie, since it is mostly UI and she knows the PR. | WP4, and Kirk's days |
| D11 | Should event numbers stay fixed once an event has one? Today adding an event renumbers every later event, so students can't refer to an event by number in a discussion. | Kirk, Leslie, Teale, in the first discussion | No recommendation. Letting them change is fine if all three agree to it; otherwise the numbering needs a design. | WP5 task 3 |
