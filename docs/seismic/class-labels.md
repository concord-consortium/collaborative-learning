# Seismic Class Labels

## Overview

Students often know better than a model: a "quake" that is a truck going past, a small earthquake the model missed. Class labels are a store of those human judgments, shared by everyone in a class and kept outside any document. A label says "this stretch of this station's data is X" or "this stretch isn't X". It is about the data, not about one model, so the same labels can be combined with any model's events.

Labels are not kept in the model event database ([event-database-design.md](event-database-design.md)). That database is global and keyed by station, channel and model, and its documents are overwritten by re-runs. Labels belong to a class's dataset and are never overwritten or removed.

## Where labels live

Labels sit under the CLUE Firestore root for the current mode (`authed/{portal}/`, `demo/{name}/`, `qa/{uid}/`, and so on; see `getRootFolder` in [firestore.ts](../../src/lib/firestore.ts)):

```
{root}/seismicDatasets/{datasetId}
{root}/seismicDatasets/{datasetId}/labels/{labelId}
```

Every class has a default dataset with the id `class-{classHash}`. Nothing needs to be set up: the first user in the class who needs it creates it (`ensureClassDataset` in [class-label-service.ts](../../src/models/stores/seismic/class-label-service.ts), which runs a transaction so two classmates creating it together both succeed). Today a class only ever uses its default dataset.

The dataset record holds:

| Field | Meaning |
|---|---|
| `name` | "Class labels" for a default dataset |
| `ownerId` | `null` for a default dataset |
| `teachers` | platform user ids; empty for a default dataset |
| `classes` | class hashes that may read it; a default dataset starts with its own class |
| `defaultForClass` | the class hash, for a default dataset |
| `createdAt` | server timestamp |

Teachers reach a default dataset through `defaultForClass` and the class record that lists a class's teachers. That record exists only once a teacher has launched CLUE in the class.

## A label

The types are in [class-labels.ts](../../src/models/stores/seismic/class-labels.ts). A label id is a Firestore auto id.

| Field | Meaning |
|---|---|
| `network`, `station`, `location`, `channel` | the station, as the model event database names it (`location` is encoded, "--" for blank) |
| `windowStart`, `windowEnd` | milliseconds since epoch; `windowEnd` is after `windowStart`. Labels are free ranges, not model windows |
| `eventType` | "earthquake", "noise", and so on |
| `kind` | `"is"` or `"isNot"` |
| `notes` | free text, `""` when none |
| `labeledBy`, `classHash` | the person who made it and the class they were in |
| `createdAt` | server timestamp |
| `editedBy`, `editedAt` | who last edited the window, type or notes, and when; `null` until then |
| `deletedBy`, `deletedAt` | set when the label is deleted; `null` while it is live |
| `version` | starts at 1 and goes up by exactly 1 on every change, a delete included |
| `modelEvent` | `{ modelId, eventId }` of the model event the label was made from, or `null` |

Labels are never removed. A delete sets `deletedBy` and `deletedAt` and bumps `version`. A deleted label can't be changed again.

## The label service

[class-label-service.ts](../../src/models/stores/seismic/class-label-service.ts) is the only code that reads or writes labels.

- `fetchLabels` reads the live labels on a station that overlap a time range, once.
- `subscribeToLabels` listens for the same labels. It skips snapshots that include this client's own writes that the server hasn't confirmed, and snapshots from the local cache (empty while the client is offline, or holding only what another listener fetched), so a change reaches the caller only once the server has it. It listens with `includeMetadataChanges`, so the server's snapshot still arrives when its labels match a skipped cached one.
- `addLabels` creates labels in one batch.
- `updateLabel` and `deleteLabel` run in a transaction that checks the label is live and still at the version the caller saw. If not, they reject with `LabelConflictError`, whose `reason` is `"changed"` or `"deleted"` and whose `by` names the other person's user id when known.

The query filters by the four station fields and `windowStart` below the end of the range, so labels that start before the range but end inside it are included after a client-side check on `windowEnd`. It needs the composite index on `labels` (`network`, `station`, `location`, `channel`, `windowStart`) in [firestore.indexes.json](../../firestore.indexes.json).

