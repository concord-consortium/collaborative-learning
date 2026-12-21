# Seismic class events and retrained models: design

CLUE-838 (spike), overlapping CLUE-444. Written 2026-12-18.

## Why

Students looking at seismic data in CLUE see the events a machine learning model found. They
often know better: a "quake" that is a truck going past, a small earthquake the model missed. We
want their corrections to count. A teacher should be able to retrain a model on what their class
has labeled, and the class should then be able to run that model and compare it with the
original.

Today the corrections have nowhere to go. A model run puts its events into a `SharedDataSet`
inside the student's document, and a linked table can edit them there, but nothing leaves the
document and nothing is shared with the rest of the class.

This design adds a class-wide store of human labels, outside documents, that every student in a
class edits together, and the teacher-side pieces to manage those stores and choose which
models a class sees.

## Goals

- Students in a class edit one shared set of events. An edit one student makes shows up for the
  others while they work.
- What students record is a judgment about the data, not about one model: "this is an
  earthquake" or "this isn't an earthquake". The same labels can be combined with any model's
  events, and can be used to train new models.
- Each label records who labeled it, who added it, who deleted it, and when.
- A teacher creates a **dataset** (a store of labels), can share it with other teachers, and
  chooses which dataset is active for each of their classes.
- A teacher chooses which models each class can run, from the public models and the models
  trained from their datasets.
- A model trained from a dataset gets a new model id and keeps a copy of the labels it was
  trained on.
