import { describeGeometryObject } from "./handle-geometry-tile";

const content = {
  type: "Geometry",
  objects: {
    p1: { id: "p1", type: "point", x: 1, y: 2 },
    p2: { id: "p2", type: "point", x: 3, y: 4, name: "B" },
    poly1: { id: "poly1", type: "polygon", points: ["p1", "p2"] },
    // Polygons can be drawn on points the tile never stored -- a linked table's, plotted.
    poly2: { id: "poly2", type: "polygon", points: ["c1:ay", "c2:ay", "gone:ay"] },
    poly3: { id: "poly3", type: "polygon", points: ["p1", "c2:ay"] },
    line1: { id: "line1", type: "line", point1: "p1", point2: "p2" }
  }
};

// A table linked into the geometry tile plots one point per case per attribute after the first:
// x comes from that first attribute, y from the attribute named in the point's id.
const linkedDataSet = {
  id: "ds1", name: "Trip", tileIds: ["table1", "g1"], numCases: 2, data: [],
  caseIds: ["c1", "c2"],
  attributes: [
    { id: "ax", name: "time", values: ["1", "2"] },
    { id: "ay", name: "distance", values: ["10", "24.5"] }
  ]
};

function describe_(objectId: string, objectType?: string, dataSets: any[] = [], tileContent: any = content) {
  return describeGeometryObject({
    tile: { id: "g1", content: tileContent }, objectId, objectType, dataSets, variables: []
  });
}

describe("describeGeometryObject", () => {
  it("names an unnamed point by its coordinates", () => {
    expect(describe_("p1", "point")).toBe("the point at (1, 2)");
  });

  it("uses the student's label for a named point", () => {
    expect(describe_("p2", "point")).toBe("point B at (3, 4)");
  });

  it("names a polygon by its vertex count", () => {
    expect(describe_("poly1", "polygon")).toBe("the polygon with 2 vertices");
  });

  it("names a segment by the points it joins", () => {
    expect(describe_("p1::p2", "segment")).toBe("the segment from (1, 2) to (3, 4)");
  });

  it("reports nothing for a segment whose points are gone", () => {
    expect(describe_("p1::deleted", "segment")).toBeUndefined();
  });

  it("reports nothing for a segment whose polygon was deleted", () => {
    const withoutPolygon = { type: "Geometry", objects: { p1: content.objects.p1, p2: content.objects.p2 } };
    expect(describe_("p1::p2", "segment", [], withoutPolygon)).toBeUndefined();
  });

  // Removing a vertex between two others closes the gap, which makes a new segment of the pair it
  // leaves adjacent and unmakes the two it had.
  it("reports nothing for a pair of vertices a polygon does not join", () => {
    const triangle = {
      type: "Geometry",
      objects: {
        p1: content.objects.p1, p2: content.objects.p2, p3: { id: "p3", type: "point", x: 5, y: 6 },
        poly: { id: "poly", type: "polygon", points: ["p1", "p2", "p3"] }
      }
    };
    expect(describe_("p1::p3", "segment", [], triangle)).toBe("the segment from (1, 2) to (5, 6)");
    expect(describe_("p2::p1", "segment", [], triangle)).toBe("the segment from (3, 4) to (1, 2)");
    const openPair = { ...triangle, objects: { ...triangle.objects, poly: undefined as any } };
    expect(describe_("p1::p3", "segment", [], openPair)).toBeUndefined();
  });

  it("names a line by the points it runs through", () => {
    expect(describe_("line1", "line")).toBe("the line through (1, 2) and (3, 4)");
  });

  it("reports nothing for an object the tile no longer holds", () => {
    expect(describe_("gone", "point")).toBeUndefined();
  });

  it("names a linked point by the row and column it comes from", () => {
    expect(describe_("c2:ay", "linkedPoint", [linkedDataSet]))
      .toBe("the point from row 2 of distance (24.5)");
  });

  it("reports nothing for a linked point from a data set this tile is not linked to", () => {
    const unlinked = { ...linkedDataSet, tileIds: ["table1"] };
    expect(describe_("c2:ay", "linkedPoint", [unlinked])).toBeUndefined();
  });

  it("reports nothing for a linked point whose value is not a number", () => {
    const text = {
      ...linkedDataSet,
      attributes: [linkedDataSet.attributes[0], { id: "ay", name: "distance", values: ["10", "far"] }]
    };
    expect(describe_("c2:ay", "linkedPoint", [text])).toBeUndefined();
  });

  // The first attribute is the x axis, never a point of its own.
  it("reports nothing for a linked point on the data set's first attribute", () => {
    expect(describe_("c2:ax", "linkedPoint", [linkedDataSet])).toBeUndefined();
  });

  it("names a segment between two linked table points", () => {
    expect(describe_("c1:ay::c2:ay", "segment", [linkedDataSet]))
      .toBe("the segment from (1, 10) to (2, 24.5)");
  });

  it("names a segment that joins a stored point to a linked one", () => {
    expect(describe_("p1::c2:ay", "segment", [linkedDataSet]))
      .toBe("the segment from (1, 2) to (2, 24.5)");
  });

  it("reports nothing for a segment on a linked point whose case is gone", () => {
    expect(describe_("c1:ay::gone:ay", "segment", [linkedDataSet])).toBeUndefined();
  });
});
