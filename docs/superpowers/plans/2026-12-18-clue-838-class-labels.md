# Seismic Class Labels (Step 1 PR) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store class-wide seismic event labels in Firestore and show them, alongside a model's events, in a read-only events dataset that the Wave Runner fills at the end of a run and the Timeline keeps up to date.

**Architecture:** Labels live under the mode's Firestore root at `seismicDatasets/{datasetId}/labels/{labelId}`; each class uses a default dataset `class-{classHash}`. A Firestore service reads and writes them with versioned transactions. The Wave Runner writes the model's rows plus the labels as they are at the end of a run into a read-only `DataSet`; from then on the Timeline listens to the labels and updates only the label rows, in background history entries. Table, Data Card and Graph treat a read-only dataset as not editable.

**Tech Stack:** TypeScript, MobX State Tree (Concord fork), React 18, Firebase 8 (Firestore), Jest, `@firebase/rules-unit-testing` in `firebase-test/`.

**Spec:** [docs/superpowers/specs/2026-12-18-clue-838-seismic-class-events-design.md](../specs/2026-12-18-clue-838-seismic-class-events-design.md), step 1 of its Phasing section. Read the spec's "Firestore data", "The class events dataset", "In the document" and "Access rules" sections before starting.

## Global Constraints

- US spelling everywhere (code, comments, tests, docs, commit messages).
- No Jira ids in code, comments, test names or `docs/seismic/*.md`; they are fine in commit messages.
- Use `classnames` for any JSX class with a condition.
- Firebase 8 API (`firebase.firestore()`, `runTransaction`, `onSnapshot`), as `seismic-event-service.ts` uses it.
- Before each commit: `npm run lint:build` and `npm run check:types` clean, plus the task's tests.
- Rules tests: `npm --prefix firebase-test ci && npm --prefix firebase-test run test:exec` (Java 21).
- Default dataset id: `class-{classHash}`. Label `kind`: `"is" | "isNot"`. `version` starts at 1 and goes up by exactly 1 on every change, delete included. Labels are never hard-deleted.
- Window overlap is half-open: `[windowStart, windowEnd)`; any overlap beyond touching ends counts.
- No unit setting: every new run's events dataset is read-only.
- Commit messages start with `CLUE-838`.

## Review Focus

