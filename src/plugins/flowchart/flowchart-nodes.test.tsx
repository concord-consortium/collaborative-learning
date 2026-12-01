import { fireEvent, render } from "@testing-library/react";
import React from "react";
import { NodeProps } from "reactflow";
import {
  DiamondNode, IFlowchartLabelEditor, IFlowchartNodeData, kFlowchartNodeTypes, RectangleNode
} from "./flowchart-nodes";
import { kFlowchartShapes } from "./flowchart-types";

function nodeProps(overrides: Partial<NodeProps<IFlowchartNodeData>> = {}) {
  return {
    id: "n1",
    type: "rectangle",
    data: { width: 120, height: 60, text: "" },
    selected: false,
    dragging: false,
    isConnectable: false,
    xPos: 0,
    yPos: 0,
    zIndex: 0,
    ...overrides
  } as NodeProps<IFlowchartNodeData>;
}

describe("Flowchart shape nodes", () => {
  it("draws a rectangle that fills its size, inset by half the stroke", () => {
    const { getByTestId, container } = render(<RectangleNode {...nodeProps()} />);
    const node = getByTestId("flowchart-node-rectangle");
    expect(node).toHaveStyle({ width: "120px", height: "60px" });
    const rect = container.querySelector("rect.flowchart-shape-outline")!;
    expect(rect).toHaveAttribute("x", "1");
    expect(rect).toHaveAttribute("width", "118");
    expect(rect).toHaveAttribute("height", "58");
    expect(rect).toHaveAttribute("stroke", "#000000");
  });

  it("draws a diamond with its points at the middle of each side", () => {
    const { container } = render(
      <DiamondNode {...nodeProps({ type: "diamond", data: { width: 120, height: 80, text: "" } })} />);
    const polygon = container.querySelector("polygon.flowchart-shape-outline")!;
    expect(polygon).toHaveAttribute("points", "60,1 119,40 60,79 1,40");
  });

  it("shows a dashed selection border only when selected", () => {
    const { queryByTestId, rerender, getByTestId } = render(<RectangleNode {...nodeProps()} />);
    expect(queryByTestId("flowchart-selection-box")).toBeNull();
    expect(getByTestId("flowchart-node-rectangle")).not.toHaveClass("selected");

    rerender(<RectangleNode {...nodeProps({ selected: true })} />);
    const box = getByTestId("flowchart-selection-box");
    expect(box).toHaveAttribute("stroke-dasharray", "10 5");
    expect(box).toHaveAttribute("width", "140");
    expect(getByTestId("flowchart-node-rectangle")).toHaveClass("selected");
  });

  describe("labels", () => {
    const editor = (overrides: Partial<IFlowchartLabelEditor> = {}): IFlowchartLabelEditor => ({
      text: "Start",
      onChange: jest.fn(),
      onSave: jest.fn(),
      onCancel: jest.fn(),
      ...overrides
    });

    it("shows no label for a shape with no text", () => {
      const { queryByTestId } = render(<RectangleNode {...nodeProps()} />);
      expect(queryByTestId("flowchart-label")).toBeNull();
    });

    it("shows the label's lines centered in the shape", () => {
      const { getByTestId } = render(
        <RectangleNode {...nodeProps({ data: { width: 120, height: 60, text: "Start" } })} />);
      const label = getByTestId("flowchart-label");
      expect(label).toHaveAttribute("text-anchor", "middle");
      const tspans = label.querySelectorAll("tspan");
      expect(Array.from(tspans).map(t => t.textContent).join(" ")).toBe("Start");
      expect(tspans[0]).toHaveAttribute("x", "60");
    });

    it("shows a focused text box in place of the label while editing", () => {
      const { getByTestId, queryByTestId } = render(<RectangleNode {...nodeProps({
        data: { width: 120, height: 60, text: "Start", editor: editor({ text: "Sta" }) }
      })} />);
      expect(queryByTestId("flowchart-label")).toBeNull();
      const textBox = getByTestId("flowchart-label-editor") as HTMLTextAreaElement;
      expect(textBox.value).toBe("Sta");
      expect(textBox).toHaveFocus();
      expect(textBox.selectionStart).toBe(3);
      // React Flow doesn't start a drag on a press in an element with this class.
      expect(textBox).toHaveClass("nodrag");
    });

    it("reports typing, saves on Enter or losing focus, cancels on Escape, and leaves Shift+Enter", () => {
      const ed = editor();
      const { getByTestId } = render(<DiamondNode {...nodeProps({
        type: "diamond", data: { width: 120, height: 80, text: "", editor: ed }
      })} />);
      const textBox = getByTestId("flowchart-label-editor");
      fireEvent.change(textBox, { target: { value: "Done?" } });
      expect(ed.onChange).toHaveBeenCalledWith("Done?");

      expect(fireEvent.keyDown(textBox, { key: "Enter" })).toBe(false); // default prevented
      expect(ed.onSave).toHaveBeenCalledTimes(1);
      // Shift+Enter is left to the text box, to start a new line.
      expect(fireEvent.keyDown(textBox, { key: "Enter", shiftKey: true })).toBe(true);
      expect(ed.onSave).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(textBox, { key: "Escape" });
      expect(ed.onCancel).toHaveBeenCalledTimes(1);
      fireEvent.blur(textBox);
      expect(ed.onSave).toHaveBeenCalledTimes(2);
    });

    it("keeps the typed text when shown again with the text the edit started with", () => {
      // React Flow hands a shape its data a render late, so the shape is drawn again with the
      // old text after each keystroke. Putting that text back would move the cursor to the end.
      const ed = editor({ text: "Is the value big" });
      const props = nodeProps({ data: { width: 120, height: 60, text: "", editor: ed } });
      const { getByTestId, rerender } = render(<RectangleNode {...props} />);
      const textBox = getByTestId("flowchart-label-editor") as HTMLTextAreaElement;
      fireEvent.change(textBox, { target: { value: "Is thXe value big" } });
      textBox.setSelectionRange(6, 6);

      rerender(<RectangleNode {...props} data={{ ...props.data }} />);
      expect(textBox.value).toBe("Is thXe value big");
      expect(textBox.selectionStart).toBe(6);
      expect(ed.onChange).toHaveBeenCalledWith("Is thXe value big");
    });

    it("keeps keys typed in the text box from reaching the canvas", () => {
      const onCanvasKeyDown = jest.fn();
      const { getByTestId } = render(
        <div onKeyDown={onCanvasKeyDown}>
          <RectangleNode {...nodeProps({ data: { width: 120, height: 60, text: "", editor: editor() } })} />
        </div>);
      ["Backspace", "Delete", "a", "Enter", "Escape"].forEach(key =>
        fireEvent.keyDown(getByTestId("flowchart-label-editor"), { key }));
      expect(onCanvasKeyDown).not.toHaveBeenCalled();
    });
  });

  it("has a node type for every flowchart shape", () => {
    expect(Object.keys(kFlowchartNodeTypes).sort()).toEqual([...kFlowchartShapes].sort());
  });
});
