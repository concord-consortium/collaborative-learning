import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import classNames from "classnames";
import { Handle, NodeProps, NodeTypes, Position } from "reactflow";
import { defaultFontSize, defaultFontStack } from "../../../components/constants";
import { FlowchartPoint, FlowchartShape, ISize, kFlowchartPoints } from "../flowchart-types";
import { kFlowchartLabelLineHeight, kFlowchartLabelPadding, labelBox, layoutLabel } from "../flowchart-label";

// How a shape's outline is drawn. The toolbar's shape icons use it too, so they match.
export const kFlowchartShapeStyle = { stroke: "#000000", fill: "none", strokeWidth: 2 };
const { stroke: kStroke, fill: kFill, strokeWidth: kStrokeWidth } = kFlowchartShapeStyle;
export const kSelectionColor = "#777";
const kSelectionPadding = 10;
const kSelectionStrokeWidth = 1.5;
const kSelectionDashArray = "10 5";

/** Given to the shape or wire being edited, which shows a text box in place of its label. */
export interface IFlowchartLabelEditor {
  onChange: (text: string) => void;
  /** Saves the text. Also called when the text box loses focus. */
  onSave: () => void;
  onCancel: () => void;
}

export interface IFlowchartNodeData extends ISize {
  text: string;
  editor?: IFlowchartLabelEditor;
  // The point a half-placed wire starts from, if it's on this shape.
  wireStart?: FlowchartPoint;
  // Whether a wire tool is in use, which lets a wire be dragged from a point.
  wiring?: boolean;
  // Whether Tab reaches the shape, which it doesn't in a read-only copy or while a wire tool is in use.
  focusable?: boolean;
}

// React Flow centers a handle on its side of the node, which puts it where kFlowchartPoints says.
const kHandlePositions: Record<FlowchartPoint, Position> = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left
};

const kPointNames: Record<FlowchartPoint, string> = {
  top: "Top point", right: "Right point", bottom: "Bottom point", left: "Left point"
};

interface IConnectionPointsProps {
  wireStart?: FlowchartPoint;
  wiring?: boolean;
  /** What a screen reader calls the shape the points are on. */
  shapeLabel: string;
}

/**
 * The points where wires attach (styled in flowchart-tile.scss). While a wire tool is in use, a wire
 * is placed by clicking two points (see handleWireClick) or dragging from one to the other, and Tab
 * reaches each point, so a wire's start is a pressed toggle button to a screen reader.
 */
function ConnectionPoints({ wireStart, wiring, shapeLabel }: IConnectionPointsProps) {
  return (
    <>
      {kFlowchartPoints.map(point => {
        // Out of the Tab order, a point can still have focus, so the browser doesn't take focus away
        // from it before its shape can (see ShapeNode).
        const a11yProps = wiring
          ? { tabIndex: 0, role: "button", "aria-label": `${kPointNames[point]} of ${shapeLabel}`,
              "aria-pressed": point === wireStart }
          : { tabIndex: -1 };
        return (
          <Handle key={point} id={point} type="source" position={kHandlePositions[point]}
            isConnectableStart={!!wiring} data-testid={`flowchart-point-${point}`} {...a11yProps}
            className={classNames("flowchart-point", { "wire-start": point === wireStart })} />
        );
      })}
    </>
  );
}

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
        dominantBaseline="central" fontFamily={defaultFontStack} fontSize={defaultFontSize}
        pointerEvents="none">
      {lines.map((line, i) =>
        <tspan key={i} x={width / 2} y={height / 2 + (i - middle) * kFlowchartLabelLineHeight}>
          {line}
        </tspan>
      )}
    </text>
  );
}

interface ILabelEditorProps {
  text: string;
  editor: IFlowchartLabelEditor;
  ariaLabel: string;
  /** The text box's position and size, for the text typed so far. */
  layout: (text: string) => React.CSSProperties;
  /** What gets focus back when the edit ends, if not the shape the text box is in. */
  owner?: React.RefObject<HTMLElement | SVGElement>;
}

