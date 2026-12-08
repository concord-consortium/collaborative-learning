import { autorun } from "mobx";
import { applySnapshot, getSnapshot } from "mobx-state-tree";
import { defaultFlowchartContent, FlowchartContentModel } from "./flowchart-content";
import {
  kFlowchartMinSize, kFlowchartNewNodeOffset, kFlowchartNewNodeOrigin, kFlowchartNewNodeSpots
} from "../flowchart-types";

describe("FlowchartContent", () => {
  it("creates default content of the Flowchart type with no shapes", () => {
    const content = defaultFlowchartContent();
    expect(content.type).toBe("Flowchart");
    expect(content.nodes.size).toBe(0);
  });

  it("is always user resizable", () => {
    const content = FlowchartContentModel.create();
    expect(content.isUserResizable).toBe(true);
  });

  it("exports a JSON string including the persisted fields", () => {
    const content = FlowchartContentModel.create();
    const json = content.exportJson();
    expect(JSON.parse(json)).toEqual({ type: "Flowchart", nodes: {}, wires: {} });
  });

  describe("adding shapes", () => {
    it("adds a rectangle and a diamond at their minimum sizes", () => {
      const content = FlowchartContentModel.create();
      const rect = content.addNode("rectangle");
      const diamond = content.addNode("diamond");

      expect(content.nodeList.map(n => n.shape)).toEqual(["rectangle", "diamond"]);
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

    const spot = (step: number) => ({
      x: kFlowchartNewNodeOrigin.x + step * kFlowchartNewNodeOffset,
      y: kFlowchartNewNodeOrigin.y + step * kFlowchartNewNodeOffset
    });
    const position = (node: { x: number, y: number }) => ({ x: node.x, y: node.y });

    it("puts each new shape at the next spot down the diagonal, so they don't stack", () => {
      const content = FlowchartContentModel.create();
      expect(position(content.addNode("rectangle"))).toEqual(spot(0));
      expect(position(content.addNode("diamond"))).toEqual(spot(1));
    });

    it("reuses the first free spot after a shape is deleted or moved away", () => {
      const content = FlowchartContentModel.create();
      const first = content.addNode("rectangle");
      content.addNode("diamond");
      content.addNode("rectangle");
      content.deleteNodes([first.id]);
      expect(position(content.addNode("diamond"))).toEqual(spot(0));
      content.moveNodes([{ id: content.nodeList[0].id, x: 300, y: 300 }]);
      expect(position(content.addNode("diamond"))).toEqual(spot(1));
    });

    it("cycles through the spots by shape count once every spot is taken", () => {
      const content = FlowchartContentModel.create();
      for (let i = 0; i < kFlowchartNewNodeSpots; i++) content.addNode("rectangle");
      expect(position(content.addNode("rectangle"))).toEqual(spot(0));
      expect(position(content.addNode("rectangle"))).toEqual(spot(1));
    });

    it("counts a spot as free when a shape there moves along only one axis", () => {
      const content = FlowchartContentModel.create();
      const first = content.addNode("rectangle");
      content.moveNodes([{ id: first.id, x: spot(0).x, y: 300 }]);
      expect(position(content.addNode("diamond"))).toEqual(spot(0));
    });

    it("does not select a new shape", () => {
      const content = FlowchartContentModel.create();
      content.addNode("rectangle");
      expect(content.hasSelection).toBe(false);
    });
  });

  it("never loads a shape smaller than its minimum size", () => {
    const content = FlowchartContentModel.create({
      nodes: {
        a: { id: "a", shape: "rectangle", x: 0, y: 0, width: 10, height: 10 },
        b: { id: "b", shape: "diamond", x: 0, y: 0, width: 300, height: 200 }
      }
    });
    expect(content.getNode("a")).toMatchObject(kFlowchartMinSize.rectangle);
    expect(content.getNode("b")).toMatchObject({ width: 300, height: 200 });
  });

  it("leaves an unknown shape for MST to reject, rather than throwing a TypeError", () => {
    expect(() => FlowchartContentModel.create({ nodes: { x: { id: "x", shape: "oval" as any } } }))
      .toThrow(/FlowchartShape/);
  });

  it("moves several shapes at once", () => {
    const content = FlowchartContentModel.create();
    const a = content.addNode("rectangle");
    const b = content.addNode("diamond");
    content.moveNodes([{ id: a.id, x: 1, y: 2 }, { id: "missing", x: 0, y: 0 }, { id: b.id, x: 3, y: 4 }]);
    expect([a.x, a.y, b.x, b.y]).toEqual([1, 2, 3, 4]);
  });

  describe("selection", () => {
    it("selects and deselects shapes, ignoring unknown ids", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      const b = content.addNode("diamond");

      content.setSelectedIds([a.id, "missing"]);
      expect(content.selectedIds).toEqual(new Set([a.id]));
      expect(content.isSelected(a.id)).toBe(true);
      expect(content.isSelected(b.id)).toBe(false);

      content.setSelectedIds([a.id, b.id]);
      expect(content.hasSelection).toBe(true);

      content.setSelectedIds([]);
      expect(content.hasSelection).toBe(false);
    });

    it("leaves ids of shapes that don't exist out of selectedIds", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      content.setSelectedIds([a.id, "missing"]);
      expect(content.selectedIds).toEqual(new Set([a.id]));
      expect(new Set(content.selection)).toEqual(new Set([a.id, "missing"]));
    });

    it("updates selectedIds for its observers when the selection changes", () => {
      const content = FlowchartContentModel.create();
      const aId = content.addNode("rectangle").id;
      const bId = content.addNode("diamond").id;
      const seen: string[][] = [];
      const dispose = autorun(() => seen.push(Array.from(content.selectedIds)));
      content.setSelectedIds([aId]);
      content.deleteNodes([aId]);
      content.setSelectedIds([bId]);
      dispose();
      expect(seen).toEqual([[], [aId], [], [bId]]);
    });

    it("is not saved with the document", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      content.setSelectedIds([a.id]);
      expect(getSnapshot(content)).not.toHaveProperty("selection");
    });
  });

  describe("shapes removed outside the delete actions", () => {
    // As happens on undo, redo or a remote change.
    it("stop counting as selected, so Delete has nothing to act on", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      const aId = a.id;
      content.setSelectedIds([aId]);
      applySnapshot(content.nodes, {});
      expect(content.hasSelection).toBe(false);
      expect(content.isSelected(aId)).toBe(false);
    });

    it("count as selected again when they come back, as on redo", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      const saved = getSnapshot(content.nodes);
      content.setSelectedIds([a.id]);
      expect(content.hasSelection).toBe(true);
      applySnapshot(content.nodes, {});
      expect(content.hasSelection).toBe(false);
      applySnapshot(content.nodes, saved);
      expect(content.hasSelection).toBe(true);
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
      expect(content.nodeList.map(n => n.id)).toEqual([cId]);
      expect(new Set(content.selection)).toEqual(new Set([cId]));
    });

    it("deletes the selected shapes", () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle");
      const b = content.addNode("diamond");
      const bId = b.id;
      content.setSelectedIds([a.id]);

      content.deleteSelection();
      expect(content.nodeList.map(n => n.id)).toEqual([bId]);
      expect(content.hasSelection).toBe(false);
    });

    it("does nothing when nothing is selected", () => {
      const content = FlowchartContentModel.create();
      content.addNode("rectangle");
      expect(content.nodes.size).toBe(1);
      content.deleteSelection();
      expect(content.nodes.size).toBe(1);
    });
  });

  describe("labels", () => {
    it("gives a new shape an empty label", () => {
      const content = FlowchartContentModel.create();
      expect(content.addNode("rectangle").text).toBe("");
    });

    it("loads a shape saved before shapes had labels with an empty label", () => {
      const content = FlowchartContentModel.create({
        nodes: { a: { id: "a", shape: "rectangle", x: 0, y: 0, width: 120, height: 60 } }
      });
      expect(content.getNode("a")!.text).toBe("");
    });

    it("sets a shape's label and size together", () => {
      const content = FlowchartContentModel.create();
      const rect = content.addNode("rectangle");
      content.setNodeLabel(rect.id, "A long label", { width: 200, height: 70 });
      expect(rect).toMatchObject({ text: "A long label", width: 200, height: 70 });
    });

    it("ignores an unknown id", () => {
      const content = FlowchartContentModel.create();
      expect(() => content.setNodeLabel("missing", "x", { width: 200, height: 70 })).not.toThrow();
    });
  });

  describe("wires", () => {
    const setUp = () => {
      const content = FlowchartContentModel.create();
      const a = content.addNode("rectangle").id;
      const b = content.addNode("diamond").id;
      const c = content.addNode("rectangle").id;
      return { content, a, b, c };
    };

    it("adds a wire between points on two shapes, with its arrowheads", () => {
      const { content, a, b } = setUp();
      const wire = content.addWire({ node: a, point: "right" }, { node: b, point: "left" }, "end");
      expect(wire).toMatchObject({ fromNode: a, fromPoint: "right", toNode: b, toPoint: "left", arrows: "end" });
      expect(content.wireList).toEqual([wire]);
      expect(content.getWire(wire.id)).toBe(wire);
    });

    it("loads a wire saved without arrows as having none", () => {
      const content = FlowchartContentModel.create({
        nodes: { a: { id: "a", shape: "rectangle" } },
        wires: { w: { id: "w", fromNode: "a", fromPoint: "top", toNode: "a", toPoint: "left" } }
      });
      expect(content.getWire("w")!.arrows).toBe("none");
    });

    it("gives a new wire an empty label", () => {
      const { content, a, b } = setUp();
      const wire = content.addWire({ node: a, point: "right" }, { node: b, point: "left" }, "none");
      expect(wire.text).toBe("");
    });

    it("loads a wire saved before wires had labels with an empty label", () => {
      const content = FlowchartContentModel.create({
        nodes: { a: { id: "a", shape: "rectangle" } },
        wires: { w: { id: "w", fromNode: "a", fromPoint: "top", toNode: "a", toPoint: "left" } }
      });
      expect(content.getWire("w")!.text).toBe("");
    });

    it("sets a wire's label, and saves and reloads it", () => {
      const { content, a, b } = setUp();
      const wire = content.addWire({ node: a, point: "right" }, { node: b, point: "left" }, "none");
      content.setWireLabel(wire.id, "yes");
      expect(wire.text).toBe("yes");
      const reloaded = FlowchartContentModel.create(getSnapshot(content));
      expect(reloaded.getWire(wire.id)!.text).toBe("yes");
    });

    it("ignores a label for an unknown wire, or one whose shapes are gone", () => {
      const { content, a, b } = setUp();
      const wire = content.addWire({ node: a, point: "right" }, { node: b, point: "left" }, "none");
      expect(() => content.setWireLabel("missing", "x")).not.toThrow();
      // Only the wire's target shape goes, as after undo or a remote change.
      applySnapshot(content.nodes, { [a]: getSnapshot(content.nodes)[a] });
      content.setWireLabel(wire.id, "x");
      expect(content.wires.get(wire.id)!.text).toBe("");
    });

    it("moves a wire's ends", () => {
      const { content, a, b, c } = setUp();
      const wire = content.addWire({ node: a, point: "right" }, { node: b, point: "left" }, "none");
      content.setWireEnds(wire.id, { node: c, point: "bottom" }, { node: b, point: "top" });
      expect(wire).toMatchObject({ fromNode: c, fromPoint: "bottom", toNode: b, toPoint: "top" });
    });

    it("leaves out wires whose shapes are gone, as after undo or a remote change", () => {
      const { content, a, b } = setUp();
      const wire = content.addWire({ node: a, point: "right" }, { node: b, point: "left" }, "none");
      content.setSelectedIds([wire.id]);
      const saved = getSnapshot(content.nodes);
      // Only the wire's target shape goes.
      applySnapshot(content.nodes, { [a]: saved[a] });
      expect(content.wireList).toEqual([]);
      expect(content.getWire(wire.id)).toBeUndefined();
      expect(content.hasSelection).toBe(false);
      applySnapshot(content.nodes, saved);
      expect(content.wireList).toEqual([wire]);
      expect(content.isSelected(wire.id)).toBe(true);
    });

    it("deletes a shape's wires along with the shape, and keeps the others", () => {
      const { content, a, b, c } = setUp();
      const ab = content.addWire({ node: a, point: "right" }, { node: b, point: "left" }, "none");
      const bc = content.addWire({ node: b, point: "right" }, { node: c, point: "left" }, "none");
      const loop = content.addWire({ node: a, point: "top" }, { node: a, point: "top" }, "none");
      content.setSelectedIds([ab.id]);
      const abId = ab.id;
      const loopId = loop.id;
      content.deleteNodes([a]);
      expect(content.wires.has(abId)).toBe(false);
      expect(content.wires.has(loopId)).toBe(false);
      expect(content.wireList).toEqual([bc]);
      expect(content.selection.size).toBe(0);
    });

    it("deletes the selected shapes and wires together", () => {
      const { content, a, b, c } = setUp();
      const ab = content.addWire({ node: a, point: "right" }, { node: b, point: "left" }, "none");
      content.addWire({ node: b, point: "right" }, { node: c, point: "left" }, "none");
      content.setSelectedIds([ab.id, c]);
      content.deleteSelection();
      expect(content.nodeList.map(n => n.id)).toEqual([a, b]);
      // The b-c wire goes with c.
      expect(content.wires.size).toBe(0);
      expect(content.hasSelection).toBe(false);
    });

    it("keeps track of the wire tool in use, without saving it", () => {
      const content = FlowchartContentModel.create();
      expect(content.wireTool).toBeUndefined();
      content.setWireTool("both");
      expect(content.wireTool).toBe("both");
      expect(getSnapshot(content)).not.toHaveProperty("wireTool");
      content.setWireTool(undefined);
      expect(content.wireTool).toBeUndefined();
    });
  });

  it("saves and reloads its shapes", () => {
    const content = FlowchartContentModel.create();
    const rect = content.addNode("rectangle", { x: 10, y: 20 });
    const diamond = content.addNode("diamond", { x: 30, y: 40 });
    expect(Object.keys(getSnapshot(content).nodes)).toEqual([rect.id, diamond.id]);

    const reloaded = FlowchartContentModel.create(getSnapshot(content));
    expect(getSnapshot(reloaded)).toEqual(getSnapshot(content));
    expect(reloaded.nodeList.map(n => n.shape)).toEqual(["rectangle", "diamond"]);
  });
});
