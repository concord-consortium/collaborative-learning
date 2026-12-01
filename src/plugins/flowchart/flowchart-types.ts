export const kFlowchartTileType = "Flowchart";

export const kFlowchartDefaultHeight = 320;

export type FlowchartShape = "rectangle" | "diamond";
export const kFlowchartShapes: FlowchartShape[] = ["rectangle", "diamond"];

export interface IFlowchartSize { width: number; height: number; }

// The smallest a shape can be.
export const kFlowchartMinSize: Record<FlowchartShape, IFlowchartSize> = {
  rectangle: { width: 120, height: 60 },
  diamond: { width: 120, height: 80 }
};

// New shapes go at the first free spot on a diagonal starting at kFlowchartNewNodeOrigin, each
// spot this far from the last, so shapes added one after another don't sit on top of each other.
export const kFlowchartNewNodeOrigin = { x: 40, y: 40 };
export const kFlowchartNewNodeOffset = 20;
export const kFlowchartNewNodeSpots = 8;
