import { AnnotationDescriberParams, NormalizedVariable, TileHandlerParams } from "../ai-summarizer-types";
import { usedValueAndUnit } from "../ai-summarizer-utils";
import { drawingToTable } from "./drawing-to-table";

// There is an alternative drawing tile handler in `ai-summarizer.ts` that outputs the SVG of the
// drawing, which can be used in contexts where it is possible to import React libraries. That one
// names nothing: each object's id is passed to the renderer as a React key and never reaches the
// markup, so the path it serves cannot be cited object by object the way this one can.
export function handleDrawingTile({ tile }: TileHandlerParams): string|undefined {
  if (tile.model.content.type !== "Drawing") { return undefined; }
  try {
    return drawingToTable(tile.model.content);
  } catch (error) {
    // Whatever is wrong with this drawing, it must cost the reader this tile and no more. Nothing
    // guards the handler loop in tileSummary, so anything thrown here propagates all the way out of
    // documentSummarizer and the whole document's summary is lost — every other tile with it. The
    // shapes a stored drawing can take are not worth enumerating; failing to one sentence is.
    console.error("Error summarizing drawing tile:", error, tile);
    return "This tile contains a malformed drawing.";
  }
}

/**
 * The id is part of the phrase on purpose: drawing-to-table.ts prints an `id` column for every
 * shape, so a reader can take the id from a sparrow straight to the row describing the shape.
 */
export function describeDrawingObject(
  { tile, objectId, objectType, variables }: AnnotationDescriberParams
): string | undefined {
  const object = findDrawingObject(tile?.content?.objects, objectId);
  if (!object) { return undefined; }
  // A chip's own id says nothing; the variable it shows is the whole of what the student sees on
  // it, and a reader given the id would take it for the variable's.
  if (object.type === "variable") { return variableChipPhrase(object, variables); }
  const kind = object.type ?? objectType ?? "object";
  const text = typeof object.text === "string" && object.text.trim() ? ` reading "${object.text}"` : "";
  return `${kind} ${objectId}${text}`;
}

function variableChipPhrase(object: any, variables: NormalizedVariable[]): string {
  const variable = variables.find(candidate => candidate.id === object.variableId);
  const name = variable?.displayName || variable?.name || object.variableId || object.id;
  const { value, unit } = variable ? usedValueAndUnit(variable) : {};
  const amount = value !== undefined ? ` (${value}${unit ? ` ${unit}` : ""})` : "";
  return `the variable chip for ${name}${amount}`;
}

// Grouping moves a shape into its group's own `objects` array without changing its id, and the
// tile keeps drawing it and keeps it annotatable, so the search has to follow groups down or a
// sparrow on a grouped shape would be reported deleted. Mirrors the client's `objectMap`.
function findDrawingObject(objects: unknown, objectId: string): any {
  if (!Array.isArray(objects)) { return undefined; }
  for (const candidate of objects) {
    if (candidate?.id === objectId) { return candidate; }
    const nested = findDrawingObject(candidate?.objects, objectId);
    if (nested) { return nested; }
  }
  return undefined;
}
