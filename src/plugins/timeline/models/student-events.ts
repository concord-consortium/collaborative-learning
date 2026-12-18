import { addAttributeToDataSet, DataSet, ICaseCreation, IDataSet } from "../../../models/data/data-set";
import { StationData } from "../../../../shared/seismic/seismic-types";
import { encodeLocation, getStationPrefix } from "../../../../shared/seismic/station-addressing";

export const kStudentEventsDataSetName = "Student Events";

// The field names and station encodings of the seismic event database's records (see `writeEvents`
// in seismic-event-service.ts), not their exact shape: there is no `model` or `confidence`, and
// `source` is added. `createdBy` is the CLUE user id, where `writeEvents` stores the Firebase auth
// uid. Times are ISO strings, as in the Wave Runner's events table; Firestore keeps Timestamps.
const kAttrNames = [
  "windowStart", "windowEnd", "eventType", "station", "location", "channel",
  "source", "createdBy", "createdAt"
];

export interface IStudentEventFields {
  windowStartMs: number;
  windowEndMs: number;
  eventType: string;
  station: StationData;
  createdBy: string;
  createdAtMs: number;
}

// A duplicated tile or a retitled table renames the table, so it is known by a column the model's
// table doesn't have, and the name is only its title.
export function isStudentEventsDataSet(dataSet: IDataSet) {
  return !!dataSet.attrFromName("createdBy");
}

export function createStudentEventsDataSet(): IDataSet {
  const dataSet = DataSet.create({ name: kStudentEventsDataSetName });
  kAttrNames.forEach(name => addAttributeToDataSet(dataSet, { name }));
  return dataSet;
}

export function studentEventCase(fields: IStudentEventFields): ICaseCreation {
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    windowStart: iso(fields.windowStartMs),
    windowEnd: iso(fields.windowEndMs),
    eventType: fields.eventType,
    station: getStationPrefix(fields.station),
    location: encodeLocation(fields.station.location),
    channel: fields.station.channel,
    source: "student",
    createdBy: fields.createdBy,
    createdAt: iso(fields.createdAtMs)
  };
}
