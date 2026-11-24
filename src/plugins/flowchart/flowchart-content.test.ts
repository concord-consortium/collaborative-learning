import { getSnapshot } from "mobx-state-tree";
import { defaultFlowchartContent, FlowchartContentModel } from "./flowchart-content";
import {
  kFlowchartMinSize, kFlowchartNewNodeCascade, kFlowchartNewNodeOffset, kFlowchartNewNodeOrigin
} from "./flowchart-types";

describe("FlowchartContent", () => {
  it("creates default content of the Flowchart type with no shapes", () => {
    const content = defaultFlowchartContent();
    expect(content.type).toBe("Flowchart");
    expect(content.nodes.length).toBe(0);
  });

  it("is always user resizable", () => {
    const content = FlowchartContentModel.create();
    expect(content.isUserResizable).toBe(true);
  });

  it("exports a JSON string including the persisted fields", () => {
    const content = FlowchartContentModel.create();
    const json = content.exportJson();
    expect(JSON.parse(json)).toEqual({ type: "Flowchart", nodes: [] });
  });

  describe("adding shapes", () => {
    it("adds a rectangle and a diamond at their minimum sizes", () => {
      const content = FlowchartContentModel.create();
      const rect = content.addNode("rectangle");
      const diamond = content.addNode("diamond");

      expect(content.nodes.map(n => n.shape)).toEqual(["rectangle", "diamond"]);
      expect(rect.id).toBeTruthy();
      expect(diamond.id).not.toBe(rect.id);
      expect({ width: rect.width, height: rect.height }).toEqual(kFlowchartMinSize.rectangle);
      expect({ width: diamond.width, height: diamond.height }).toEqual(kFlowchartMinSize.diamond);
    });

    it("places a shape at the given position", () => {
      const content = FlowchartContentModel.create();
      const node = content.addNode("rectangle", { x: 200, y: 150 });
      expect({ x: node.x, y: node.y }).toEqual({ x: 200, y: 150 });
    });

    it("shifts each new shape so they don't stack, then starts over", () => {
      const content = FlowchartContentModel.create();
      const first = content.addNode("rectangle");
      const second = content.addNode("diamond");
      expect({ x: first.x, y: first.y }).toEqual(kFlowchartNewNodeOrigin);
      expect(second.x).toBe(kFlowchartNewNodeOrigin.x + kFlowchartNewNodeOffset);
      expect(second.y).toBe(kFlowchartNewNodeOrigin.y + kFlowchartNewNodeOffset);

      for (let i = 2; i < kFlowchartNewNodeCascade; i++) content.addNode("rectangle");
      const wrapped = content.addNode("rectangle");
      expect({ x: wrapped.x, y: wrapped.y }).toEqual(kFlowchartNewNodeOrigin);
    });

    it("does not select a new shape", () => {
      const content = FlowchartContentModel.create();
      content.addNode("rectangle");
      expect(content.hasSelection).toBe(false);
    });
  });

  it("never loads a shape smaller than its minimum size", () => {
    const content = FlowchartContentModel.create({
      nodes: [
        { id: "a", shape: "rectangle", x: 0, y: 0, width: 10, height: 10 },
        { id: "b", shape: "diamond", x: 0, y: 0, width: 300, height: 200 }
      ]
    });
    expect(content.getNode("a")).toMatchObject(kFlowchartMinSize.rectangle);
    expect(content.getNode("b")).toMatchObject({ width: 300, height: 200 });
  });

  it("moves a shape", () => {
    const content = FlowchartContentModel.create();
    const node = content.addNode("rectangle");
    content.moveNode(node.id, 75, 90);
    expect({ x: node.x, y: node.y }).toEqual({ x: 75, y: 90 });
  });

  it("moves several shapes in one action", () => {
    const content = FlowchartContentModel.create();
    const a = content.addNode("rectangle");
    const b = content.addNode("diamond");
    content.moveNodes([{ id: a.id, x: 1, y: 2 }, { id: "missing", x: 0, y: 0 }, { id: b.id, x: 3, y: 4 }]);
    expect([a.x, a.y, b.x, b.y]).toEqual([1, 2, 3, 4]);
  });

  it("ignores a move for a shape that doesn't exist", () => {
    const content = FlowchartContentModel.create();
    expect(() => content.moveNode("missing", 1, 2)).not.toThrow();
  });

  describe("selection", () => {
    it("selects and deselects shapes, ignoring unknown ids", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      const b = content.addNode("diamond");

      content.setSelectedIds([a.id, "missing"]);
      expect(content.selection).toEqual([a.id]);
      expect(content.isSelected(a.id)).toBe(true);
      expect(content.isSelected(b.id)).toBe(false);

      content.setSelectedIds([a.id, b.id]);
      expect(content.hasSelection).toBe(true);

      content.clearSelection();
      expect(content.hasSelection).toBe(false);
    });

    it("is not saved with the document", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      content.setSelectedIds([a.id]);
      expect(getSnapshot(content)).not.toHaveProperty("selection");
    });
  });

  describe("deleting shapes", () => {
    it("deletes the given shapes and drops them from the selection", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      const b = content.addNode("diamond");
      const c = content.addNode("rectangle");
      const [aId, bId, cId] = [a.id, b.id, c.id];
      content.setSelectedIds([aId, cId]);

      content.deleteNodes([aId, bId]);
      expect(content.nodes.map(n => n.id)).toEqual([cId]);
      expect(content.selection).toEqual([cId]);
    });

    it("deletes the selected shapes", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      const b = content.addNode("diamond");
      const bId = b.id;
      content.setSelectedIds([a.id]);

      content.deleteSelection();
      expect(content.nodes.map(n => n.id)).toEqual([bId]);
      expect(content.hasSelection).toBe(false);
    });

    it("does nothing when nothing is selected", () => {
      const content = FlowchartContentModel.create();
      content.addNode("rectangle");
      content.deleteSelection();
      expect(content.nodes.length).toBe(1);
    });
  });

  it("saves and reloads its shapes", () => {
    const content = FlowchartContentModel.create();
    content.addNode("rectangle", { x: 10, y: 20 });
    content.addNode("diamond", { x: 30, y: 40 });

    const reloaded = FlowchartContentModel.create(getSnapshot(content));
    expect(getSnapshot(reloaded)).toEqual(getSnapshot(content));
    expect(reloaded.nodes.map(n => n.shape)).toEqual(["rectangle", "diamond"]);
  });
});