1. **Firestore unreachable or permission denied during a run.** The run still finishes with model rows only, and no error replaces the run's result. Test in Task 6.
2. **A document saved before this change.** Its Timeline is linked to an editable dataset with no `source` column; the Timeline never starts a refresh and draws every row as today. Test in Task 7.
3. **Views that aren't the owner's editable document** (read-only pane, another user's document, a group or concurrent document, the `/editor/` route with no class). No listener starts and nothing is written. Test in Task 6 (the hook) and Task 7.
4. **A refresh that changes nothing** (a snapshot with no label changes, or one with pending writes). No history entry and no document save. Tests in Tasks 5 and 7.
5. **A label deleted by a classmate.** Its row is removed; model rows are never touched by the refresh. Test in Task 5.

---

## File Structure

New:
- `src/models/stores/seismic/class-labels.ts`: label types, ids, paths, overlap and hiding rules (pure).
- `src/models/stores/seismic/class-label-service.ts`: Firestore I/O for datasets and labels.
- `src/plugins/shared-seismogram/class-events-dataset.ts`: the events dataset's columns, row building, and the in-place label diff.
- `src/plugins/shared-seismogram/use-class-label-context.ts`: hook deciding whether this tile may talk to Firestore, and with what.
- `firebase-test/src/seismic-class-labels-rules.test.ts`
- `docs/seismic/class-labels.md`: reference doc for how class labels work.

Modified: `firestore.rules`, `firestore.indexes.json`, `src/models/data/data-set.ts`, table (`table-tile.tsx`, `table-toolbar-registration.tsx`, `use-columns-from-data-set.ts`), data card (`data-card-tile.tsx`, `data-card-content.ts`), graph (`scatterdots.tsx`, `dotplotdots.tsx`), Wave Runner (`wave-runner-content.ts`, `wave-runner-toolbar.tsx`), Timeline (`timeline-content.ts`, `timeline-types.ts`, `timeline-tile.tsx`).

---

### Task 1: Label model (pure)

**Files:**
- Create: `src/models/stores/seismic/class-labels.ts`
- Test: `src/models/stores/seismic/class-labels.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type LabelKind = "is" | "isNot";
  export interface StationKey { network: string; station: string; location: string; channel: string; }
  export interface ModelEventRef { modelId: string; eventId: string; }
  export interface ClassLabel extends StationKey {
    id: string; windowStart: number; windowEnd: number;   // ms since epoch
    eventType: string; kind: LabelKind; notes: string;
    labeledBy: string; classHash: string;
    createdAt: number | null; editedBy: string | null; editedAt: number | null;
    deletedBy: string | null; deletedAt: number | null;
    version: number; modelEvent: ModelEventRef | null;
  }
  export type NewClassLabel = Pick<ClassLabel, keyof StationKey | "windowStart" | "windowEnd"
    | "eventType" | "kind" | "notes" | "modelEvent">;
  export type ClassLabelChanges = Partial<Pick<ClassLabel, "windowStart" | "windowEnd" | "eventType" | "notes">>;
  export interface IClassLabelContext { firestoreRoot: string; userId: string; classHash: string; }
  export interface TimeWindow { windowStart: number; windowEnd: number; }
  export function datasetIdForClass(classHash: string): string;          // `class-${classHash}`
  export function seismicDatasetPath(root: string, datasetId: string): string; // `${root}seismicDatasets/${datasetId}`
  export function labelsPath(root: string, datasetId: string): string;   // `${seismicDatasetPath(...)}/labels`
  export function stationKeyFor(station: StationData): StationKey;       // location via encodeLocation
  export function isLiveLabel(label: ClassLabel): boolean;               // deletedAt === null && deletedBy === null
  export function windowsOverlap(a: TimeWindow, b: TimeWindow): boolean; // half-open
  /** What the hiding rule needs from a live label; built from a ClassLabel or from a dataset row. */
  export interface LabelForHiding extends TimeWindow {
    eventType: string; kind: LabelKind; modelEventId: string | null; }
  export function isModelEventHidden(
    event: TimeWindow & { eventId: string; eventType: string }, liveLabels: LabelForHiding[]): boolean;
  ```
  `firestoreRoot` is what `stores.db.firestore.getRootFolder()` returns (leading and trailing `/`).

- [ ] **Step 1: Write the failing tests** in `class-labels.test.ts`:
  - `datasetIdForClass("abc")` is `"class-abc"`; `labelsPath("/authed/learn_concord_org/", "class-abc")` is `"/authed/learn_concord_org/seismicDatasets/class-abc/labels"`.
  - `stationKeyFor({ network: "AK", station: "K204", location: "", channel: "BHZ" })` uses `encodeLocation("")` for `location`.
  - `windowsOverlap({0,60000},{60000,120000})` is `false`; `({0,60000},{59999,120000})` is `true`; containment is `true`.
  - `isLiveLabel` is false when `deletedBy` is set.
  - `isModelEventHidden`: hidden by an `isNot` of the same type that overlaps; not hidden by an `isNot` of another type, or one that only touches its end; hidden by an `is` or `isNot` whose `modelEventId` equals the event's id, whatever its window; not hidden by an overlapping `is` of the same type with no `modelEventId`.

- [ ] **Step 2: Run** `npm test -- src/models/stores/seismic/class-labels.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the interfaces above in `class-labels.ts`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `CLUE-838 Add the class label model`.

### Task 2: Security rules and index

**Files:**
- Modify: `firestore.rules` (inside `match /authed/{portal}`, next to the other per-portal collections)
- Modify: `firestore.indexes.json`
- Create: `firebase-test/src/seismic-class-labels-rules.test.ts`

**Interfaces:**
- Produces the Firestore contract Task 3 writes to. Field shapes exactly as the spec's "Firestore data" `seismicDatasets` and `labels` blocks, with `windowStart`/`windowEnd` numbers, `createdAt`/`editedAt`/`deletedAt` timestamps or null, `modelEvent` a map `{modelId, eventId}` or null.

Rules to write (paths relative to `/authed/{portal}`):
- `seismicDatasets/{datasetId}`:
  - read: authed and either (the doc doesn't exist and `datasetId == 'class-' + token.class_hash`), or `token.class_hash in resource.data.classes`, or `resource.data.defaultForClass != null && teacherIsInClass(resource.data.defaultForClass)`.
  - create: `datasetId == 'class-' + token.class_hash`, data has exactly `name` (string), `ownerId` (null), `teachers` (`[]`), `classes` (`[token.class_hash]`), `defaultForClass` (`token.class_hash`), `createdAt` (`== request.time`).
  - update, delete: false (teacher-created datasets and sharing come later).
- `seismicDatasets/{datasetId}/labels/{labelId}`: a helper `canUseDataset()` that `get`s the dataset and applies the same membership test as read.
  - read: `canUseDataset()`.
  - create: `canUseDataset()`; `labeledBy == string(token.platform_user_id)`; `classHash == token.class_hash`; `version == 1`; `createdAt == request.time`; `editedBy`, `editedAt`, `deletedBy`, `deletedAt` null; `kind in ['is','isNot']`; type checks on every field; `keys().hasOnly([...])` with the spec's field list.
  - update: `canUseDataset()`; `resource.data.deletedBy == null`; `request.resource.data.version == resource.data.version + 1`; unchanged `labeledBy`, `classHash`, `createdAt`, `network`, `station`, `location`, `channel`, `kind`, `modelEvent`; and either (`deletedBy == caller`, `deletedAt == request.time`, nothing else changed besides `version`) or (`editedBy == caller`, `editedAt == request.time`, `deletedBy` still null).
  - delete: false.
- Index: collection `labels`, query scope COLLECTION, fields `network`, `station`, `location`, `channel` ascending, then `windowStart` ascending.

- [ ] **Step 1: Write the failing rules tests**, using `studentAuth` (class `thisClass`), `student2Auth` (`otherClass`), `teacherAuth` and the helpers in `setup-rules-tests.ts`. Paths under `authed/test-portal/seismicDatasets/class-this-class`. Tests:
  - "a class member can read its own default dataset before it exists" and "cannot read another class's".
  - "a class member can create its class's default dataset"; fails for `class-other-class`, with a non-empty `teachers`, with `ownerId` set, or with an extra key.
  - "a member can add a valid label"; fails when `labeledBy` isn't the caller, `classHash` isn't the caller's class, `version` is 2, `deletedBy` is set, or `kind` is `"maybe"`.
  - "a student in another class cannot read or add labels".
  - "an edit with version + 1 and editedBy = caller succeeds"; fails with the same version, with version + 2, or when it changes `labeledBy` or `station`.
  - "a delete sets deletedBy to the caller"; "a deleted label cannot be edited"; "labels cannot be hard-deleted".
  - "a teacher of the class can read the labels" (seed `authed/test-portal/classes/this-class` with `teachers: [teacherId]` via the admin app, as `class-rules.test.ts` does).
- [ ] **Step 2: Run** `npm --prefix firebase-test run test:exec -- seismic-class-labels-rules`. Expected: FAIL on every allow case.
- [ ] **Step 3: Write the rules and the index** as specified above.
- [ ] **Step 4: Run** the rules tests (the whole suite, to catch regressions). Expected: PASS.
- [ ] **Step 5: Commit** `CLUE-838 Add Firestore rules and index for class labels`.

### Task 3: Label service (Firestore I/O)

**Files:**
- Create: `src/models/stores/seismic/class-label-service.ts`
- Test: `src/models/stores/seismic/class-label-service.test.ts` (in-memory fake of the Firebase v8 slice, following `seismic-event-service.test.ts`; extend it with `onSnapshot`, `runTransaction` reads/updates and `serverTimestamp`)

**Interfaces:**
- Consumes: Task 1.
- Produces:
  ```ts
  export class LabelConflictError extends Error {
    constructor(readonly reason: "changed" | "deleted", readonly by: string | null);
  }
  export async function ensureClassDataset(ctx: IClassLabelContext): Promise<string>; // returns datasetId
  export async function fetchLabels(ctx: IClassLabelContext, datasetId: string,
    station: StationKey, range: TimeWindow): Promise<ClassLabel[]>;          // live labels overlapping range
  export function subscribeToLabels(ctx: IClassLabelContext, datasetId: string, station: StationKey,
    range: TimeWindow, onLabels: (labels: ClassLabel[]) => void,
    onError?: (err: Error) => void): () => void;                           // returns unsubscribe
  export async function addLabels(ctx: IClassLabelContext, datasetId: string,
    labels: NewClassLabel[]): Promise<string[]>;                           // one batch; returns new ids
  export async function updateLabel(ctx: IClassLabelContext, datasetId: string, labelId: string,
    expectedVersion: number, changes: ClassLabelChanges): Promise<void>;
  export async function deleteLabel(ctx: IClassLabelContext, datasetId: string, labelId: string,
    expectedVersion: number): Promise<void>;
  ```
  Query: equality on the four station fields, `windowStart < range.windowEnd`, ordered by `windowStart`; keep labels with `windowEnd > range.windowStart` (client-side, so a label that starts before the range still shows). `subscribeToLabels` passes `includeMetadataChanges: true`, skips snapshots with `metadata.hasPendingWrites`, and delivers live labels only. `updateLabel`/`deleteLabel` run a transaction that throws `LabelConflictError("deleted", deletedBy)` if the label is deleted and `LabelConflictError("changed", editedBy)` if its version isn't `expectedVersion`.

- [ ] **Step 1: Write the failing tests:**
  - `ensureClassDataset` creates `class-{classHash}` with the Task 2 shape when missing, leaves an existing one untouched, and returns its id.
  - `fetchLabels` returns a live label that starts before the range and overlaps it; drops deleted labels and labels on another channel.
  - `addLabels` writes `labeledBy: ctx.userId`, `classHash: ctx.classHash`, `version: 1`, null edit/delete fields, and returns ids.
  - `updateLabel` with the current version writes the changes, `editedBy`, and `version + 1`; with a stale version rejects with `LabelConflictError` `reason: "changed"` and `by` equal to the other editor; on a deleted label rejects with `reason: "deleted"`.
  - `deleteLabel` sets `deletedBy`/`deletedAt` and `version + 1`.
  - `subscribeToLabels` calls `onLabels` with live labels, does not call it for a snapshot with pending writes, and stops after unsubscribe.
- [ ] **Step 2: Run** `npm test -- src/models/stores/seismic/class-label-service.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the functions above.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `CLUE-838 Add the class label service`.

### Task 4: Read-only datasets and hidden attributes in Table, Data Card and Graph

**Files:**
- Modify: `src/models/data/data-set.ts` (props and actions)
- Modify: `src/components/tiles/table/table-tile.tsx`, `src/components/tiles/table/table-toolbar-registration.tsx`, `src/components/tiles/table/use-columns-from-data-set.ts`
- Modify: `src/plugins/data-card/data-card-tile.tsx`, `src/plugins/data-card/data-card-content.ts`
- Modify: `src/plugins/graph/components/scatterdots.tsx`, `src/plugins/graph/components/dotplotdots.tsx`
- Test: `src/models/data/data-set.test.ts`, `src/components/tiles/table/table-tile.test.tsx`, `src/plugins/data-card/data-card-tile.test.tsx` (extend existing files)

**Interfaces:**
- Produces: `DataSet` prop `readOnly: types.maybe(types.boolean)` (`maybe` so it stays out of every other dataset's snapshot), action `setReadOnly(readOnly: boolean)`. `Attribute.hidden` (already a prop) is now honored by Table and Data Card.

Rules:
- Table: inside `table-tile.tsx`, `const dataReadOnly = !!readOnly || !!dataSet.readOnly`, used for every data-editing path (cell editors, input row, column add/rename/delete, row delete, paste, title, controls column). The tile itself stays movable and deletable. Toolbar buttons `delete`, `set-expression`, `merge-in`, `import-data` and `image-upload` are disabled when the tile's dataset is read-only (`getTileDataSet(model.content)?.readOnly`).
- Table columns: `use-columns-from-data-set.ts` skips attributes with `hidden`.
- Data Card: `const dataReadOnly = readOnly || !!content.dataSet.readOnly` replaces `readOnly` for add/delete case, add field and value editing; `content.attributes` (and anything listing fields) skips hidden attributes.
- Graph: dragging a point never writes values when `dataset.readOnly`. Clicking still selects. Axis and attribute choices are unaffected.

- [ ] **Step 1: Write the failing tests:**
  - DataSet: `readOnly` defaults to undefined and isn't in the snapshot; `setReadOnly(true)` sets it and it survives a snapshot round trip.
  - Table: with a linked read-only dataset, no cell gets an editor on double-click, the input row isn't rendered, the controls column isn't rendered, and the `delete` and `set-expression` buttons are disabled; a column whose attribute is `hidden` isn't rendered.
  - Data Card: with a read-only dataset, the add-case, delete-case and add-field controls aren't rendered and values aren't editable; a hidden attribute's field isn't shown.
- [ ] **Step 2: Run** `npm test -- src/models/data/data-set.test.ts src/components/tiles/table/table-tile.test.tsx src/plugins/data-card/data-card-tile.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** the rules above. In the graph files, return before writing case values (`setCanonicalCaseValues` in `scatterdots.tsx`, both `setCaseValues` calls in `dotplotdots.tsx`) when `dataset?.readOnly`, and don't move the dot.
- [ ] **Step 4: Run** the tests, then `npm test -- src/plugins/graph`. Expected: PASS.
- [ ] **Step 5: Commit** `CLUE-838 Honor read-only datasets and hidden attributes in data tiles`.

### Task 5: The class events dataset

**Files:**
- Create: `src/plugins/shared-seismogram/class-events-dataset.ts`
- Test: `src/plugins/shared-seismogram/class-events-dataset.test.ts`

**Interfaces:**
- Consumes: Task 1 types; `addEventNumberColumn` from `event-number-column.ts`; `kEventTypeAttributeName` (where the Wave Runner imports it today).
- Produces:
  ```ts
  export const kSourceAttrName = "source";          // "model" | "class"
  export const kKindAttrName = "kind";              // "is" | "isNot" | "" for model rows
  export const kNotesAttrName = "notes";
  export const kModelIdAttrName = "modelId";        // hidden
  export const kLabelVersionAttrName = "labelVersion"; // hidden
  export const kModelEventIdAttrName = "modelEventId"; // hidden; a label's modelEvent.eventId
  export interface ModelEventRow { eventId: string; modelId: string; modelLabel: string;
    windowStart: number; windowEnd: number; eventType: string; confidence: number; }
  export function createClassEventsDataSet(): IDataSet;   // all columns, readOnly true, Event Number column
  export function isClassEventsDataSet(ds: IDataSet | undefined): boolean; // readOnly && has source column
  export function addModelEventRows(ds: IDataSet, rows: ModelEventRow[]): void; // case id = eventId
  export function applyLabelsToDataSet(ds: IDataSet, labels: ClassLabel[]): boolean; // true if anything changed
  ```
  Column order: Event Number, `eventType`, `windowStart`, `windowEnd`, `source`, `kind`, `notes`, `confidence`, `modelLabel`, then hidden `modelId`, `labelVersion`, `modelEventId`. Times are ISO strings, as today. Label rows: case id = label id, `source` `class`, `confidence` and `modelLabel` empty. `applyLabelsToDataSet` adds a row for each live label not present, updates changed values of present ones (one `setCanonicalCaseValues` per changed row), removes `class` rows whose id isn't among the live labels, and never touches `model` rows.

- [ ] **Step 1: Write the failing tests:**
  - `createClassEventsDataSet()` is read-only, has the columns in order, and `modelId`, `labelVersion` and `modelEventId` are `hidden`.
  - `isClassEventsDataSet` is false for a plain `DataSet` with the same column names but not read-only, and for a read-only one with no `source`.
  - `addModelEventRows` uses `eventId` as case id and writes `source` `model`.
  - `applyLabelsToDataSet`: adds two labels (case ids = label ids); applied again with one label's `windowEnd` and `version` changed, it updates that row in place (same case id) and returns true; applied with the same labels returns false; applied without one label removes that row and keeps every model row.
- [ ] **Step 2: Run** `npm test -- src/plugins/shared-seismogram/class-events-dataset.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `CLUE-838 Add the class events dataset`.

### Task 6: Who may talk to Firestore, and the Wave Runner's fill

**Files:**
- Create: `src/plugins/shared-seismogram/use-class-label-context.ts`, test `use-class-label-context.test.tsx`
- Modify: `src/plugins/wave-runner/models/wave-runner-content.ts` (`getOrCreateEventsDataSet`, `recordDetectedEvents`, `runModel`)
- Modify: `src/plugins/wave-runner/wave-runner-toolbar.tsx` (Run button)
- Test: `src/plugins/wave-runner/models/wave-runner-content.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 3, 5.
- Produces:
  ```ts
  // use-class-label-context.ts
  export function getClassLabelContext(stores: IStores, tileId: string | undefined,
    readOnly: boolean | undefined): IClassLabelContext | undefined;
  export function useClassLabelContext(tileId: string | undefined,
    readOnly: boolean | undefined): IClassLabelContext | undefined;   // useStores + getClassLabelContext
  // wave-runner-content.ts
  runModel(options?: { classLabels?: IClassLabelContext }): Promise<void>;
  ```
  `getClassLabelContext` returns undefined unless: not `readOnly`; `stores.db.firestore.isConnected`; `stores.user.classHash` and `stores.user.id` are set; `stores.documents.findDocumentOfTile(tileId)` exists, its `uid` equals `stores.user.id`, and it has no `groupId` and no `concurrent`. Otherwise it returns `{ firestoreRoot: db.firestore.getRootFolder(), userId: user.id, classHash: user.classHash }`.

  The Wave Runner: `getOrCreateEventsDataSet` uses `createClassEventsDataSet()`. `recordDetectedEvents(labels: ClassLabel[] = [])` writes model rows (`eventId` from `eventDocId`, `modelId` from `selectedModelMetadata.id`), then `applyLabelsToDataSet`. `runModel`, just before `recordDetectedEvents`, when `options.classLabels` is given: `ensureClassDataset` then `fetchLabels` for the station and the run's range; any error there is logged with `console.warn` and the run records model rows only. The Run button passes `classLabels: useClassLabelContext(tileModel?.id, false)`.

- [ ] **Step 1: Write the failing tests:**
  - `getClassLabelContext` returns a context for the owner's editable personal document, and undefined for: `readOnly`, another user's document, a document with `groupId`, a `concurrent` document, no `classHash`, and a disconnected Firestore.
  - Wave Runner (mock `class-label-service`): a run with a context records model rows plus a live label row from `fetchLabels`, and the dataset is read-only; a run where `fetchLabels` rejects still records the model rows and leaves `runError` null; a run with no context never calls the service.
- [ ] **Step 2: Run** `npm test -- src/plugins/shared-seismogram/use-class-label-context.test.tsx src/plugins/wave-runner`. Expected: FAIL.
- [ ] **Step 3: Implement.** Update existing Wave Runner tests that assert the old column list.
- [ ] **Step 4: Run** the same tests. Expected: PASS.
- [ ] **Step 5: Commit** `CLUE-838 Fill the Wave Runner's events dataset with class labels`.

### Task 7: The Timeline's refresh and drawing rule

**Files:**
- Modify: `src/plugins/timeline/models/timeline-content.ts`, `src/plugins/timeline/timeline-types.ts`, `src/plugins/timeline/components/timeline-tile.tsx`
- Test: `src/plugins/timeline/models/timeline-content.test.ts`, `src/plugins/timeline/components/timeline-tile.test.tsx`

**Interfaces:**
- Consumes: Tasks 1, 3, 5, 6.
- Produces:
  ```ts
  // timeline-types.ts: TimelineEvent gains
  caseId: string; source?: "model" | "class";
  // timeline-content.ts
  classDatasetId: types.maybe(types.string)             // prop
  startClassLabelRefresh(ctx: IClassLabelContext): void  // reference counted
  stopClassLabelRefresh(): void
  applyClassLabels(labels: ClassLabel[]): void           // the background action
  ```
  `startClassLabelRefresh` does nothing (but still counts) when the Timeline has no station or time range, or when its dataset exists and `!isClassEventsDataSet(...)`. With no dataset, it creates one with `createClassEventsDataSet()` and links it to the tile. It sets `classDatasetId` to `datasetIdForClass(ctx.classHash)` if unset. Those two writes happen in one action marked `asBackground({ producerTileId: getTileModel(self)?.id })`. Then it calls `ensureClassDataset` and `subscribeToLabels` for the seismogram's station key and time range. `applyClassLabels` calls `asBackground(...)` and then `applyLabelsToDataSet`; the `TreeMonitor` already drops entries with no changes, so a no-op snapshot leaves no history entry (verify in the test). `stopClassLabelRefresh` unsubscribes when the count reaches zero; `beforeDestroy` unsubscribes.

  Drawing: the `events` view leaves out rows with `source` `class` and `kind` `isNot`, and leaves out `model` rows for which `isModelEventHidden(row, labelRows)` is true, where `labelRows` are the `class` rows read as `LabelForHiding` (the dataset holds only live labels). Datasets without a `source` column draw every row, as today. `TimelineEvent.caseId` is the row's case id.

  Component: `timeline-tile.tsx` gets `ctx = useClassLabelContext(model.id, readOnly)` and, in an effect keyed on `ctx`, calls `content.startClassLabelRefresh(ctx)` and returns `() => content.stopClassLabelRefresh()`.

- [ ] **Step 1: Write the failing tests** (mock `class-label-service`; capture `onLabels`):
  - Drawing: an `isNot` row isn't drawn and hides the overlapping same-type model event; a model event named by a label's `modelEvent` isn't drawn; an `is` row is drawn; a dataset with no `source` column draws every row.
  - Refresh: after `startClassLabelRefresh`, `onLabels` with a new label adds a row; a second `onLabels` without it removes the row; the history entries for both are background and not undoable; an `onLabels` with identical labels adds no history entry.
  - A Timeline whose dataset is an old editable dataset (no `source`) never calls `subscribeToLabels`.
  - A Timeline with a seismogram and no dataset creates a read-only class events dataset and sets `classDatasetId` to `class-{classHash}`.
  - Two `start` calls and one `stop` keep the subscription; the second `stop` unsubscribes.
  - When `ensureClassDataset` rejects or `subscribeToLabels` reports an error (permission denied, offline), the Timeline logs a warning, keeps drawing the dataset as saved, and throws nothing.
  - Component: rendered `readOnly`, it never calls `startClassLabelRefresh`.
- [ ] **Step 2: Run** `npm test -- src/plugins/timeline`. Expected: FAIL.
- [ ] **Step 3: Implement.** The selected-event logic still works by index over `events`; leave it as is.
- [ ] **Step 4: Run** `npm test -- src/plugins/timeline src/plugins/wave-runner`. Expected: PASS.
- [ ] **Step 5: Commit** `CLUE-838 Keep the Timeline's events dataset up to date with class labels`.

### Task 8: Reference doc and full verification

**Files:**
- Create: `docs/seismic/class-labels.md`

- [ ] **Step 1: Write `docs/seismic/class-labels.md`** for developers: where labels live (paths, default dataset), the label fields, how the events dataset is built (two rows, columns, case ids, read-only), who writes it (the Wave Runner once, the Timeline after, background entries), which views connect to Firestore and which show the saved copy, the drawing rule, the rules summary, and what isn't built yet (editing UI, teacher-created datasets, sharing, trained models, the admin page, group documents) in plain words, without ticket ids. Link it from `docs/seismic/event-database-design.md` where that doc says human labels can't live in the event database, if it says so; otherwise from its introduction.
- [ ] **Step 2: Run** `npm run lint:build`, `npm run check:types`, `npm test`, and the rules suite. Expected: all pass.
- [ ] **Step 3: Check by hand** in demo mode with two browsers on the same `demoName` (qa mode gives each user their own Firestore root, so it can't show sharing): run the Wave Runner, Timeline It, Table It; add a label document for that station in the Firebase console under `demo/{demoName}/seismicDatasets/class-{classHash}/labels` (the shape in the spec), and see the row appear in both browsers' Timelines and tables without a reload; then set its `deletedBy` and see the row go.
- [ ] **Step 4: Commit** `CLUE-838 Document class labels`.

The PR description needs a Deploy timing callout: rules and index `before` the client release (the new client reads and writes the new paths and needs the index for its query; the released client never touches them). Ask the developer to confirm the timing, as CLAUDE.md requires.
