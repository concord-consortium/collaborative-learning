export const kFlowchartTileType = "Flowchart";

export const kFlowchartDefaultHeight = 320;

export type FlowchartShape = "rectangle" | "diamond";
export const kFlowchartShapes: FlowchartShape[] = ["rectangle", "diamond"];

// Size of a shape with no text in it. Shapes will grow to fit their text later.
export const kFlowchartMinSize: Record<FlowchartShape, { width: number, height: number }> = {
  rectangle: { width: 120, height: 60 },
  diamond: { width: 120, height: 80 }
};

// Where a new shape goes when no position is given, and how far each later one is shifted,
// so shapes added one after another don't sit exactly on top of each other.
export const kFlowchartNewNodeOrigin = { x: 40, y: 40 };
export const kFlowchartNewNodeOffset = 20;
// After this many shifts the next shape starts back at the origin.
export const kFlowchartNewNodeCascade = 8;
