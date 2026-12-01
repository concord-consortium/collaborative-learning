import React from "react";
import classNames from "classnames";
import { NodeProps, NodeTypes } from "reactflow";
import { kFlowchartLabelFontSize, kFlowchartLabelLineHeight, layoutLabel } from "./flowchart-label";
import { FlowchartShape } from "./flowchart-types";

// The same look as the Drawing tile's shapes (see DefaultToolbarSettings and drawing-layer.tsx).
const kStroke = "#000000";
const kFill = "none";
const kStrokeWidth = 2;
const kSelectionColor = "#777";
const kSelectionPadding = 10;
const kSelectionStrokeWidth = 1.5;
// How far a selected shape's dashed border reaches outside it, including the border's line.
export const kSelectionMargin = kSelectionPadding + kSelectionStrokeWidth / 2;
const kSelectionDashArray = "10 5";

export interface IFlowchartNodeData {
  width: number;
  height: number;
  text: string;
}

interface IShapeProps {
  width: number;
  height: number;
}

// Each outline is inset by half the stroke width so the whole stroke stays inside the node.
const inset = kStrokeWidth / 2;

function RectangleOutline({ width, height }: IShapeProps) {
  return (
    <rect className="flowchart-shape-outline" x={inset} y={inset}
      width={Math.max(width - kStrokeWidth, 0)} height={Math.max(height - kStrokeWidth, 0)}
      stroke={kStroke} fill={kFill} strokeWidth={kStrokeWidth} />
  );
}

function DiamondOutline({ width, height }: IShapeProps) {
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

const kOutlines: Record<FlowchartShape, React.FC<IShapeProps>> = {
  rectangle: RectangleOutline,
  diamond: DiamondOutline
};

interface ILabelProps {
  shape: FlowchartShape;
  width: number;
  height: number;
  text: string;
}

/** The label's lines, centered in the shape. */
function Label({ shape, width, height, text }: ILabelProps) {
  const { lines } = layoutLabel(shape, text);
  if (!lines.length) return null;
  const middle = (lines.length - 1) / 2;
  return (
    <text className="flowchart-label" data-testid="flowchart-label" textAnchor="middle"
        dominantBaseline="central" fontSize={kFlowchartLabelFontSize} pointerEvents="none">
      {lines.map((line, i) =>
        <tspan key={i} x={width / 2} y={height / 2 + (i - middle) * kFlowchartLabelLineHeight}>
          {line}
        </tspan>
      )}
    </text>
  );
}

interface IShapeNodeProps extends NodeProps<IFlowchartNodeData> {
  shape: FlowchartShape;
}

function ShapeNode({ shape, data: { width, height, text }, selected }: IShapeNodeProps) {
  const Outline = kOutlines[shape];
  const pad = kSelectionPadding;
  return (
    <div className={classNames("flowchart-node", shape, { selected })}
        data-testid={`flowchart-node-${shape}`} style={{ width, height }}>
      {/* overflow is visible so the selection border can sit outside the shape, as in Drawing */}
      <svg width={width} height={height} overflow="visible">
        <Outline width={width} height={height} />
        <Label shape={shape} width={width} height={height} text={text} />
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
