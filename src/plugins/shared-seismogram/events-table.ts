import { addAttributeToDataSet, addCasesToDataSet, DataSet, IDataSet } from "../../models/data/data-set";
import { addEventNumberColumn } from "./event-number-column";

export const kEventSourceAttrName = "source";
export type EventSource = "model" | "student";

// A student event's columns use the seismic event database's field names (see `writeEvents` in
// seismic-event-service.ts). `createdBy` is the CLUE user id, where `writeEvents` stores the
// Firebase auth uid. Times are ISO strings; Firestore keeps Timestamps.
const kStudentAttrNames = ["createdBy", "createdAt"];

/** The events table the Wave Runner fills and the Timeline draws, before it has any rows. */
export function createEventsDataSet(): IDataSet {
  const dataSet = DataSet.create();
  ["eventType", "windowStart", "windowEnd", "confidence", "modelLabel", kEventSourceAttrName]
    .forEach(name => addAttributeToDataSet(dataSet, { name }));
  return dataSet;
}

/** Rows without a source predate the column, when every row came from the model. */
export function getEventSource(dataSet: IDataSet, caseId: string): EventSource {
  const attr = dataSet.attrFromName(kEventSourceAttrName);
  return attr && dataSet.getStrValue(caseId, attr.id) === "student" ? "student" : "model";
}

export interface IStudentEventFields {
  windowStartMs: number;
  windowEndMs: number;
  eventType: string;
  createdBy: string;
  createdAtMs: number;
}

export function addStudentEvent(dataSet: IDataSet, fields: IStudentEventFields) {
  // A table made before student events existed has none of their columns.
  [kEventSourceAttrName, ...kStudentAttrNames].forEach(name => {
    if (!dataSet.attrFromName(name)) addAttributeToDataSet(dataSet, { name });
  });
  const iso = (ms: number) => new Date(ms).toISOString();
  addCasesToDataSet(dataSet, [{
    windowStart: iso(fields.windowStartMs),
    windowEnd: iso(fields.windowEndMs),
    eventType: fields.eventType,
    [kEventSourceAttrName]: "student",
    createdBy: fields.createdBy,
    createdAt: iso(fields.createdAtMs)
  }]);
  addEventNumberColumn(dataSet);
}
