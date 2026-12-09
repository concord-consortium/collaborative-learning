import React from "react";
import { BaseEdge, EdgeProps, EdgeTypes, getSmoothStepPath, Position } from "reactflow";
import { kFlowchartShapeStyle, kSelectionColor } from "./flowchart-nodes";

// Where a loop's control points sit: how far out from its shape, and how far to each side.
const kLoopLength = 50;
const kLoopWidth = 30;
// A selected wire is drawn over a wide band in the selection color.
const kSelectionBandWidth = 10;
const kSelectionBandOpacity = 0.8;

// The direction a wire leaves a shape from each side.
const kOutward: Record<Position, { x: number, y: number }> = {
  [Position.Top]: { x: 0, y: -1 },
  [Position.Right]: { x: 1, y: 0 },
  [Position.Bottom]: { x: 0, y: 1 },
  [Position.Left]: { x: -1, y: 0 }
};

/** A loop that leaves a point on a shape and comes back to it, outside the shape. */
function loopPath(x: number, y: number, position: Position) {
  const out = kOutward[position];
  // Sideways to the outward direction, for the loop's width.
  const side = { x: -out.y, y: out.x };
  const tip = { x: x + out.x * kLoopLength, y: y + out.y * kLoopLength };
  const c1 = { x: tip.x + side.x * kLoopWidth, y: tip.y + side.y * kLoopWidth };
  const c2 = { x: tip.x - side.x * kLoopWidth, y: tip.y - side.y * kLoopWidth };
  return `M ${x},${y} C ${c1.x},${c1.y} ${c2.x},${c2.y} ${x},${y}`;
}

/**
 * A wire, drawn with React Flow's right-angled path (which doesn't route around shapes), or as a
 * loop when both ends are on the same point.
 */
function FlowchartWire({
  source, target, sourceHandleId, targetHandleId, sourceX, sourceY, targetX, targetY,
  sourcePosition, targetPosition, markerStart, markerEnd, selected
}: EdgeProps) {
  const isLoop = source === target && sourceHandleId === targetHandleId;
  const path = isLoop
    ? loopPath(sourceX, sourceY, sourcePosition)
    : getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition })[0];
  return (
    <>
      {selected &&
        <path d={path} fill="none" stroke={kSelectionColor}
          strokeWidth={kSelectionBandWidth} strokeOpacity={kSelectionBandOpacity} strokeLinecap="round"
          pointerEvents="none" />
      }
      <BaseEdge path={path} markerStart={markerStart} markerEnd={markerEnd}
        style={{ stroke: kFlowchartShapeStyle.stroke, strokeWidth: kFlowchartShapeStyle.strokeWidth }} />
    </>
  );
}

// Defined once, outside any component, for the same reason as kFlowchartNodeTypes.
export const kFlowchartEdgeTypes: EdgeTypes = {
  wire: FlowchartWire
};
