export const kFlowchartTileType = "Flowchart";

export const kFlowchartDefaultHeight = 320;

export type FlowchartShape = "rectangle" | "diamond";
export const kFlowchartShapes: FlowchartShape[] = ["rectangle", "diamond"];

// The smallest a shape can be.
export const kFlowchartMinSize: Record<FlowchartShape, { width: number, height: number }> = {
  rectangle: { width: 120, height: 60 },
  diamond: { width: 120, height: 80 }
};

// A shape grows wider with its label up to this width, then the label wraps and the shape grows
// taller. A single word too long to fit makes the shape wider still.
export const kFlowchartMaxWrapWidth = 240;

// New shapes go at the first free spot on a diagonal starting at kFlowchartNewNodeOrigin, each
// spot this far from the last, so shapes added one after another don't sit on top of each other.
export const kFlowchartNewNodeOrigin = { x: 40, y: 40 };
export const kFlowchartNewNodeOffset = 20;
export const kFlowchartNewNodeSpots = 8;
