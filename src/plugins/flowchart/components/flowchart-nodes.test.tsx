import { fireEvent, render as rtlRender } from "@testing-library/react";
import React from "react";
import { NodeProps, ReactFlowProvider } from "reactflow";
import { DiamondNode, IFlowchartLabelEditor, IFlowchartNodeData, RectangleNode } from "./flowchart-nodes";

// A shape's points are React Flow handles, which need React Flow's store around them.
const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: ReactFlowProvider });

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
    const editor = (): IFlowchartLabelEditor =>
      ({ onChange: jest.fn(), onSave: jest.fn(), onCancel: jest.fn() });
    const renderEditor = (text = "", ed = editor()) => ({ ed, ...render(
      <RectangleNode {...nodeProps({ data: { width: 120, height: 60, text, editor: ed } })} />) });

    it("shows no label for a shape with no text", () => {
      const { queryByTestId } = render(<RectangleNode {...nodeProps()} />);
      expect(queryByTestId("flowchart-label")).toBeNull();
    });

    it("shows each line of the label centered in the shape", () => {
      const { getByTestId } = render(
        <RectangleNode {...nodeProps({ data: { width: 120, height: 60, text: "One\nTwo" } })} />);
      const label = getByTestId("flowchart-label");
      expect(label).toHaveAttribute("text-anchor", "middle");
      // Two 18px lines, half a line above and below the middle (30).
      expect(Array.from(label.querySelectorAll("tspan")).map(t =>
        [t.textContent, t.getAttribute("x"), t.getAttribute("y")])).toEqual([["One", "60", "21"], ["Two", "60", "39"]]);
    });

    it("shows a focused text box in place of the label while editing", () => {
      const { getByTestId, queryByTestId } = renderEditor("Sta");
      expect(queryByTestId("flowchart-label")).toBeNull();
      const textBox = getByTestId("flowchart-label-editor") as HTMLTextAreaElement;
      expect(textBox.value).toBe("Sta");
      expect(textBox).toHaveFocus();
      expect(textBox.selectionStart).toBe(3);
      expect(textBox).toHaveClass("nodrag");
    });

    it("reports typing, and saves on Enter (also with Ctrl or Cmd) or blur but not Shift+Enter", () => {
      const { ed, getByTestId } = renderEditor();
      const textBox = getByTestId("flowchart-label-editor");
      fireEvent.change(textBox, { target: { value: "Done?" } });
      expect(ed.onChange).toHaveBeenCalledWith("Done?");

      expect(fireEvent.keyDown(textBox, { key: "Enter" })).toBe(false); // default prevented
      expect(ed.onSave).toHaveBeenCalledTimes(1);
      expect(fireEvent.keyDown(textBox, { key: "Enter", shiftKey: true })).toBe(true);
      fireEvent.keyDown(textBox, { key: "Enter", ctrlKey: true });
      fireEvent.keyDown(textBox, { key: "Enter", metaKey: true });
      expect(ed.onSave).toHaveBeenCalledTimes(3);
      fireEvent.blur(textBox);
      expect(ed.onSave).toHaveBeenCalledTimes(4);
    });

    it("doesn't save on a held-down Enter, so the Enter that opened the text box can't close it", () => {
      const { ed, getByTestId } = renderEditor();
      const textBox = getByTestId("flowchart-label-editor");
      expect(fireEvent.keyDown(textBox, { key: "Enter", repeat: true })).toBe(false);
      expect(ed.onSave).not.toHaveBeenCalled();
    });

    it("leaves Enter and Escape to an input method while it is composing", () => {
      const { ed, getByTestId } = renderEditor();
      const textBox = getByTestId("flowchart-label-editor");
      fireEvent.keyDown(textBox, { key: "Enter", isComposing: true });
      fireEvent.keyDown(textBox, { key: "Escape", isComposing: true });
      // Some browsers only report composing with keyCode 229.
      fireEvent.keyDown(textBox, { key: "Enter", keyCode: 229 });
      fireEvent.keyDown(textBox, { key: "Escape", keyCode: 229 });
      expect(ed.onSave).not.toHaveBeenCalled();
      expect(ed.onCancel).not.toHaveBeenCalled();
    });

    it("cancels on Escape before a document capture listener like the tile's focus trap sees it", () => {
      const trap = jest.fn();
      document.addEventListener("keydown", trap, true);
      try {
        const { ed, getByTestId } = renderEditor();
        fireEvent.keyDown(getByTestId("flowchart-label-editor"), { key: "Escape" });
        expect(ed.onCancel).toHaveBeenCalledTimes(1);
        expect(trap).not.toHaveBeenCalled();
      } finally {
        document.removeEventListener("keydown", trap, true);
      }
    });

    it("keeps a composing Escape from the tile's focus trap but leaves it to the input method", () => {
      const trap = jest.fn();
      document.addEventListener("keydown", trap, true);
      try {
        const { ed, getByTestId } = renderEditor();
        const textBox = getByTestId("flowchart-label-editor");
        const composing = [{ key: "Escape", isComposing: true }, { key: "Escape", keyCode: 229 }];
        composing.forEach(init => {
          // fireEvent returns false only when the default action was prevented.
          expect(fireEvent.keyDown(textBox, init)).toBe(true);
        });
        expect(trap).not.toHaveBeenCalled();
        expect(ed.onCancel).not.toHaveBeenCalled();
        expect(ed.onSave).not.toHaveBeenCalled();
      } finally {
        document.removeEventListener("keydown", trap, true);
      }
    });

    it("has an accessible name, and is as tall as its lines, centered in the label's box", () => {
      const { getByRole } = render(<DiamondNode {...nodeProps({
        type: "diamond", data: { width: 200, height: 160, text: "One\nTwo", editor: editor() }
      })} />);
      const textBox = getByRole("textbox", { name: "Shape label" });
      // The diamond's label box is 100x80 at (50, 40); two 18px lines sit in its middle, 84px wide,
      // and the text box's 3px frame goes around them.
      expect(textBox).toHaveStyle({ height: "42px", top: "59px", left: "55px", width: "90px" });
    });

    it("keeps the typed text when shown again with the text the edit started with", () => {
      // As React Flow does after each keystroke (see LabelEditor).
      const props = nodeProps({ data: { width: 120, height: 60, text: "Is the value big", editor: editor() } });
      const { getByTestId, rerender } = render(<RectangleNode {...props} />);
      const textBox = getByTestId("flowchart-label-editor") as HTMLTextAreaElement;
      fireEvent.change(textBox, { target: { value: "Is thXe value big" } });
      textBox.setSelectionRange(6, 6);

      rerender(<RectangleNode {...props} data={{ ...props.data }} />);
      expect(textBox.value).toBe("Is thXe value big");
      expect(textBox.selectionStart).toBe(6);
    });

    it("keeps keys typed in the text box from reaching the document's shortcuts", () => {
      const onDocumentKeyDown = jest.fn();
      const { getByTestId } = render(
        <div onKeyDown={onDocumentKeyDown}>
          <RectangleNode {...nodeProps({ data: { width: 120, height: 60, text: "", editor: editor() } })} />
        </div>);
      ["Backspace", "z", "Enter", "Escape"].forEach(key =>
        fireEvent.keyDown(getByTestId("flowchart-label-editor"), { key, metaKey: key === "z" }));
      expect(onDocumentKeyDown).not.toHaveBeenCalled();
    });
  });
});
