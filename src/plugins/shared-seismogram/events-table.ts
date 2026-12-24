import { addAttributeToDataSet, addCasesToDataSet, DataSet, IDataSet, newCaseId } from "../../models/data/data-set";
import { addEventNumberColumn, skipDeletedEventsInNumbering } from "./event-number-column";

export type EventSource = "model" | "student";

// A student's event is labeled "student" where a model's is labeled with the model's name.
const kModelLabelAttrName = "modelLabel";
const kStudentLabel = "student";

// `createdAt` is the seismic event database's field name (see `writeEvents` in seismic-event-service.ts),
// as an ISO string where Firestore keeps a Timestamp. Who made the event is left out: every column of
// a dataset can reach the AI summarizer and the de-identified learning packets.
const kStudentAttrNames = ["createdAt"];

/** The events table the Wave Runner fills and the Timeline draws, before it has any rows. */
export function createEventsDataSet(): IDataSet {
  const dataSet = DataSet.create();
  ["eventType", "windowStart", "windowEnd", "confidence", kModelLabelAttrName]
    .forEach(name => addAttributeToDataSet(dataSet, { name }));
  return dataSet;
}

export function getEventSource(dataSet: IDataSet, caseId: string): EventSource {
  const attr = dataSet.attrFromName(kModelLabelAttrName);
  return attr && dataSet.getStrValue(caseId, attr.id) === kStudentLabel ? "student" : "model";
}

export interface IStudentEventFields {
  windowStartMs: number;
  windowEndMs: number;
  eventType: string;
  createdAtMs: number;
}

/** Whether the table still has the columns the Timeline reads; a linked Table can rename or remove them. */
export function hasEventColumns(dataSet: IDataSet) {
  return ["windowStart", "windowEnd", "eventType"].every(name => !!dataSet.attrFromName(name));
}

/** The new row's case id, or undefined if the table has lost a column the Timeline reads. */
export function addStudentEvent(dataSet: IDataSet, fields: IStudentEventFields): string | undefined {
  if (!hasEventColumns(dataSet)) return undefined;
  // A table gets the student columns with its first student event.
  [kModelLabelAttrName, ...kStudentAttrNames].forEach(name => {
    if (!dataSet.attrFromName(name)) addAttributeToDataSet(dataSet, { name });
  });
  const iso = (ms: number) => new Date(ms).toISOString();
  const caseId = newCaseId();
  addCasesToDataSet(dataSet, [{
    __id__: caseId,
    windowStart: iso(fields.windowStartMs),
    windowEnd: iso(fields.windowEndMs),
    eventType: fields.eventType,
    [kModelLabelAttrName]: kStudentLabel,
    createdAt: iso(fields.createdAtMs)
  }]);
  addEventNumberColumn(dataSet);
  return caseId;
}

// Deleting keeps the row: a deleted model event is a student's judgment that the model was wrong.
const kDeletedAtAttrName = "deletedAt";

export function isEventDeleted(dataSet: IDataSet, caseId: string) {
  const attr = dataSet.attrFromName(kDeletedAtAttrName);
  return !!attr && !!dataSet.getStrValue(caseId, attr.id);
}

/** A table gets the `deletedAt` column with its first delete, as it gets the student columns. */
export function deleteEvent(dataSet: IDataSet, caseId: string, atMs: number) {
  if (!dataSet.attrFromName(kDeletedAtAttrName)) {
    addAttributeToDataSet(dataSet, { name: kDeletedAtAttrName });
    skipDeletedEventsInNumbering(dataSet);
  }
  dataSet.setCaseValues([{ __id__: caseId, [kDeletedAtAttrName]: new Date(atMs).toISOString() }]);
}
