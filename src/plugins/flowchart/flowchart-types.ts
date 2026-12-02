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

// Where new shapes go (see nextNodePosition in flowchart-content.ts).
export const kFlowchartNewNodeOrigin = { x: 40, y: 40 };
export const kFlowchartNewNodeOffset = 20;
export const kFlowchartNewNodeSpots = 8;
