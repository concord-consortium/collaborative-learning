export const kFlowchartTileType = "Flowchart";

export const kFlowchartDefaultHeight = 320;

export const kFlowchartShapes = ["rectangle", "diamond"] as const;
export type FlowchartShape = typeof kFlowchartShapes[number];

export interface ISize {
  width: number;
  height: number;
}

// The smallest a shape can be.
export const kFlowchartMinSize: Record<FlowchartShape, ISize> = {
  rectangle: { width: 120, height: 60 },
  diamond: { width: 120, height: 80 }
};

// Where new shapes go (see nextNodePosition in flowchart-content.ts).
export const kFlowchartNewNodeOrigin = { x: 40, y: 40 };
export const kFlowchartNewNodeOffset = 20;
export const kFlowchartNewNodeSpots = 8;
