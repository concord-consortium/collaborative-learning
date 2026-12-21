import { addAttributeToDataSet, IDataSet } from "../../models/data/data-set";

// The table shows an attribute's name as its column header, so this is the heading the student
// reads: "Event Number", as the story asks, not a camelCase key.
export const kEventNumberAttrName = "Event Number";

// The column numbers, in `windowStart` order, every row whose times both parse and whose type is
// non-empty. The formula language's date parsing agrees with luxon's on every ISO form, and differs
// only on formats a student would have to type on purpose, such as `Feb 1, 2026`.
//
// The Timeline numbers only the events it draws (see `events` in timeline-content.ts). In a dataset
// without class labels it draws every such row, so the two numberings match. Once class labels are
// in the dataset they can differ: the Timeline doesn't draw "isNot" label rows or the model events a
// label hides, but this column still counts them.
const kEventNumberFormula =
  `rank(windowStart, isDate(windowStart) and isDate(windowEnd) and eventType != "")`;

/**
 * Gives `dataSet` an "Event Number" column, first, holding each event's place in time order.
 *
 * It is a formula column, so the formula engine keeps it right on its own: nobody has to renumber
 * after a linked table adds, deletes or re-times an event, and a value typed over it is recomputed
 * away. That makes adding it a one-time structural change, and doing it twice would overwrite a
 * formula the student may have since edited.
 *
 * The formula is how the numbers stay right, not something the student wrote, so it is hidden: to
 * them the column is one of the event's values, like its type or its start time, and a table shows
 * it as an ordinary column.
 */
export function addEventNumberColumn(dataSet: IDataSet) {
  if (dataSet.attrFromName(kEventNumberAttrName)) return;

  addAttributeToDataSet(dataSet, { name: kEventNumberAttrName, formulaHidden: true },
                        dataSet.attributes[0]?.id);
  dataSet.attrFromName(kEventNumberAttrName)?.setFormula(kEventNumberFormula);
}
