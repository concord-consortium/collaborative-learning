import React from "react";
import { BaseEdge, EdgeLabelRenderer, EdgeProps, EdgeTypes, getSmoothStepPath, Position } from "reactflow";
import { defaultFontSize, defaultFontStack } from "../../../components/constants";
import { kFlowchartLabelLineHeight, layoutWireLabel } from "../flowchart-label";
import { IFlowchartLabelEditor, kFlowchartShapeStyle, kSelectionColor, LabelTextArea } from "./flowchart-nodes";

export interface IFlowchartWireData {
  text: string;
  // Given while the label is being edited, which shows a text box in place of the label.
  editor?: IFlowchartLabelEditor;
  // Starts editing the label, from a double-click on it. Left out when the label can't be edited.
  onStartEdit?: () => void;
}

// Where a loop's control points sit: how far out from its shape, and how far to each side.
const kLoopLength = 50;
const kLoopWidth = 30;
// The narrowest the text box for a wire's label gets, so there's room for the cursor when it's empty.
const kMinEditorWidth = 20;
// A little more room than the widest line, so the text box doesn't wrap it again.
const kEditorWidthSlack = 2;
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

/**
 * A loop that leaves a point on a shape and comes back to it, outside the shape, and the loop's
 * midpoint, for its label.
 */
function loopPath(x: number, y: number, position: Position): [path: string, midX: number, midY: number] {
  const out = kOutward[position];
  // Sideways to the outward direction, for the loop's width.
  const side = { x: -out.y, y: out.x };
  const tip = { x: x + out.x * kLoopLength, y: y + out.y * kLoopLength };
  const c1 = { x: tip.x + side.x * kLoopWidth, y: tip.y + side.y * kLoopWidth };
  const c2 = { x: tip.x - side.x * kLoopWidth, y: tip.y - side.y * kLoopWidth };
  // The curve's halfway point: the control points' sideways offsets cancel out, leaving a point
  // three quarters of the way from the shape out to the tip.
  const mid = { x: x + out.x * kLoopLength * 0.75, y: y + out.y * kLoopLength * 0.75 };
  return [`M ${x},${y} C ${c1.x},${c1.y} ${c2.x},${c2.y} ${x},${y}`, mid.x, mid.y];
}

/**
 * A wire, drawn with React Flow's right-angled path (which doesn't route around shapes), or as a
 * loop when both ends are on the same point. Its label, if it has one, sits at its midpoint.
 */
function FlowchartWire({
  source, target, sourceHandleId, targetHandleId, sourceX, sourceY, targetX, targetY,
  sourcePosition, targetPosition, markerStart, markerEnd, selected, data
}: EdgeProps<IFlowchartWireData>) {
  const isLoop = source === target && sourceHandleId === targetHandleId;
  const [path, labelX, labelY] = isLoop
    ? loopPath(sourceX, sourceY, sourcePosition)
    : getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const { text = "", editor, onStartEdit } = data ?? {};

  const editorLayout = (current: string) => {
    const { lines, size } = layoutWireLabel(current);
    return {
      width: Math.max(size.width, kMinEditorWidth) + kEditorWidthSlack,
      height: Math.max(lines.length, 1) * kFlowchartLabelLineHeight
    };
  };
  return (
    <>
      {selected &&
        <path d={path} fill="none" stroke={kSelectionColor}
          strokeWidth={kSelectionBandWidth} strokeOpacity={kSelectionBandOpacity} strokeLinecap="round"
          pointerEvents="none" />
      }
      <BaseEdge path={path} markerStart={markerStart} markerEnd={markerEnd}
        style={{ stroke: kFlowchartShapeStyle.stroke, strokeWidth: kFlowchartShapeStyle.strokeWidth }} />
      {(text || editor) &&
        // Drawn as HTML above the canvas, centered on the midpoint. React Flow leaves it out of
        // pointer events, so it only takes them when it can be edited.
        <EdgeLabelRenderer>
          <div className="flowchart-wire-label nodrag nopan" data-testid="flowchart-wire-label"
              onDoubleClick={onStartEdit}
              style={{
                transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
                pointerEvents: onStartEdit || editor ? "all" : "none",
                fontFamily: defaultFontStack,
                fontSize: defaultFontSize,
                lineHeight: `${kFlowchartLabelLineHeight}px`
              }}>
            {editor
              ? <LabelTextArea text={text} editor={editor} ariaLabel="Wire label" layout={editorLayout} />
              : layoutWireLabel(text).lines.join("\n")
            }
          </div>
        </EdgeLabelRenderer>
      }
    </>
  );
}

// Defined once, outside any component, for the same reason as kFlowchartNodeTypes.
export const kFlowchartEdgeTypes: EdgeTypes = {
  wire: FlowchartWire
};
