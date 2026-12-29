export const kFlowchartTileType = "Flowchart";

export const kFlowchartDefaultHeight = 320;

export const kFlowchartShapes = ["rectangle", "diamond"] as const;
export type FlowchartShape = typeof kFlowchartShapes[number];

// Where a wire can attach to a shape: the middle of a rectangle's side, or a diamond's corner.
export const kFlowchartPoints = ["top", "right", "bottom", "left"] as const;
export type FlowchartPoint = typeof kFlowchartPoints[number];
export function isFlowchartPoint(value?: string | null): value is FlowchartPoint {
  return kFlowchartPoints.includes(value as FlowchartPoint);
}

// Which ends of a wire have an arrowhead.
export const kFlowchartArrows = ["none", "end", "both"] as const;
export type FlowchartArrows = typeof kFlowchartArrows[number];

/** One end of a wire: a shape and the point on it. */
export interface IWireEnd {
  node: string;
  point: FlowchartPoint;
}

export interface ISize {
  width: number;
  height: number;
}

export interface IFlowchartShapeInfo {
  name: string;
  minSize: ISize;
}

export const kFlowchartShapeInfo: Record<FlowchartShape, IFlowchartShapeInfo> = {
  rectangle: { name: "Rectangle", minSize: { width: 120, height: 60 } },
  diamond: { name: "Diamond", minSize: { width: 120, height: 80 } }
};

// The view's zoom limits and the toolbar's zoom step, as Sketch's and Dataflow's. The minimum is
// well below React Flow's default of 0.5, which leaves out shapes spread more than twice the
// canvas's width apart when fitting the view.
export const kFlowchartMinZoom = 0.1;
export const kFlowchartMaxZoom = 2;
export const kFlowchartZoomStep = 0.1;

// Where new shapes go (see nextNodePosition in flowchart-content.ts).
export const kFlowchartNewNodeOrigin = { x: 40, y: 40 };
export const kFlowchartNewNodeOffset = 20;
export const kFlowchartNewNodeSpots = 8;
