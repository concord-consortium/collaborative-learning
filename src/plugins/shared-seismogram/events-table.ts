import { addAttributeToDataSet, addCasesToDataSet, DataSet, IDataSet, newCaseId } from "../../models/data/data-set";
import { addEventNumberColumn } from "./event-number-column";

export type EventSource = "model" | "student";

// A student's event is labeled "student" where a model's is labeled with the model's name.
const kModelLabelAttrName = "modelLabel";
const kStudentLabel = "student";

// A student event's columns use the seismic event database's field names (see `writeEvents` in
// seismic-event-service.ts). `createdBy` is the CLUE user id, where `writeEvents` stores the
// Firebase auth uid. Times are ISO strings; Firestore keeps Timestamps.
const kStudentAttrNames = ["createdBy", "createdAt"];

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
  createdBy: string;
  createdAtMs: number;
}

/** The new row's case id, or undefined if the table has lost a column the Timeline reads. */
export function addStudentEvent(dataSet: IDataSet, fields: IStudentEventFields): string | undefined {
  if (["windowStart", "windowEnd", "eventType"].some(name => !dataSet.attrFromName(name))) return undefined;
  // A table made before student events existed has none of their columns.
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
    createdBy: fields.createdBy,
    createdAt: iso(fields.createdAtMs)
  }]);
  addEventNumberColumn(dataSet);
  return caseId;
}
