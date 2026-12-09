import React from "react";
import { BaseEdge, EdgeLabelRenderer, EdgeProps, EdgeTypes, getSmoothStepPath, Position } from "reactflow";
import { defaultFontSize, defaultFontStack } from "../../../components/constants";
import { kFlowchartLabelLineHeight, layoutWireLabel } from "../flowchart-label";
import { IFlowchartLabelEditor, kFlowchartShapeStyle, kSelectionColor, LabelEditor } from "./flowchart-nodes";

export interface IFlowchartWireData {
  text: string;
  editor?: IFlowchartLabelEditor;
}

// Where a loop's control points sit: how far out from its shape, and how far to each side.
const kLoopLength = 50;
const kLoopWidth = 30;
// The space between a loop's far end and its label.
const kLoopLabelGap = 4;
// The narrowest the text box for a wire's label gets, so there's room for the cursor when it's empty.
const kMinEditorWidth = 20;
// A little more room than the widest line, so the text box doesn't wrap it again.
const kEditorWidthSlack = 2;
// A selected wire is drawn over a wide band in the selection color.
const kSelectionBandWidth = 10;
const kSelectionBandOpacity = 0.8;

// Lines up a loop's label just past the loop, on the side away from the shape.
const kLoopLabelAlign: Record<Position, string> = {
  [Position.Top]: "-50%, -100%",
  [Position.Right]: "0, -50%",
  [Position.Bottom]: "-50%, 0",
  [Position.Left]: "-100%, -50%"
};

// The direction a wire leaves a shape from each side.
const kOutward: Record<Position, { x: number, y: number }> = {
  [Position.Top]: { x: 0, y: -1 },
  [Position.Right]: { x: 1, y: 0 },
  [Position.Bottom]: { x: 0, y: 1 },
  [Position.Left]: { x: -1, y: 0 }
};

/** A loop that leaves a point on a shape and comes back to it, outside the shape. */
function loopPath(x: number, y: number, position: Position): [path: string, labelX: number, labelY: number] {
  const out = kOutward[position];
  // Sideways to the outward direction, for the loop's width.
  const side = { x: -out.y, y: out.x };
  const tip = { x: x + out.x * kLoopLength, y: y + out.y * kLoopLength };
  const c1 = { x: tip.x + side.x * kLoopWidth, y: tip.y + side.y * kLoopWidth };
  const c2 = { x: tip.x - side.x * kLoopWidth, y: tip.y - side.y * kLoopWidth };
  // The label goes just past the loop's far end, so it doesn't cover the loop. The far end is the
  // curve's halfway point, three quarters of the way out to the tip.
  const labelDistance = kLoopLength * 0.75 + kLoopLabelGap;
  return [
    `M ${x},${y} C ${c1.x},${c1.y} ${c2.x},${c2.y} ${x},${y}`,
    x + out.x * labelDistance, y + out.y * labelDistance
  ];
}

/**
 * A wire, drawn with React Flow's right-angled path (which doesn't route around shapes), or as a
 * loop when both ends are on the same point.
 */
function FlowchartWire({
  source, target, sourceHandleId, targetHandleId, sourceX, sourceY, targetX, targetY,
  sourcePosition, targetPosition, markerStart, markerEnd, selected, data
}: EdgeProps<IFlowchartWireData>) {
  const isLoop = source === target && sourceHandleId === targetHandleId;
  const [path, labelX, labelY] = isLoop
    ? loopPath(sourceX, sourceY, sourcePosition)
    : getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const { text = "", editor } = data ?? {};
  const labelAlign = isLoop ? kLoopLabelAlign[sourcePosition] : "-50%, -50%";

  const editorLayout = (current: string) => {
    const { lines, width } = layoutWireLabel(current);
    return {
      width: Math.max(width, kMinEditorWidth) + kEditorWidthSlack,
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
        // Drawn as HTML above the canvas. Clicks on it still reach the wire's handlers, since React
        // events bubble out of the portal to the wire.
        <EdgeLabelRenderer>
          <div className="flowchart-wire-label"
              style={{
                transform: `translate(${labelAlign}) translate(${labelX}px, ${labelY}px)`,
                fontFamily: defaultFontStack,
                fontSize: defaultFontSize,
                lineHeight: `${kFlowchartLabelLineHeight}px`
              }}>
            {editor
              ? <LabelEditor text={text} editor={editor} ariaLabel="Wire label" layout={editorLayout} />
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
