import { addAttributeToDataSet, addCasesToDataSet, DataSet, IDataSet } from "../../models/data/data-set";
import { ClassEventRecord } from "../../models/stores/seismic/class-event-edits";
import { ClassLabel, isLiveLabel } from "../../models/stores/seismic/class-labels";
import { addEventNumberColumn } from "./event-number-column";

export const kEventTypeAttrName = "eventType";
export const kWindowStartAttrName = "windowStart";
export const kWindowEndAttrName = "windowEnd";
/** "model" for an event a model detected, "class" for a label the class made. */
export const kSourceAttrName = "source";
/** "is" or "isNot" for a label row; empty for a model row. */
export const kKindAttrName = "kind";
export const kNotesAttrName = "notes";
export const kConfidenceAttrName = "confidence";
export const kModelLabelAttrName = "modelLabel";
export const kModelIdAttrName = "modelId";
export const kLabelVersionAttrName = "labelVersion";
/** A label row's `modelEvent.eventId`; empty when the label doesn't reference a model event. */
export const kModelEventIdAttrName = "modelEventId";
/**
 * The id of the record a row was made from: the model event's id for a model row, the label id for a
 * label row. A copy of the dataset gets new case ids, so rows are matched to records by this column.
 */
export const kRecordIdAttrName = "recordId";

/** The `source` of a model event row. */
export const kModelSource = "model";
/** The `source` of a class label row. */
export const kClassSource = "class";

export interface ModelEventRow {
  eventId: string;
  modelId: string;
  modelLabel: string;
  windowStart: number;
  windowEnd: number;
  eventType: string;
  confidence: number;
}

const kVisibleAttrNames = [
  kEventTypeAttrName, kWindowStartAttrName, kWindowEndAttrName, kSourceAttrName, kKindAttrName, kNotesAttrName,
  kConfidenceAttrName, kModelLabelAttrName
];
const kHiddenAttrNames = [kModelIdAttrName, kLabelVersionAttrName, kModelEventIdAttrName, kRecordIdAttrName];

/** Creates the read-only dataset that holds a model's events together with the class's labels. */
export function createClassEventsDataSet(): IDataSet {
  const dataSet = DataSet.create();
  kVisibleAttrNames.forEach(name => addAttributeToDataSet(dataSet, { name }));
  kHiddenAttrNames.forEach(name => addAttributeToDataSet(dataSet, { name, hidden: true }));
  addEventNumberColumn(dataSet);
  dataSet.setReadOnly(true);
  return dataSet;
}

export function isClassEventsDataSet(dataSet: IDataSet | undefined): boolean {
  return !!dataSet && !!dataSet.readOnly && !!dataSet.attrFromName(kSourceAttrName);
}

/**
 * The id of the record a row was made from. Datasets saved without the record id column fall back to
 * the case id, which was the record id when the rows were created.
 */
export function getRecordId(dataSet: IDataSet, caseId: string): string {
  const attrId = dataSet.attrFromName(kRecordIdAttrName)?.id;
  return (attrId && dataSet.getStrValue(caseId, attrId)) || caseId;
}

const toIso = (ms: number) => new Date(ms).toISOString();

/**
 * The record a row was made from, as an edit needs it: the model event, or the label at the version the
 * row shows. Undefined for a row of a dataset without a source column, or one missing an id or a time.
 */
export function getClassEventRecord(dataSet: IDataSet, caseId: string): ClassEventRecord | undefined {
  const str = (name: string) => {
    const attrId = dataSet.attrFromName(name)?.id;
    return attrId ? dataSet.getStrValue(caseId, attrId) : "";
  };
  const windowStart = Date.parse(str(kWindowStartAttrName));
  const windowEnd = Date.parse(str(kWindowEndAttrName));
  const eventType = str(kEventTypeAttrName);
  if (isNaN(windowStart) || isNaN(windowEnd) || !eventType) return;
  const recordId = getRecordId(dataSet, caseId);
  const source = str(kSourceAttrName);
  if (source === kModelSource) {
    const modelId = str(kModelIdAttrName);
    if (!modelId) return;
    return { source: "model", modelId, eventId: recordId, eventType, windowStart, windowEnd };
  }
  if (source === kClassSource) {
    const version = Number(str(kLabelVersionAttrName));
    if (!str(kLabelVersionAttrName) || isNaN(version)) return;
    return {
      source: "class", labelId: recordId, version, eventType, windowStart, windowEnd, notes: str(kNotesAttrName)
    };
  }
}