Which code may talk to Firestore is decided by `getClassLabelContext` in [use-class-label-context.ts](../../src/plugins/shared-seismogram/use-class-label-context.ts). A tile gets a context only when it is not read-only, Firestore is connected, the user has a class hash and id, and the tile is in the current user's own individual document. Group and concurrent documents, other people's documents and read-only views get nothing, so they never connect.

## The events dataset

A Wave Runner run produces one read-only dataset of events, built in [class-events-dataset.ts](../../src/plugins/shared-seismogram/class-events-dataset.ts). It holds two kinds of rows:

- one row for each event the model found (`source` is `model`), and
- one row for each live label of either kind on that station and time range (`source` is `class`).

Nothing is hidden in the dataset. A label that disagrees with a model event, such as an "isNot earthquake" over a model's earthquake, is a second row beside it.

Each row keeps the id of the record it came from in the hidden `recordId` column: the model event's database id, or the label id. A new row also gets that id as its case id, but copying the dataset gives every row a new case id, so code that matches rows to records reads `recordId` (`getRecordId`, which falls back to the case id in a dataset saved without the column). The refresh changes rows in place, so rows keep their identity, and any selection or linked-tile state on them, as the class edits around them.

| Column | Model row | Class row | Shown in tables |
|---|---|---|---|
| `eventType` | event type | event type | yes |
| `windowStart`, `windowEnd` | ISO timestamps | ISO timestamps | yes |
| `source` | `model` | `class` | yes |
| `kind` | empty | `is` or `isNot` | yes |
| `notes` | empty | the label's notes | yes |
| `confidence` | the model's confidence | empty | yes |
| `modelLabel` | the model's menu label | empty | yes |
| Event Number | added by `addEventNumberColumn` | same | yes |
| `modelId` | the model's id | empty | hidden |
| `labelVersion` | empty | the label's `version` | hidden |
| `modelEventId` | empty | the label's `modelEvent.eventId`, or empty | hidden |
| `recordId` | the model event's id | the label id | hidden |

The hidden columns are what a tile needs to turn a row back into a record. They are attributes with `hidden: true`, so tables and data cards leave them out, and graphs leave them out of their attribute menus and the Add series button.

The Event Number column counts every row whose times are valid and that has a type, in time order. The Timeline numbers only the events it draws (see below), so once the dataset holds class labels, Event 3 on the Timeline and Event Number 3 in a table can be different rows.

The dataset's `readOnly` property is set. Table, Data Card and Graph treat their own `readOnly` as "tile read-only or dataset read-only": cell editing, the input row, column changes, paste, sorting a table column, card add and delete, dragging a card to another sort stack, dragging graph points, and clearing graph values are off. The flag is checked in the tiles and not in the dataset's actions, so the Wave Runner and the Timeline can still write. Datasets made without the flag stay editable and are never refreshed. `isClassEventsDataSet` tells the two apart: read-only and has a `source` column.

## Who writes the dataset

- **The Wave Runner fills it once.** A run starts by clearing the old events dataset. When it has processed every day it fetches the class's live labels for the station and range, one time, and `recordDetectedEvents` writes the model's event rows and then the label rows. If the labels can't be fetched (no Firestore, a rules failure, a tile with no shared model manager), the run still finishes with model rows only. The Wave Runner never writes the dataset again.
- **The Timeline keeps it up to date.** The Timeline records which class dataset it uses in `classDatasetId`, set to the class's default dataset when the refresh starts. It listens to the labels for its `SharedSeismogram`'s station and time range and calls `applyLabelsToDataSet`, which adds rows for new labels, updates changed values in place, and removes rows for labels that were deleted, matching rows to labels by `recordId`. It never touches model rows and never rebuilds the dataset. A change that alters nothing writes nothing. The Timeline's selection is an index into the events it draws, so the refresh moves the index to wherever the selected event ends up; if that event is no longer drawn, the index stays where it was. A Timeline with no events dataset creates one that holds only label rows.
- **Table It** on the Wave Runner and on the Timeline show the same dataset. A table made from the Wave Runner shows the labels as they were at the end of the run, and starts updating once a Timeline is made from the same dataset.

