import { observable } from "mobx";
import { getSnapshot, types, Instance } from "mobx-state-tree";
import stringify from "json-stringify-pretty-compact";
import { ITileContentModel, TileContentModel } from "../../../models/tiles/tile-content";
import { ITileExportOptions } from "../../../models/tiles/tile-content-info";
import { uniqueId } from "../../../utilities/js-utils";
import { logFlowchartEvent } from "../flowchart-logging";
import {
  FlowchartArrows, FlowchartPoint, FlowchartShape, ISize, IWireEnd, kFlowchartArrows,
  kFlowchartNewNodeOffset, kFlowchartNewNodeOrigin, kFlowchartNewNodeSpots, kFlowchartPoints, kFlowchartShapeInfo,
  kFlowchartShapes, kFlowchartTileType
} from "../flowchart-types";

const PointType = types.enumeration<FlowchartPoint>("FlowchartPoint", [...kFlowchartPoints]);

/**
 * A wire from a point on one shape to a point on another, or the same, shape. The shapes are kept
 * as plain ids rather than references, since undo or another user can delete a shape out from
 * under its wires. Read wires through getWire and wireList, which leave out those wires.
 */
export const FlowchartWireModel = types
  .model("FlowchartWire", {
    id: types.optional(types.identifier, () => uniqueId()),
    fromNode: types.string,
    fromPoint: PointType,
    toNode: types.string,
    toPoint: PointType,
    arrows: types.optional(types.enumeration<FlowchartArrows>("FlowchartArrows", [...kFlowchartArrows]), "none"),
    text: ""
  })
  .actions(self => ({
    setEnds(from: IWireEnd, to: IWireEnd) {
      self.fromNode = from.node;
      self.fromPoint = from.point;
      self.toNode = to.node;
      self.toPoint = to.point;
    },
    setLabel(text: string) {
      self.text = text;
    }
  }));

export const FlowchartNodeModel = types
  .model("FlowchartNode", {
    id: types.optional(types.identifier, () => uniqueId()),
    shape: types.enumeration<FlowchartShape>("FlowchartShape", [...kFlowchartShapes]),
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    text: ""
  })
  .preProcessSnapshot(snapshot => {
    // Raise a missing or too-small size to the shape's minimum. An unknown shape is left for
    // MST's own validation to reject.
    const minSize = kFlowchartShapeInfo[snapshot.shape]?.minSize;
    if (!minSize) return snapshot;
    return {
      ...snapshot,
      width: Math.max(snapshot.width ?? 0, minSize.width),
      height: Math.max(snapshot.height ?? 0, minSize.height)
    };
  })
  .actions(self => ({
    setPosition(x: number, y: number) {
      self.x = x;
      self.y = y;
    },
    /** Sets the label and the size that fits it (see layoutLabel), in one action so a label edit is one undo step. */
    setLabel(text: string, { width, height }: ISize) {
      self.text = text;
      self.width = width;
      self.height = height;
    }
  }));

export function defaultFlowchartContent(): FlowchartContentModelType {
  return FlowchartContentModel.create();
}

