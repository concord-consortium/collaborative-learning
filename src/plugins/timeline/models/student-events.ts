import { addAttributeToDataSet, DataSet, ICaseCreation, IDataSet } from "../../../models/data/data-set";
import { StationData } from "../../../../shared/seismic/seismic-types";
import { encodeLocation, getStationPrefix } from "../../../../shared/seismic/station-addressing";

export const kStudentEventsDataSetName = "Student Events";

// The fields and encodings the seismic event database gives a model event (see `writeEvents` in
// seismic-event-service.ts), so moving these rows to Firestore changes where they are written,
// not their shape. Times are ISO strings, as in the Wave Runner's events table; Firestore keeps
// them as Timestamps.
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