The refresh runs in the Timeline's content model (`startClassLabelRefresh`, `stopClassLabelRefresh`, `applyClassLabels`), driven from [timeline-tile.tsx](../../src/plugins/timeline/components/timeline-tile.tsx). `classLabelRefreshKey` is the station and range it listens to; it is undefined, so nothing runs, while there is no station or valid range, or when the dataset isn't a class events dataset. The tile stops and starts the refresh again when the key or the user's context changes. Starts and stops are counted, so listening stops once each start has been matched by a stop.

Every refresh write is recorded as a background history entry (`asBackground`): it is not undoable, but it is in history, so playback shows the class events as they were at each point. A student's undo never changes class data.

## Live views and saved copies

Only the open editing view of a student's own individual document connects to Firestore. Every other view shows the dataset as it was last saved in the document: teacher views, history, published copies, a classmate's document, group and concurrent documents, and a student's own read-only view on the left. That view may differ from what the student sees once they open the document.

A Timeline copied to another document carries its `classDatasetId` and the read-only dataset. The copy's rows get new case ids but keep their `recordId`, so the drawing rule still hides the model events that labels name, and a refresh updates the copy's rows in place. Its refresh runs only if the current user owns that document and can read the dataset.

## What the Timeline draws

The Timeline's `events` view applies a drawing rule to a class events dataset:

- every `is` label is drawn;
- `isNot` labels are not drawn;
- a model event is left out when a label names it in `modelEvent` (the label row's `modelEventId` matches the model row's `recordId`), or when an `isNot` label of the same event type overlaps its window.

Windows are half-open (`[windowStart, windowEnd)`), so windows that only touch end to end don't overlap; any overlap beyond touching counts (`windowsOverlap` and `isModelEventHidden` in [class-labels.ts](../../src/models/stores/seismic/class-labels.ts)). A hand-drawn "isNot" that straddles two model windows hides both. Two overlapping "is" labels, or an "is" label over a model event of the same type, are both drawn. A dataset with no `source` column draws every row.

## Security rules

The rules are in the `seismicDatasets` block of [firestore.rules](../../firestore.rules), tested in `firebase-test/`.

- **Dataset record**: read by students whose class is in `classes` and by teachers of its `defaultForClass`. A student or teacher in class `X` may create `class-X`, but a researcher may not. It is created only with the default fields (`ownerId` null, no teachers, `classes` and `defaultForClass` both the caller's class). A class member may read the path before it exists, so the check for the default dataset works. Datasets are not updated or deleted by clients.
- **Labels**: read by anyone who can read the dataset. Created with `labeledBy` equal to the caller, `classHash` equal to the caller's class, `version` 1, nothing edited or deleted, a window that ends after it starts, and a valid `modelEvent`. Updated only with `version` up by exactly one, and either as a delete (only `deletedBy`, `deletedAt` and `version` change) or an edit of the window, type or notes with `editedBy` set to the caller. Station fields, `kind`, `labeledBy`, `classHash`, `createdAt` and `modelEvent` can't change, and a deleted label can't change. Labels are never removed.
- Researchers may read but not write.

In `demo` mode and the other unsecured modes the rules are open, as for the rest of CLUE's Firestore data.

## Deploying

The client needs the `seismicDatasets` rules and the `labels` index deployed: it reads and writes these paths, and its label query needs the index. Without them the label reads fail, and a Wave Runner run finishes with model rows only.

## Not built yet

- Any way for a student to edit class events. The Timeline draws them but can't change them, and tables, data cards and graphs show them read-only, so students can no longer edit the events in a table. The label service already has the add, edit and delete calls and the conflict errors; the editing interface that uses them is still to come.
- Datasets that a teacher creates, shares with other teachers, or chooses for a class. Every class uses its default dataset.
- A class record to choose the active dataset, and the trained models menu.
- Training a model from labels.
- The admin page for datasets, classes and models.
- Class events in group documents. Seismic tiles there show their saved copy and don't refresh it.
- A unit setting to turn read-only class events off. Every new run's events dataset is read-only.
