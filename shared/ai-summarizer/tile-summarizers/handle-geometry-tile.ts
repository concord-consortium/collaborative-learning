/**
 * The geometry tile has no summarizer of its own -- its content reaches the generic tile
 * description, which strips ids -- so these phrases have to stand alone: coordinates, not ids,
 * wherever the student has not named the object.
 */
import { AnnotationDescriberParams, NormalizedAttribute, NormalizedDataSet } from "../ai-summarizer-types";
import { finiteNumber } from "../ai-summarizer-utils";

export function describeGeometryObject(
  { tile, objectId, objectType, dataSets }: AnnotationDescriberParams
): string | undefined {
  const objects = tile?.content?.objects ?? {};
  const linked = linkedDataSets(tile, dataSets);

  if (objectType === "linkedPoint") {
    // A linked point's id is `caseId:attrId` -- the table's row and column, plotted.
    const [caseId, attributeId] = objectId.split(":");
    const point = linkedPoint(caseId, attributeId, linked);
    if (!point) { return undefined; }
    return `the point from row ${point.rowIndex + 1} of ${point.attribute.name} (${point.y})`;
  }

  if (objectType === "segment") {
    // A segment is not stored: it is derived from the polygon it belongs to, and its id is the two
    // point ids joined by `::`. So the points are what there is to name it by.
    const [from, to] = objectId.split("::");
    if (!joinedByAPolygon(objects, from, to)) { return undefined; }
    const p1 = pointCoords(from, objects, linked);
    const p2 = pointCoords(to, objects, linked);
    return p1 && p2 ? `the segment from ${p1} to ${p2}` : undefined;
  }

  const object = objects[objectId];
  if (!object) { return undefined; }

  switch (object.type) {
    case "point":
      return object.name
        ? `point ${object.name} at ${coords(object)}`
        : `the point at ${coords(object)}`;
    case "polygon": {
      const vertices = object.points?.length ?? 0;
      const named = object.name ? `polygon ${object.name}` : "the polygon";
      return `${named} with ${vertices} ${vertices === 1 ? "vertex" : "vertices"}`;
    }
    case "line": {
      const p1 = pointCoords(object.point1, objects, linked);
      const p2 = pointCoords(object.point2, objects, linked);
      return p1 && p2 ? `the line through ${p1} and ${p2}` : "the line";
    }
    default:
      return `${object.type ?? objectType ?? "object"} ${objectId}`;
  }
}

/**
 * A segment exists only as a side of some polygon -- two of its vertices, next to each other in
 * its point list. Deleting the polygon leaves those vertices behind unless they were selected too,
 * so the points alone cannot say whether there is still a segment drawn between them. The pair is
 * matched in either direction: which of the two comes first is an artifact of where the polygon's
 * point list happens to start.
 */
function joinedByAPolygon(objects: any, from: string, to: string): boolean {
  if (!from || !to) { return false; }
  return Object.values(objects ?? {}).some((object: any) => {
    if (object?.type !== "polygon") { return false; }
    const points: string[] = object.points ?? [];
    return points.some((point, index) => {
      const next = points[(index + 1) % points.length];
      return (point === from && next === to) || (point === to && next === from);
    });
  });
}

// Only the data sets linked to this tile put points on this board. Unlinking a table leaves its
// cases and attributes in the document, where a search across every data set would still find
// them and describe points the tile stopped drawing.
function linkedDataSets(tile: any, dataSets: NormalizedDataSet[]): NormalizedDataSet[] {
  return dataSets.filter(dataSet => dataSet.tileIds.includes(tile?.id));
}

interface LinkedPoint {
  attribute: NormalizedAttribute;
  rowIndex: number;
  x: number;
  y: number;
}

/**
 * The client plots one point per row per attribute *after* the first: x comes from the data set's
 * first attribute and y from the attribute named in the id, and it skips any pair that is not two
 * finite numbers. A point it skipped is not on the board, so neither is anything anchored to it.
 */
function linkedPoint(
  caseId: string, attributeId: string, linked: NormalizedDataSet[]
): LinkedPoint | undefined {
  const dataSet = linked.find(ds => ds.caseIds?.includes(caseId));
  const rowIndex = dataSet?.caseIds?.indexOf(caseId) ?? -1;
  if (!dataSet || rowIndex < 0) { return undefined; }

  const attributeIndex = dataSet.attributes.findIndex(attr => attr.id === attributeId);
  if (attributeIndex < 1) { return undefined; }
  const x = finiteNumber(dataSet.attributes[0]?.values[rowIndex]);
  const y = finiteNumber(dataSet.attributes[attributeIndex].values[rowIndex]);
  if (x === undefined || y === undefined) { return undefined; }
  return { attribute: dataSet.attributes[attributeIndex], rowIndex, x, y };
}

// A polygon or line can join a point the tile never stored: a linked table point, whose position
// the tile computes from the data set. Looking only in `objects` would report every such segment
// deleted.
function pointCoords(pointId: string, objects: any, linked: NormalizedDataSet[]): string | undefined {
  const stored = objects?.[pointId];
  if (stored) { return coords(stored); }

  const [caseId, attributeId] = (pointId ?? "").split(":");
  const point = linkedPoint(caseId, attributeId, linked);
  return point ? `(${point.x}, ${point.y})` : undefined;
}

function coords(point: any): string {
  return `(${point?.x ?? "?"}, ${point?.y ?? "?"})`;
}