/** True while an input method (IME) is composing, when Enter and Escape belong to the IME. */
function isComposing(e: KeyboardEvent) {
  return e.isComposing || e.keyCode === 229;
}

/**
 * Ends an edit from its text box, then gives focus back to the shape or wire being edited if Tab can
 * reach it, else the canvas, so the keys work on the selection again. end() runs first, so the blur
 * that follows finds no edit to save.
 */
function endEdit(textArea: HTMLTextAreaElement | null, end: () => void, owner?: HTMLElement | SVGElement | null) {
  const edited = owner ?? textArea?.closest<HTMLElement>(".flowchart-node");
  const returnTo = edited?.getAttribute("tabindex") === "0"
    ? edited
    : textArea?.closest<HTMLElement>(".flowchart-canvas");
  end();
  returnTo?.focus();
}

/** A text box for editing a shape's or a wire's label. */
export function LabelEditor({ text: startText, editor, ariaLabel, layout, owner }: ILabelEditorProps) {
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  // The text box keeps its own text. React Flow hands a shape its data one render late, so a text
  // box showing the text from there would be set back after each keystroke, moving the cursor.
  const [text, setText] = useState(startText);
  const { onCancel } = editor;

  useEffect(() => {
    const textArea = textAreaRef.current;
    if (!textArea) return;
    textArea.focus();
    textArea.setSelectionRange(textArea.value.length, textArea.value.length);
  }, []);

  // Escape cancels the edit. It's caught on the window, before the tile's focus trap (which
  // listens on the document) can take it to leave the tile, which would save the edit instead.
  // While an input method is composing, Escape is kept from the trap but left to the input method.
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.target !== textAreaRef.current) return;
      e.stopPropagation();
      if (isComposing(e)) return;
      e.preventDefault();
      endEdit(textAreaRef.current, onCancel, owner?.current);
    };
    window.addEventListener("keydown", handleEscape, true);
    return () => window.removeEventListener("keydown", handleEscape, true);
  }, [onCancel, owner]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Keys typed here are for the text, not the document's shortcuts (such as Cmd+Z for undo).
    e.stopPropagation();
    // Shift+Enter is left to the text box, which starts a new line.
    if (e.key !== "Enter" || e.shiftKey || isComposing(e.nativeEvent)) return;
    e.preventDefault();
    // Holding down the Enter that opened the text box doesn't also close it.
    if (!e.repeat) endEdit(textAreaRef.current, editor.onSave, owner?.current);
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    editor.onChange(e.target.value);
  };
  return (
    // nodrag: React Flow would otherwise start dragging the shape on a press in the text box.
    <textarea ref={textAreaRef} className="flowchart-label-editor nodrag"
      data-testid="flowchart-label-editor" aria-label={ariaLabel}
      value={text} onChange={handleChange}
      onKeyDown={handleKeyDown} onBlur={editor.onSave}
      style={{
        ...layout(text),
        fontFamily: defaultFontStack,
        fontSize: defaultFontSize,
        lineHeight: `${kFlowchartLabelLineHeight}px`
      }} />
  );
}

/** A text box over the shape's label box, as tall as the lines it holds so they stay centered. */
function ShapeLabelEditor({ shape, width, height, text, editor }: ILabelProps & { editor: IFlowchartLabelEditor }) {
  const box = labelBox(shape, { width, height });
  const layout = (current: string) => {
    const lineCount = Math.max(layoutLabel(shape, current).lines.length, 1);
    const editorHeight = Math.min(lineCount * kFlowchartLabelLineHeight, box.height);
    return {
      left: box.x + kFlowchartLabelPadding,
      top: box.y + (box.height - editorHeight) / 2,
      width: Math.max(box.width - 2 * kFlowchartLabelPadding, 0),
      height: editorHeight
    };
  };
  return <LabelEditor text={text} editor={editor} ariaLabel="Shape label" layout={layout} />;
}

const kShapeNames: Record<FlowchartShape, string> = { rectangle: "Rectangle", diamond: "Diamond" };