- The design leaves room for training in the browser later, for live presence ("Sam is editing
  this event"), and for editing class events in tiles other than the Timeline.

## Non-goals for the first version

- Training from inside CLUE or the admin page. A teacher asks someone on the project, outside
  the software, to train a model on a dataset. A developer runs the training script.
- Editing class events anywhere but the Timeline. Tables, data cards and graphs made from the
  events show them read-only.
- Events a student keeps for themselves before sharing them with the class.
- Presence or locking while someone edits an event.
- Class events in group documents, which several people edit at once. Seismic tiles there show
  their copy without refreshing it, and the Timeline doesn't edit class events. When this is
  supported it should follow the pattern planned for DataFlow: one open instance of the document
  is the "owner" that does the work (for DataFlow, runs the program; here, keeps the read-only
  copy in step), and ownership moves as people open and close the document.
- A UI for sharing datasets between teachers.
- A general-purpose remote dataset that any tile can read and write. That is the long-term
  shape (see Approaches), not this version.
- Live class events in views other than the owner's editable document. Teacher views, history,
  published copies and a student's own read-only view on the left show the copy saved in the
  document.

## Anti-goals

- A student's undo must never change class data, or roll back their copy of it.
- Two students' edits must never silently overwrite each other. The second one is told.
- Students and teachers must not see datasets or models that aren't theirs. This is about
  confusion and clutter, not secrecy: model files stay public, and lists are filtered.

## Constraints

- Firebase 8 client, Firestore, existing security rules patterns
  ([firestore.rules](../../../firestore.rules)): token claims `class_hash`, `platform_user_id`,
  `user_type`; `teacherIsInClass` reads `authed/{portal}/classes/{classHash}.teachers`, a record
  CLUE writes when a teacher launches it for that class.
- There is no admin role in the rules today.
- The seismic admin page (`src/seismic-admin/`) signs in to Firebase anonymously
  ([admin-firebase.ts](../../../src/seismic-admin/utils/admin-firebase.ts)). It uses portal OAuth
  only to get a token-service JWT.
- Models are trained in PyTorch in the
  [tiny-cnn-seismicML](https://github.com/concord-consortium/tiny-cnn-seismicML) repo, exported to
  `metadata.json` + `weights.json`, and deployed to S3 by a script in that repo
  ([ml-model-integration-design.md](../../seismic/ml-model-integration-design.md)).
- The model event database
  ([event-database-design.md](../../seismic/event-database-design.md)) is global, keyed by
  station, channel and model id, with deterministic ids so re-runs overwrite each other. Human
  labels can't live there.
- Tables, data cards and graphs find their data with `isSharedDataSet` and read it through
  `sharedModel.dataSet`, using the whole MST `DataSet` interface
  ([shared-data-utils.ts](../../../src/models/shared/shared-data-utils.ts),
  [table-content.ts](../../../src/models/tiles/table/table-content.ts)).

## Approaches

### Where class data lives and how access is checked

1. **Firestore, read and written directly by CLUE and the admin page, protected by rules.**
   Chosen. Live listeners and transactions come with Firestore; there is no server code. The
   cost is that the shape checks live in rules, which `firebase-test/` can cover.
2. Writes through Firebase functions, reads with listeners. Easier checks, but every edit waits
   on a function (seconds on a cold start), and every change needs deploy coordination.
3. A class-wide CLUE document holding the dataset. Rejected: a dataset spans classes and
   teachers, which the document system isn't built for.

### How class events reach the tiles in a document

1. **A remote shared model**: a new kind of shared model whose data lives outside the document,
   with its own history, its own edit interface that can refuse an edit and say why, and room
   for presence. Tiles would read it live. This is the right long-term shape, and it suits large
   datasets, which shouldn't be copied into every document. It is too much for the first
   version: every tile that reads a dataset, and every place that reads document content without
   running code (history, published copies, thumbnails, tile copy), would need to understand it.
2. **A managed copy that students can edit**, kept in step by a syncer. Rejected: the syncer
   sees only the result of a local edit, through the `DataSet` interface, and can't refuse it or
   tell the user why. Conflicts between local edits and remote changes become many small edge
   cases. CODAP's shared table plugin is the cautionary example.
3. **A read-only copy, updated only from the remote store.** Chosen. Every edit goes from the
   Timeline straight to Firestore. The copy in the document changes only when the server
   confirms a change, so the copy never holds anything local to reconcile. Other tiles see an
   ordinary `SharedDataSet` marked read-only. Documents keep working everywhere they work today,
   because the data is in them. This only suits small datasets such as one station's events over
   a few days, and it is not a general remote dataset.

### Where training runs

1. **Out of band, by a developer's script.** Chosen for the first version. The teacher tells
   someone on the project which dataset to train on. No request record, no UI.
2. In the browser on the admin page, with TF.js. Wanted later: fully self-serve, no servers. It
   means porting the training pipeline from PyTorch and checking that it matches, and is likely
   only practical for fine-tuning from existing weights. The CLUE-838 experiment should say
   whether fine-tuning is enough.
3. A cloud job running the Python pipeline. Self-serve without a port, but the most
   infrastructure. Not planned.

## Design

### Terms

- **Dataset**: a named store of labels, owned by a teacher, shared with other teachers and used
  by one or more classes.
- **Label**: one human judgment about one stretch of one station's data: "this is X" or "this
  isn't X". Students see labels as events on the Timeline; the word "label" is for the data
  layer and the admin page.
- **Model event**: an event a model found, from the model event database or from a run in the
  browser.
- **Class events dataset**: the events dataset in a document: one model's events for one
  station and time range, plus the class's labels for that station and range, one row each.

### Firestore data

All of this lives under the CLUE Firestore root for the current mode (`authed/{portal}/`,
`demo/{name}/`, `qa/{uid}/`, ...; see `getRootFolder` in
[firestore.ts](../../../src/lib/firestore.ts)), not under the global `services/seismic/` path.
Demo, qa and dev modes then work like the rest of CLUE's Firestore data, whose rules are open in
those modes.

```
{root}/seismicDatasets/{datasetId}
  name:        string
  ownerId:     string | null     platform user id of the teacher who created it; null for a
                                 class's default dataset
  teachers:    string[]          platform user ids who may manage and train on it, owner included
  classes:     string[]          class hashes that have ever had it active (only grows)
  defaultForClass: string | null class hash, for a class's default dataset
  createdAt:   timestamp

{root}/seismicDatasets/{datasetId}/labels/{labelId}
  network:     string            station identity, matching the model event database
  station:     string
  location:    string
  channel:     string
  windowStart: number            ms since epoch
  windowEnd:   number            ms since epoch
  eventType:   string            "earthquake", "noise", ...
  kind:        "is" | "isNot"
  notes:       string            students' notes about the event; "" when none
  labeledBy:   string            platform user id (always a person; models never write here)
  classHash:   string            class the labeler was in
  createdAt:   timestamp
  editedBy:    string | null
  editedAt:    timestamp | null
  deletedBy:   string | null
  deletedAt:   timestamp | null
  version:     number            starts at 1, +1 on every change including delete
  modelEvent:  { modelId, eventId } | null   the model event this label was made from, if any

{root}/seismicClasses/{classHash}
  activeDatasetId: string | null null or missing means the class's default dataset
  trainedModelIds: string[]      models trained from this class's datasets that it may run
  updatedBy:       string
  updatedAt:       timestamp

{root}/seismicModels/{modelId}
  label:            string       shown in menus
  metadataUrl:      string       same as a unit's ModelListEntry
  trainedFrom:      datasetId
  trainedAt:        timestamp
  labelsSnapshot:   string       where the copy of the labels it was trained on is kept
  teachers:         string[]     copied from the dataset when registered

{root}/seismicAdmins/{platformUserId}
  (exists = admin; written by hand in the Firebase console)
```

**Default dataset.** Every class has one, with id `class-{classHash}`, so a class can label
events without a teacher visiting the admin page. The first CLUE user in the class to need it
creates it, student or teacher: `defaultForClass` and `classes` are their class hash, `ownerId`
is null and `teachers` is empty. Teachers reach it through `defaultForClass` and
`teacherIsInClass`, not through `teachers`, because the class record that lists a class's
teachers exists only once a teacher has launched CLUE in it. A class uses its default dataset
until a teacher makes another active.

**Sharing.** For the first version, someone on the project adds a teacher to a dataset's
`teachers` by hand in the Firebase console, as with teacher networks today. There is no sharing
UI.

`labelId` is a Firestore auto id. Labels are never hard-deleted; deleting sets `deletedBy`,
`deletedAt` and bumps `version`.

Labels don't keep earlier versions. The document's own history already shows the class events as
they were at each point (see "In the document"), and the training snapshot keeps what each model
was trained on.

### The class events dataset

For one station and channel, one time range and one model, the dataset holds:

- one row for each of the model's events (`source` = `model`), and
- one row for each live (not deleted) label of either kind (`source` = `class`, with `kind`).

Nothing is hidden in the dataset. A label that disagrees with a model event, such as an "isNot
earthquake" over a model's earthquake, is a second row beside it. Chris agreed to this
(2026-12-18): it keeps what the model found and what the class said side by side, so two runs
with different models can be compared row by row, which is how anyone will see whether a
retrained model fixed what the class corrected.

**What the Timeline draws** (default, for CLUE-446 to refine): every "is" label, and every model
event except those of type X that overlap a live "isNot X" label or that a live label names in
`modelEvent`. Windows are half-open (`[windowStart, windowEnd)`), so model windows that touch end
to end don't overlap; any overlap beyond that counts (design call). The Timeline may also mark
hidden model events or "isNot" labels instead of leaving them out. The dataset doesn't change
either way.

Two overlapping "is" labels, or an "is" label on top of a model event of the same type, both
show; the Timeline may point out the overlap, and training handles duplicates.

**Notes** are mainly for the labels students add when they fix or add to the model's events. A
student may also confirm a model event and note why: that creates an "is X" label with the model
event's window, type and `modelEvent`, which the Timeline draws in the model event's place. It
also records that a person confirmed the event, which training can use.

**Label ranges.** Model events have fixed windows, whose length comes from the model's metadata
(60 s for today's models) and can differ between models. Labels have whatever start and end the
student gives them. A label made from a model event (delete, change type, notes) starts with that
event's window; one a student adds or moves can be any length. Labels are stored as free ranges,
not fixed windows, so they can train models with any window length and they record what the
student meant ("the earthquake is from here to here").

The Timeline does not snap labels to the model's window grid. Snapping would only make drawing
easier: training cuts its own windows from the raw data around each label, wherever it sits (see
"Training"), and a label made from a model event already has that event's exact window, so
the hiding rule above already lines up in the common case. A hand-drawn "isNot" that straddles
two model windows hides both, which is what the student drew.

### Timeline edits as label writes

The Timeline can't edit events today. This plan builds what sits behind editing: the label
service, the read-only copy and its refresh, and an interface the Timeline calls that reports
"saving" and conflicts. Leslie's Timeline editing work (CLUE-446) builds the interaction on top
of it. When a Timeline's events aren't class events (authored or demo data, or a dataset whose
source is gone), it edits the `DataSet` locally as ordinary undoable edits.

This design defines what each operation on class events writes:

| Operation | On a model event | On a label |
|---|---|---|
| Add an event of type X | n/a | new "is X" label |
| Delete | new "isNot X" label over the event's window, with `modelEvent` set | soft delete of the label |
| Move or resize | one batch: "isNot X" over the old window + "is X" at the new one | versioned update of the label |
| Change type X → Y | one batch: "isNot X" + "is Y", same window | versioned update of the label |
| Write or change notes | new "is X" label, same window, with `modelEvent` set and the notes | versioned update of the label |

Notes take the place of the extra columns students could add to their own copy before. There
is one free-text `notes` field for now; more fields can be added if students and teachers ask
for them. Students write notes in the Timeline (part of the editing interaction); tables show
them read-only.

Every write to an existing label is a transaction that reads the label, checks `version`
against the version the Timeline showed, and refuses if it differs or if the label is deleted.
The Timeline then tells the student why, naming the other person if it can: "Sam changed this
event while you were editing it", "Sam deleted this event". Writes that only add labels can't
conflict and don't need the check.

Transactions don't apply locally until the server confirms them, so an edited event waits a
moment before it moves in the copy. The Timeline shows that event as saving until then.

Class event edits are not on CLUE's undo stack (see "In the document").

### In the document: one dataset, filled by the Wave Runner, kept up to date by the Timeline

There is still one events dataset per run, linked as it is today: the Wave Runner, the Timeline
made from it with Timeline It, and any tables, data cards and graphs made from either. Table It
on the Wave Runner and on the Timeline show the same rows.

- **The Wave Runner fills it once.** Every run already starts by unlinking the old events dataset
  and ends by creating a new one
  ([wave-runner-content.ts](../../../src/plugins/wave-runner/models/wave-runner-content.ts)).
  At the end of a run it now writes the model's events and, fetched once, the class's live labels
  for that station and range. It never writes the dataset again.
- **The Timeline keeps it up to date.** Timeline It records on the Timeline which class dataset it
  uses (`classDatasetId`, the class's active dataset at that moment). The Timeline's own
  `SharedSeismogram` copy already records the station and range. From then on, the Timeline
  listens to the labels for that station, channel and range and adds, changes and removes label
  rows by case id, never rebuilding. Model rows never change after the run, so the Timeline
  doesn't need the model's events from anywhere else.
- A document keeps its class dataset if the teacher later changes the active one; the `classes`
  list on the dataset keeps the rules letting the class in. Since each Timeline records its own
  dataset, different Timelines could later show different class datasets.
- A Timeline made before any run has no events dataset. It creates one holding only label rows.
- A table made from the Wave Runner before any Timeline exists shows the labels as they were at
  the end of the run. It starts updating once a Timeline is made from the same dataset. A
  dataset whose Timeline is deleted stops updating. Since editing happens in the Timeline, both
  are expected.
- Each row's case id is the record's id: the label id, or the model event's database id. Rows keep
  their identity, and any selection or linked-tile state on them, as the class edits around them.
  Besides the existing `eventType`, `windowStart`, `windowEnd`, `confidence`, `modelLabel` and
  Event Number columns, add `source` (`model` or `class`), `kind` (`is` or `isNot`, empty for
  model rows), `notes`, and whatever the Timeline needs to turn a row back into a record (label
  id and version, or model id and event id).
- The `DataSet` gets a `readOnly` property, saved with it, and the events dataset sets it. Table,
  Data Card and Graph treat their own `readOnly` as "tile readOnly or dataset readOnly", which
  hides their editors (cell editing, the input row, column add/rename/delete, paste, card add and
  delete, dragging graph points). The flag is checked in the tiles, not enforced in the
  dataset's actions, so the Wave Runner and the Timeline can still write.
- **The refresh** runs in the Timeline's content model, not its component, and only when the
  current user owns the document and it is open for editing. It ignores writes that are still
  pending (`hasPendingWrites`); a change reaches the dataset only once the server has it. If two
  Timelines share one dataset (Timeline It clicked twice), both apply the same changes, which is
  harmless as long as the refresh writes only differences.
- Keeping the writers in tiles follows the pattern CLUE's history already expects: tiles write
  shared models, and shared models notify tiles. A separate service, or a shared model that
  writes another shared model, was considered and rejected for that reason. The dataset has one
  writer at a time: the Wave Runner when it creates it, the Timeline after.
- Every refresh write is recorded in a background history entry (`asBackground` in
  [without-undo.ts](../../../src/models/history/without-undo.ts)): not undoable, but in history,
  so history playback shows the class events as they were at each point.
- Every other view shows the dataset as last saved and doesn't connect to Firestore: teacher
  views, history, published copies, and the student's own read-only view on the left. The
  read-only view may differ from what the student sees once they open the document. If that
  confuses students, the first fix is a message when the dataset changes on open.

Copies (design call): a Timeline copied to another document carries its `classDatasetId` and the
events dataset with its `readOnly` flag. Its refresh runs only when the current user owns the
document and can read that dataset; otherwise the dataset stays frozen as it was.

Every classmate's edit causes a save of every open document with a Timeline on that dataset and
range. That is acceptable for a class of about 30 and a small dataset, and one more reason this
design does not scale to large datasets.

### Which models a class sees

The Wave Runner's model menu is the unit's `settings["wave-runner"].models`, as today, plus the
trained models listed in the class's `seismicClasses/{classHash}.trainedModelIds`, looked up in
`seismicModels`. Teachers don't choose among the unit's models. A newly trained model is off
for every class until a teacher of the class, or an admin, turns it on.

### Admin page

- **Sign-in.** Replace the anonymous Firebase sign-in with the portal-issued Firebase JWT (the
  `api/v1/jwt/firebase` endpoint CLUE already uses in [auth.ts](../../../src/lib/auth.ts)), so
  rules can see `platform_user_id` and `user_type`. A teacher manages a class only after
  launching CLUE in it once, since `teacherIsInClass` reads the class record CLUE writes.
- **Datasets.** Create and rename a dataset; list the datasets the teacher can reach (theirs,
  shared with them, and their classes' defaults); see each dataset's labels by station and time
  (read-only, with who, when and notes).
- **Classes.** For each class the teacher teaches: choose the active dataset (which also adds the
  class to that dataset's `classes`), and turn on or off each model trained from a dataset the
  class has used, including inactive ones.
- **Admins** (listed in `seismicAdmins`) see every dataset and class.

### Access rules

- **Dataset record**: readable by its teachers, teachers of its `defaultForClass`, admins, and
  students whose `class_hash` is in `classes`. Created by a teacher, who must put themselves in
  `teachers` and as `ownerId`; or, for `class-{classHash}` only, by a member of that class with
  the default fields described above. Updated by its teachers or teachers of its
  `defaultForClass`; `teachers` and `ownerId` are not changed by clients. `classes` may only grow, and a class may be added only by a teacher of
  that class (`teacherIsInClass`).
- **Labels**: readable by anyone who can read the dataset. Created by a student or teacher who
  can read the dataset, with `labeledBy` equal to the caller, `classHash` equal to the caller's
  class for students, `version` 1 and nothing deleted. Updated only with `version` up by one,
  identity fields (`labeledBy`, `classHash`, `createdAt`, station fields) unchanged, `editedBy` or
  `deletedBy` equal to the caller. Never deleted.
- **Class record**: readable by the class's students and teachers; written by the class's
  teachers.
- **Trained models**: readable by their `teachers`, admins, and students whose class lists the
  model in `trainedModelIds`; no client writes (the training script uses the service account).
- **Admins**: readable by the user it names; no client writes. Admins may also write any class
  record's `trainedModelIds`.
- Rules tests in `firebase-test/` cover each of these.

### Training (out of band)

A teacher asks someone on the project to train on a dataset. A script in tiny-cnn-seismicML,
run by a developer:

1. Reads the dataset's live labels and writes a snapshot of them (JSON, to the same place as the
   model files) as the training set's record.
2. Cuts training windows of the model's length from the raw data around each label, placed on
   the label rather than on the grid the model runs on (a short label inside one window, a long
   one across several), and trains with the existing pipeline, using "is" labels as
   positives and "isNot" labels as negatives, mixed with the original training data as the
   CLUE-838 experiment finds best.
3. Exports and deploys the model under a new id that names the dataset and run.
4. Writes `seismicModels/{modelId}`, copying the dataset's `teachers`.

The teacher then turns the model on for their classes on the admin page.

The script is not part of the CLUE plan; this section is its contract. It writes with the
Firebase service account (the admin SDK), which bypasses the rules, so the rules need no client
write path for `seismicModels`. What waveform data it fetches for each labeled window, and how
it mixes labels with the original training data, follow from the CLUE-838 experiment.

## Phasing

1. **One PR: labels and the events dataset.** The label service, the rules and their tests, the
   index, `DataSet.readOnly` in Table, Data Card and Graph, the Wave Runner's fill at the end of a
   run, the Timeline's refresh, and the Timeline's basic drawing rule ("isNot" rows left out, the
   model events they cover hidden). Classes use their default dataset; there is no class record
   yet, so the rules for `seismicClasses`, `seismicModels` and `seismicAdmins` wait for step 3.

   There is no unit setting to turn this on: once merged, every new run's events dataset is
   read-only and carries the new columns (`source`, `kind`, `notes`; the bookkeeping ids are
   hidden in tables). Students lose the ability to edit or extend the events in a table until
   CLUE-446's editing UI lands; datasets made before the merge stay editable and are never
   refreshed. Before merging, check with the project leaders whether students rely on editing
   the events table. If they do, add a unit setting (e.g. `settings["wave-runner"].classLabels`,
   off by default, documented in `docs/unit-configuration.md`) that keeps today's behavior when
   off. The rules deploy `before` the client release, or the labels reads fail; if Firestore
   can't be reached, a run still finishes with model rows only.
2. **A demo on a branch deploy, never merged.** The most basic editing UI on the Timeline (select
   an event, then delete, change type or notes; add by dragging), with plain-text "saving" and
   conflict messages, so two browsers side by side show concurrent editing and the dataset
   keeping up in the Timeline and a linked table. CLUE-446 builds the real editing UI and the
   styling of class events.
3. **When a model is trained from class labels:** the class record, trained models, the model
   menu and the admin page. Until then a trained model can be tried by adding it to a unit's
   `settings["wave-runner"].models`, which shows it to every class using that unit.

## Left to the builder

- The label service's interface.
- The exact attributes the copy carries for the Timeline, and whether they are hidden in tables.
- How the Timeline shows "saving" and conflict messages, together with CLUE-446.
- Label queries: by station and `windowStart` range, plus the composite index that needs.
- Checking that the default dataset works in demo and qa modes, whose users have class hashes
  but no portal-backed class records.
- The admin page's layout for datasets and classes.

## Later

- Training in the browser on the admin page.
- A real remote shared model: live data for large datasets, its own history, editing in any
  tile, presence, and the same presence interface used by concurrent documents.
- Showing teachers what a student would see on opening a document.
- Restoring deleted labels, and showing "isNot" labels on the Timeline.
- More note fields than the one free-text `notes`, if asked for.
- Filtering in the table, e.g. labels that disagree with a model event over the same time range,
  or a `masks` column marking labels that hide a model event.
- Timeline UI for comparing what the model found with what the class said, or a tile that
  compares two events datasets.
- Class events in group documents, with one owner instance doing the refresh.
- Sharing datasets from the admin page, e.g. with an invite link.
- Events a student keeps for themselves.
