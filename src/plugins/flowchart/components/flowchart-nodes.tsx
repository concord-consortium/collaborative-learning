import React from "react";
import classNames from "classnames";
import { NodeProps, NodeTypes } from "reactflow";
import { FlowchartShape, ISize } from "../flowchart-types";

// How a shape's outline is drawn. The toolbar's shape icons use it too, so they match.
export const kFlowchartShapeStyle = { stroke: "#000000", fill: "none", strokeWidth: 2 };
const { stroke: kStroke, fill: kFill, strokeWidth: kStrokeWidth } = kFlowchartShapeStyle;
const kSelectionColor = "#777";
const kSelectionPadding = 10;
const kSelectionStrokeWidth = 1.5;
const kSelectionDashArray = "10 5";

// A shape node's React Flow data: the size to draw it at.
export type IFlowchartNodeData = ISize;

// Each outline is inset by half the stroke width so the whole stroke stays inside the node.
const inset = kStrokeWidth / 2;

function RectangleOutline({ width, height }: ISize) {
  return (
    <rect className="flowchart-shape-outline" x={inset} y={inset}
      width={Math.max(width - kStrokeWidth, 0)} height={Math.max(height - kStrokeWidth, 0)}
      stroke={kStroke} fill={kFill} strokeWidth={kStrokeWidth} />
  );
}

function DiamondOutline({ width, height }: ISize) {
  const points = [
    [width / 2, inset],
    [width - inset, height / 2],
    [width / 2, height - inset],
    [inset, height / 2]
  ].map(([x, y]) => `${x},${y}`).join(" ");
  return (
    // Round joins, since mitered ones would stick out past the node's edges at the points.
    <polygon className="flowchart-shape-outline" points={points}
      stroke={kStroke} fill={kFill} strokeWidth={kStrokeWidth} strokeLinejoin="round" />
  );
}

const kOutlines: Record<FlowchartShape, React.FC<ISize>> = {
  rectangle: RectangleOutline,
  diamond: DiamondOutline
};

interface IShapeNodeProps extends NodeProps<IFlowchartNodeData> {
  shape: FlowchartShape;
}

function ShapeNode({ shape, data: { width, height }, selected }: IShapeNodeProps) {
  const Outline = kOutlines[shape];
  const pad = kSelectionPadding;
  return (
    <div className={classNames("flowchart-node", shape, { selected })}
        data-testid={`flowchart-node-${shape}`} style={{ width, height }}>
      {/* overflow is visible so the selection border can sit outside the shape */}
      <svg width={width} height={height} overflow="visible">
        <Outline width={width} height={height} />
        {selected &&
          <rect className="flowchart-selection-box" data-testid="flowchart-selection-box"
            x={-pad} y={-pad} width={width + 2 * pad} height={height + 2 * pad}
            fill="none" stroke={kSelectionColor} strokeWidth={kSelectionStrokeWidth}
            strokeDasharray={kSelectionDashArray} pointerEvents="none" />
        }
      </svg>
    </div>
  );
}

export function RectangleNode(props: NodeProps<IFlowchartNodeData>) {
  return <ShapeNode {...props} shape="rectangle" />;
}

export function DiamondNode(props: NodeProps<IFlowchartNodeData>) {
  return <ShapeNode {...props} shape="diamond" />;
}

// Defined once, outside any component: React Flow warns (and re-mounts every node) when it gets
// a new nodeTypes object on each render. The keys match FlowchartShape, so a shape's name is its
// React Flow node type.
export const kFlowchartNodeTypes: NodeTypes & Record<FlowchartShape, unknown> = {
  rectangle: RectangleNode,
  diamond: DiamondNode
};
