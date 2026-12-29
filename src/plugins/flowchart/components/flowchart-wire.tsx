import React, { useLayoutEffect, useRef } from "react";
import { BaseEdge, EdgeLabelRenderer, EdgeProps, EdgeTypes, getSmoothStepPath, Position } from "reactflow";
import { defaultFontSize, defaultFontStack } from "../../../components/constants";
import { kFlowchartLabelLineHeight, layoutWireLabel } from "../flowchart-label";
import { getCanvas, kPointClass, kWireClass, kWireLabelClass } from "./flowchart-dom";
import {
  focusNeighbor, IFlowchartLabelEditor, kFlowchartShapeStyle, kHoverColor, kSelectionColor, LabelEditor
} from "./flowchart-nodes";

export interface IFlowchartWireData {
  text: string;
  editor?: IFlowchartLabelEditor;
  ariaLabel?: string;
  hovered?: boolean;
  // The label sits in a portal outside the wire's SVG, so it reports the pointer itself.
  onLabelHover?: (hovering: boolean) => void;
}

/** What a screen reader calls a wire: the shapes it connects, named as they are, and its label. */
export function wireAriaLabel(from: string, to: string, text: string) {
  const words = text.replace(/\s+/g, " ").trim();
  return `Wire from ${from} to ${to}, ${words ? `label ${words}` : "no label"}`;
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
  id, source, target, sourceHandleId, targetHandleId, sourceX, sourceY, targetX, targetY,
  sourcePosition, targetPosition, markerStart, markerEnd, selected, data
}: EdgeProps<IFlowchartWireData>) {
  const wireRef = useRef<SVGGElement>(null);
  // Pass focus on when the wire is removed.
  useLayoutEffect(() => {
    const wire = wireRef.current;
    return () => {
      if (wire?.contains(document.activeElement)) focusNeighbor(wire);
    };
  }, []);
  // A new wire is selected, so it takes focus from the point that finished it. That way Enter edits its
  // label. This runs before the point's shape would take focus (see ShapeNode), as wires render first.
  const selectedOnMount = useRef(selected);
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (selectedOnMount.current && focused?.classList.contains(kPointClass)
        && getCanvas(focused) === getCanvas(wireRef.current)) {
      wireRef.current?.focus();
    }
  }, []);
  const isLoop = source === target && sourceHandleId === targetHandleId;
  const [path, labelX, labelY] = isLoop
    ? loopPath(sourceX, sourceY, sourcePosition)
    : getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const { text = "", editor, ariaLabel, hovered, onLabelHover } = data ?? {};
  // A wire Tab reaches is a toggle button to a screen reader, pressed while it's selected, as a shape is.
  const a11yProps = ariaLabel
    ? { tabIndex: 0, role: "button", "aria-label": ariaLabel, "aria-pressed": !!selected }
    : {};
  // A loop's label is lined up just past the loop, on the side away from the shape.
  const out = kOutward[sourcePosition];
  const labelAlign = isLoop ? `${(out.x - 1) * 50}%, ${(out.y - 1) * 50}%` : "-50%, -50%";

  const editorLayout = (current: string) => {
    const { lines, width } = layoutWireLabel(current);
    return {
      width: Math.max(width, kMinEditorWidth) + kEditorWidthSlack,
      height: Math.max(lines.length, 1) * kFlowchartLabelLineHeight
    };
  };
  return (
    <>
      <g className={kWireClass} data-wireid={id} data-source={source} ref={wireRef} {...a11yProps}>
        {(selected || hovered) &&
          <path d={path} fill="none" stroke={selected ? kSelectionColor : kHoverColor}
            data-testid={selected ? undefined : "flowchart-wire-hover"}
            strokeWidth={kSelectionBandWidth} strokeOpacity={kSelectionBandOpacity} strokeLinecap="round"
            pointerEvents="none" />
        }
        <BaseEdge path={path} markerStart={markerStart} markerEnd={markerEnd}
          style={{ stroke: kFlowchartShapeStyle.stroke, strokeWidth: kFlowchartShapeStyle.strokeWidth }} />
      </g>
      {(text || editor) &&
        // Clicks on the label reach the wire's handlers, since React events bubble out of the portal.
        <EdgeLabelRenderer>
          <div className={kWireLabelClass} data-wireid={id}
              onMouseEnter={() => onLabelHover?.(true)} onMouseLeave={() => onLabelHover?.(false)}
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
