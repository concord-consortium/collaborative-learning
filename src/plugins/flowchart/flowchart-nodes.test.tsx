import { render } from "@testing-library/react";
import React from "react";
import { NodeProps } from "reactflow";
import { DiamondNode, IFlowchartNodeData, kFlowchartNodeTypes, RectangleNode } from "./flowchart-nodes";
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
  });

  it("has a node type for every flowchart shape", () => {
    expect(Object.keys(kFlowchartNodeTypes).sort()).toEqual([...kFlowchartShapes].sort());
  });
});