/** What a screen reader calls a shape: its type and its text, as the Drawing tile names its objects. */
export function shapeAriaLabel(shape: FlowchartShape, text: string) {
  const words = text.replace(/\s+/g, " ").trim();
  return words ? `${kShapeNames[shape]}: ${words}` : `${kShapeNames[shape]} (empty)`;
}

/**
 * What Tab walks in the canvas, in order: each shape followed by the wires that leave it, or the
 * shapes' points while a wire tool is in use. (In the page, all the wires come before the shapes.)
 */
export function flowchartTabStops(canvas: Element): (HTMLElement | SVGElement)[] {
  const stops = Array.from(canvas.querySelectorAll<HTMLElement>(".react-flow__nodes [tabindex='0']"));
  return stops.flatMap(stop => {
    if (!stop.classList.contains("flowchart-node")) return [stop];
    const shapeId = stop.closest(".react-flow__node")?.getAttribute("data-id");
    const wires = canvas.querySelectorAll<SVGElement>(`.flowchart-wire[tabindex='0'][data-source="${shapeId}"]`);
    return [stop, ...Array.from(wires)];
  });
}

/**
 * Gives focus to what Tab reaches after a shape or wire that is being removed, or else before it, or
 * else the canvas. A removed shape's points are skipped, and its wires are already gone from the page.
 */
export function focusNeighbor(removed: Element) {
  const canvas = removed.closest<HTMLElement>(".flowchart-canvas");
  if (!canvas) return;
  const stops = flowchartTabStops(canvas);
  const first = stops.findIndex(stop => removed.contains(stop));
  const neighbor = first < 0
    ? undefined
    : stops.find((stop, i) => i > first && !removed.contains(stop)) ?? stops[first - 1];
  (neighbor ?? canvas).focus();
}

interface IShapeNodeProps extends NodeProps<IFlowchartNodeData> {
  shape: FlowchartShape;
}

function ShapeNode({ shape, data: { width, height, text, editor, wireStart, wiring, focusable }, selected }:
    IShapeNodeProps) {
  const Outline = kOutlines[shape];
  const pad = kSelectionPadding;
  const nodeRef = useRef<HTMLDivElement>(null);
  // A shape removed while it has focus, by Delete, undo or another user, passes focus on so the
  // keyboard stays in the tile. A layout effect's cleanup runs while the shape is still in the page.
  useLayoutEffect(() => {
    const node = nodeRef.current;
    return () => {
      if (node?.contains(document.activeElement)) focusNeighbor(node);
    };
  }, []);
  // Putting the wire tool away hides the points from Tab, so a focused one passes focus to its shape.
  useLayoutEffect(() => {
    const node = nodeRef.current;
    if (focusable && document.activeElement?.classList.contains("flowchart-point") &&
        node?.contains(document.activeElement)) {
      node.focus();
    }
  }, [focusable]);
  const ariaLabel = shapeAriaLabel(shape, text);
  // A shape Tab reaches is a toggle button to a screen reader, pressed while it's selected.
  const a11yProps = focusable
    ? { tabIndex: 0, role: "button", "aria-label": ariaLabel, "aria-pressed": selected }
    : {};
  return (
    <div className={classNames("flowchart-node", shape, { selected })}
        data-testid={`flowchart-node-${shape}`} style={{ width, height }} ref={nodeRef} {...a11yProps}>
      {/* overflow is visible so the selection border can sit outside the shape */}
      <svg width={width} height={height} overflow="visible">
        <Outline width={width} height={height} />
        {!editor && <Label shape={shape} width={width} height={height} text={text} />}
        {selected &&
          <rect className="flowchart-selection-box" data-testid="flowchart-selection-box"
            x={-pad} y={-pad} width={width + 2 * pad} height={height + 2 * pad}
            fill="none" stroke={kSelectionColor} strokeWidth={kSelectionStrokeWidth}
            strokeDasharray={kSelectionDashArray} pointerEvents="none" />
        }
      </svg>
      {editor && <ShapeLabelEditor shape={shape} width={width} height={height} text={text} editor={editor} />}
      <ConnectionPoints wireStart={wireStart} wiring={wiring} shapeLabel={ariaLabel} />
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