/** Adds one row per model event; the case id and the record id are the event id. */
export function addModelEventRows(dataSet: IDataSet, rows: ModelEventRow[]) {
  addCasesToDataSet(dataSet, rows.map(row => ({
    __id__: row.eventId,
    [kEventTypeAttrName]: row.eventType,
    [kWindowStartAttrName]: toIso(row.windowStart),
    [kWindowEndAttrName]: toIso(row.windowEnd),
    [kSourceAttrName]: kModelSource,
    [kKindAttrName]: "",
    [kNotesAttrName]: "",
    [kConfidenceAttrName]: row.confidence,
    [kModelLabelAttrName]: row.modelLabel,
    [kModelIdAttrName]: row.modelId,
    [kLabelVersionAttrName]: "",
    [kModelEventIdAttrName]: "",
    [kRecordIdAttrName]: row.eventId
  })));
}

function labelValues(label: ClassLabel): Record<string, string | number> {
  return {
    [kEventTypeAttrName]: label.eventType,
    [kWindowStartAttrName]: toIso(label.windowStart),
    [kWindowEndAttrName]: toIso(label.windowEnd),
    [kSourceAttrName]: kClassSource,
    [kKindAttrName]: label.kind,
    [kNotesAttrName]: label.notes,
    [kConfidenceAttrName]: "",
    [kModelLabelAttrName]: "",
    [kModelIdAttrName]: "",
    [kLabelVersionAttrName]: label.version,
    [kModelEventIdAttrName]: label.modelEvent?.eventId ?? "",
    [kRecordIdAttrName]: label.id
  };
}

/**
 * Brings the label rows of `dataSet` in line with `labels`: adds rows for live labels it lacks, updates
 * the values that changed in place, and removes label rows whose label is gone or deleted. Rows are
 * matched to labels by record id (see `getRecordId`). Model rows are never touched. Returns true if
 * anything changed.
 */
export function applyLabelsToDataSet(dataSet: IDataSet, labels: ClassLabel[]): boolean {
  const live = labels.filter(isLiveLabel);
  const liveIds = new Set(live.map(label => label.id));
  const sourceAttrId = dataSet.attrFromName(kSourceAttrName)?.id;
  if (!sourceAttrId) return false;

  /** The case id of each label row, by label id. */
  const caseIdForLabel = new Map<string, string>();
  const toRemove: string[] = [];
  dataSet.cases.forEach(({ __id__ }) => {
    if (dataSet.getValue(__id__, sourceAttrId) !== kClassSource) return;
    const labelId = getRecordId(dataSet, __id__);
    caseIdForLabel.set(labelId, __id__);
    if (!liveIds.has(labelId)) toRemove.push(__id__);
  });

  let changed = false;

  const toAdd = live.filter(label => !caseIdForLabel.has(label.id));
  if (toAdd.length) {
    addCasesToDataSet(dataSet, toAdd.map(label => ({ __id__: label.id, ...labelValues(label) })));
    changed = true;
  }

  live.forEach(label => {
    const caseId = caseIdForLabel.get(label.id);
    if (!caseId) return;
    const values: Record<string, string | number> = {};
    Object.entries(labelValues(label)).forEach(([name, value]) => {
      const attrId = dataSet.attrFromName(name)?.id;
      if (!attrId) return;
      const current = dataSet.getValue(caseId, attrId);
      if (String(current ?? "") !== String(value)) values[attrId] = value;
    });
    if (Object.keys(values).length) {
      dataSet.setCanonicalCaseValues([{ __id__: caseId, ...values }]);
      changed = true;
    }
  });

  if (toRemove.length) {
    dataSet.removeCases(toRemove);
    changed = true;
  }
  return changed;
}
