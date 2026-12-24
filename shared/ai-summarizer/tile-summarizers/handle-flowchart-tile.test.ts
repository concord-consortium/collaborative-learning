import { handleFlowchartTile } from "./handle-flowchart-tile";

function flowchartTile(content: Record<string, any>) {
  return { tile: { model: { content: { type: "Flowchart", ...content } } } } as any;
}

const nodes = {
  n1: { id: "n1", shape: "rectangle", x: 0, y: 0, width: 100, height: 50, text: "Start" },
  n2: { id: "n2", shape: "diamond", x: 0, y: 100, width: 100, height: 80, text: "Is it \"wet\"?\nCheck" }
};

describe("handleFlowchartTile", () => {
  it("ignores other tile types", () => {
    expect(handleFlowchartTile({ tile: { model: { content: { type: "Text" } } } } as any)).toBeUndefined();
  });

  it("describes an empty flowchart", () => {
    expect(handleFlowchartTile(flowchartTile({ nodes: {}, wires: {} }))).toBe("This tile contains an empty flowchart.");
  });

  it("lists each shape with its type and escaped label", () => {
    const result = handleFlowchartTile(flowchartTile({ nodes, wires: {} }));
    expect(result).toContain('"n1" [shape="box", label="Start"];');
    expect(result).toContain('"n2" [shape="diamond", label="Is it \\"wet\\"?\\nCheck"];');
  });

  it("gives each wire its direction and label", () => {
    const result = handleFlowchartTile(flowchartTile({ nodes, wires: {
      w1: { id: "w1", fromNode: "n1", fromPoint: "bottom", toNode: "n2", toPoint: "top", arrows: "end", text: "" },
      w2: { id: "w2", fromNode: "n2", fromPoint: "left", toNode: "n1", toPoint: "left", arrows: "none", text: "no" },
      w3: { id: "w3", fromNode: "n2", fromPoint: "right", toNode: "n2", toPoint: "bottom", arrows: "both", text: "" }
    } }));
    expect(result).toContain('"n1" -> "n2";');
    expect(result).toContain('"n2" -> "n1" [dir="none", label="no"];');
    expect(result).toContain('"n2" -> "n2" [dir="both"];');
  });

  it("gives a wire with no arrows value no arrowheads, as the model's default is", () => {
    const result = handleFlowchartTile(flowchartTile({ nodes, wires: {
      w1: { id: "w1", fromNode: "n1", fromPoint: "bottom", toNode: "n2", toPoint: "top", text: "go" }
    } }));
    expect(result).toContain('"n1" -> "n2" [dir="none", label="go"];');
  });

  it("leaves out wires whose shapes are gone, at either end", () => {
    const result = handleFlowchartTile(flowchartTile({ nodes, wires: {
      w1: { id: "w1", fromNode: "n1", fromPoint: "bottom", toNode: "gone", toPoint: "top", arrows: "end", text: "" },
      w2: { id: "w2", fromNode: "lost", fromPoint: "bottom", toNode: "n1", toPoint: "top", arrows: "end", text: "" }
    } }));
    expect(result).not.toContain("gone");
    expect(result).not.toContain("lost");
  });
});