export const FlowchartContentModel = TileContentModel
  .named("FlowchartTool")
  .props({
    type: types.optional(types.literal(kFlowchartTileType), kFlowchartTileType),
    // Keyed by id. Shapes are drawn in map order, so a new shape, or one brought back by undo,
    // goes on top. React Flow also raises selected shapes above the rest.
    nodes: types.map(FlowchartNodeModel),
    wires: types.map(FlowchartWireModel)
  })
  .volatile(self => ({
    // Ids of the selected shapes and wires. Read them through selectedIds, which leaves out ones
    // that no longer exist.
    selection: observable.set<string>(),
    // The wire tool in use, named for the arrowheads it gives new wires, or undefined when none is.
    wireTool: undefined as FlowchartArrows | undefined
  }))
  .views(self => ({
    get isUserResizable() {
      return true;
    },
    getNode(id: string) {
      return self.nodes.get(id);
    },
    get nodeList() {
      return Array.from(self.nodes.values());
    }
  }))
  .views(self => ({
    /** The wire, if it and both its shapes exist. */
    getWire(id: string) {
      const wire = self.wires.get(id);
      return wire && self.getNode(wire.fromNode) && self.getNode(wire.toNode) ? wire : undefined;
    }
  }))
  .views(self => ({
    get wireList() {
      return Array.from(self.wires.values()).filter(wire => self.getWire(wire.id));
    },
    // Undo, redo and remote changes can remove a selected shape or wire without going through the
    // actions below, so selection is always read through the ones that still exist.
    get selectedIds() {
      return new Set(Array.from(self.selection).filter(id => self.getNode(id) || self.getWire(id)));
    }
  }))
  .views(self => ({
    get hasSelection() {
      return self.selectedIds.size > 0;
    },
    isSelected(id: string) {
      return self.selectedIds.has(id);
    },
    exportJson(options?: ITileExportOptions) {
      return stringify(getSnapshot(self), {maxLength: 200});
    }
  }))
  .views(self => ({
    /**
     * The first spot down a diagonal from `origin` that no shape is sitting on exactly, so shapes added
     * one after another don't stack. When every spot is taken, it cycles through them by shape count.
     * Given `room`, how far from `origin` a shape can go and stay in view, it uses only the spots
     * within it, and always the first.
     */
    nextNodePosition(origin = { x: 0, y: 0 }, room?: ISize) {
      const spotsWithin = (length: number, start: number) =>
        Math.floor((length - start) / kFlowchartNewNodeOffset) + 1;
      const spots = room
        ? Math.max(1, Math.min(kFlowchartNewNodeSpots,
            spotsWithin(room.width, kFlowchartNewNodeOrigin.x), spotsWithin(room.height, kFlowchartNewNodeOrigin.y)))
        : kFlowchartNewNodeSpots;
      const spot = (step: number) => ({
        x: origin.x + kFlowchartNewNodeOrigin.x + step * kFlowchartNewNodeOffset,
        y: origin.y + kFlowchartNewNodeOrigin.y + step * kFlowchartNewNodeOffset
      });
      const isTaken = ({ x, y }: { x: number, y: number }) =>
        self.nodeList.some(node => node.x === x && node.y === y);
      for (let step = 0; step < spots; step++) {
        if (!isTaken(spot(step))) return spot(step);
      }
      return spot(self.nodes.size % spots);
    }
  }))
  .actions(self => ({
    setSelectedIds(ids: Iterable<string>) {
      self.selection.replace(Array.from(ids));
    },
    setWireTool(tool: FlowchartArrows | undefined) {
      self.wireTool = tool;
    }
  }))
  // The actions the tile's UI calls log what they changed (see flowchart-logging). Undo, redo and
  // remote changes apply patches rather than calling them, so they aren't logged here.
  .actions(self => ({
    /** Adds a shape at `position`, or at `nextNodePosition()`. */
    addNode(shape: FlowchartShape, position?: { x: number, y: number }) {
      const { x, y } = position ?? self.nextNodePosition();
      const node = self.nodes.put({ id: uniqueId(), shape, x, y });
      logFlowchartEvent(self, "addNode", { id: node.id, shape, x, y });
      return node;
    },
    /** Moves several shapes in one action, so a drag is a single undo step. */
    moveNodes(moves: { id: string, x: number, y: number }[]) {
      const moved = moves.filter(({ id }) => self.getNode(id));
      moved.forEach(({ id, x, y }) => self.getNode(id)?.setPosition(x, y));
      if (moved.length) logFlowchartEvent(self, "moveNodes", { moves: moved });
    },
    setNodeLabel(id: string, text: string, size: ISize) {
      const node = self.getNode(id);
      if (!node) return;
      node.setLabel(text, size);
      logFlowchartEvent(self, "setNodeLabel", { id, text });
    },
    addWire(from: IWireEnd, to: IWireEnd, arrows: FlowchartArrows) {
      const wire = self.wires.put({
        fromNode: from.node, fromPoint: from.point, toNode: to.node, toPoint: to.point, arrows
      });
      // Not logged when a shape is gone, since the wire is then hidden (see getWire).
      if (self.getWire(wire.id)) {
        logFlowchartEvent(self, "addWire", {
          id: wire.id, fromNode: from.node, fromPoint: from.point, toNode: to.node, toPoint: to.point, arrows
        });
      }
      return wire;
    },
    setWireEnds(id: string, from: IWireEnd, to: IWireEnd) {
      const wire = self.getWire(id);
      if (!wire) return;
      // React Flow also calls this when an end is dropped back on the point it started from.
      if (wire.fromNode === from.node && wire.fromPoint === from.point &&
          wire.toNode === to.node && wire.toPoint === to.point) return;
      wire.setEnds(from, to);
      logFlowchartEvent(self, "setWireEnds", {
        id, fromNode: from.node, fromPoint: from.point, toNode: to.node, toPoint: to.point
      });
    },
    setWireLabel(id: string, text: string) {
      const wire = self.getWire(id);
      if (!wire) return;
      wire.setLabel(text);
      logFlowchartEvent(self, "setWireLabel", { id, text });
    },
    deleteWires(ids: Iterable<string>) {
      Array.from(ids).forEach(id => {
        self.wires.delete(id);
        self.selection.delete(id);
      });
    }
  }))
  .actions(self => ({
    /** Deletes the shapes and their wires, in one action so undo brings them back together. */
    deleteNodes(ids: Iterable<string>) {
      // Copied first, in case ids is the selection itself, which changes as shapes are deleted.
      const toDelete = new Set(ids);
      self.deleteWires(Array.from(self.wires.values())
        .filter(wire => toDelete.has(wire.fromNode) || toDelete.has(wire.toNode))
        .map(wire => wire.id));
      toDelete.forEach(id => {
        self.nodes.delete(id);
        self.selection.delete(id);
      });
    }
  }))
  .actions(self => ({
    deleteSelection() {
      const ids = Array.from(self.selectedIds);
      if (!ids.length) return;
      // Every wire the delete removes, hidden ones included, so this reads self.wires, not wireList.
      const nodes = ids.filter(id => self.getNode(id));
      const wires = Array.from(self.wires.values())
        .filter(wire => ids.includes(wire.id) || nodes.includes(wire.fromNode) || nodes.includes(wire.toNode))
        .map(wire => wire.id);
      // deleteWires deletes only the wire ids, and deleteNodes only the shape ids.
      self.deleteWires(ids);
      self.deleteNodes(ids);
      logFlowchartEvent(self, "deleteSelection", { nodes, wires });
    }
  }));

export interface FlowchartContentModelType extends Instance<typeof FlowchartContentModel> {}

export function isFlowchartContentModel(model?: ITileContentModel): model is FlowchartContentModelType {
  return model?.type === kFlowchartTileType;
}
