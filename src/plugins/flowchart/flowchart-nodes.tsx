import React, { useEffect, useRef, useState } from "react";
import classNames from "classnames";
import { NodeProps, NodeTypes } from "reactflow";
import {
  kFlowchartLabelFontSize, kFlowchartLabelLineHeight, kFlowchartLabelPadding, labelBox, layoutLabel
} from "./flowchart-label";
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

/** Given to the shape being edited, which shows a text box in place of its label. */
export interface IFlowchartLabelEditor {
  /** The text the edit started with. The text box keeps the text typed since then itself. */
  text: string;
  onChange: (text: string) => void;
  /** Saves the text. Also called when the text box loses focus. */
  onSave: () => void;
  onCancel: () => void;
}

export interface IFlowchartNodeData {
  width: number;
  height: number;
  text: string;
  editor?: IFlowchartLabelEditor;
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

interface ILabelEditorProps extends Omit<ILabelProps, "text"> {
  editor: IFlowchartLabelEditor;
}

/** A text box over the label's box, as tall as the lines it holds so they stay centered. */
function LabelEditor({ shape, width, height, editor }: ILabelEditorProps) {
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  // The text box keeps its own text, starting from editor.text. React Flow hands a shape its
  // data through its own store, one render late, so a text box showing editor.text would be set
  // back to the text from before each keystroke, which moves the cursor to the end.
  const [text, setText] = useState(editor.text);

  // Focus the text box when it opens, with the cursor after the text.
  useEffect(() => {
    const textArea = textAreaRef.current;
    if (!textArea) return;
    textArea.focus();
    textArea.setSelectionRange(textArea.value.length, textArea.value.length);
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Keep keys like Backspace from reaching the canvas, which would delete the shape.
    e.stopPropagation();
    if (e.key !== "Enter" && e.key !== "Escape") return;
    // Shift+Enter is left to the text box, which starts a new line.
    if (e.key === "Enter" && e.shiftKey) return;
    e.preventDefault();
    if (e.key === "Enter") {
      editor.onSave();
    } else {
      editor.onCancel();
    }
    // Give focus back to the canvas, so Enter and Delete work on the shape again. The edit is
    // already over, so the text box losing focus doesn't save it a second time.
    textAreaRef.current?.closest<HTMLElement>(".flowchart-canvas")?.focus();
  };

  const box = labelBox(shape, { width, height });
  // At least one line per line break, so the line the cursor is on shows even when it's blank.
  const lineCount = Math.max(layoutLabel(shape, text).lines.length, text.split(/\r?\n/).length);
  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    editor.onChange(e.target.value);
  };
  const editorHeight = Math.min(lineCount * kFlowchartLabelLineHeight, box.height);
  return (
    // nodrag: React Flow would otherwise start dragging the shape on a press in the text box.
    <textarea ref={textAreaRef} className="flowchart-label-editor nodrag"
      data-testid="flowchart-label-editor" aria-label="Shape label"
      value={text} onChange={handleChange}
      onKeyDown={handleKeyDown} onBlur={editor.onSave}
      style={{
        left: box.x + kFlowchartLabelPadding,
        top: box.y + (box.height - editorHeight) / 2,
        width: Math.max(box.width - 2 * kFlowchartLabelPadding, 0),
        height: editorHeight,
        fontSize: kFlowchartLabelFontSize,
        lineHeight: `${kFlowchartLabelLineHeight}px`
      }} />
  );
}

interface IShapeNodeProps extends NodeProps<IFlowchartNodeData> {
  shape: FlowchartShape;
}

function ShapeNode({ shape, data: { width, height, text, editor }, selected }: IShapeNodeProps) {
  const Outline = kOutlines[shape];
  const pad = kSelectionPadding;
  return (
    <div className={classNames("flowchart-node", shape, { selected, editing: !!editor })}
        data-testid={`flowchart-node-${shape}`} style={{ width, height }}>
      {/* overflow is visible so the selection border can sit outside the shape, as in Drawing */}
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
      {editor && <LabelEditor shape={shape} width={width} height={height} editor={editor} />}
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
