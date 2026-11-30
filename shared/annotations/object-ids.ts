/**
 * The composite ids an annotation endpoint uses to name a thing inside a tile that has no id of
 * its own: a table cell, a graph dot, a movable line's handles and equation, a plotted pair of
 * variables. Both the client (which creates them) and the AI summarizer (which reads them back out
 * of a document's annotations) need the format, so it is defined here rather than in either -- a
 * regex copied into the summarizer is a second definition that nothing keeps in step with this one.
 */

export function getCellId(caseId: string, attributeId: string) {
  return `cell:{${caseId}}:{${attributeId}}`;
}

const cellIdRegEx = /^cell:{(.+)}:{(.+)}$/;
export function decipherCellId(cellId: string) {
  const match = cellId.match(cellIdRegEx);
  if (match && match.length === 3) {
    const caseId = match[1];
    const attributeId = match[2];
    return { caseId, attributeId };
  }
  return {};
}

export function getDotId(caseId: string, xAttributeId: string, yAttributeId: string) {
  return `dot:{${caseId}}:{${xAttributeId}}:{${yAttributeId}}`;
}

const dotIdRegEx = /^dot:{(.+)}:{(.+)}:{(.+)}$/;
export function decipherDotId(dotId: string) {
  const match = dotId.match(dotIdRegEx);
  if (match && match.length === 4) {
    const caseId = match[1];
    const xAttributeId = match[2];
    const yAttributeId = match[3];
    return { caseId, xAttributeId, yAttributeId };
  }
  return {};
}

export function getMovableLineAnnotationId(
  lineKey: string, type: "handle" | "equation", position?: "lower" | "upper"
) {
  return position ? `movable_line_${type}:${lineKey}:${position}` : `movable_line_${type}:${lineKey}`;
}

// The key is `JSON.stringify(subPlotKey)`, which can hold colons and quotes of its own, so the
// position is taken off the end rather than by counting separators.
const movableLineHandleIdRegEx = /^movable_line_handle:(.+):(lower|upper)$/;
const movableLineEquationIdRegEx = /^movable_line_equation:(.+)$/;
export function decipherMovableLineAnnotationId(objectId: string) {
  const handle = objectId.match(movableLineHandleIdRegEx);
  if (handle) {
    return { lineKey: handle[1], position: handle[2] as "lower" | "upper" };
  }
  const equation = objectId.match(movableLineEquationIdRegEx);
  if (equation) {
    return { lineKey: equation[1] };
  }
  return {};
}

export function getPlottedVariablesId(xVariableId: string, yVariableId: string) {
  return `var:{${xVariableId}}:{${yVariableId}}`;
}

const plottedVariablesIdRegEx = /^var:{(.+)}:{(.+)}$/;
export function decipherPlottedVariablesId(id: string) {
  const match = id.match(plottedVariablesIdRegEx);
  if (match && match.length === 3) {
    const xVariableId = match[1];
    const yVariableId = match[2];
    return { xVariableId, yVariableId };
  }
  return {};
}
