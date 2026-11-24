import { getSnapshot, types, Instance, SnapshotIn } from "mobx-state-tree";
import stringify from "json-stringify-pretty-compact";
import { TileContentModel } from "../../models/tiles/tile-content";
import { ITileExportOptions } from "../../models/tiles/tile-content-info";
import { uniqueId } from "../../utilities/js-utils";
import {
  FlowchartShape, kFlowchartMinSize, kFlowchartNewNodeCascade, kFlowchartNewNodeOffset,
  kFlowchartNewNodeOrigin, kFlowchartShapes, kFlowchartTileType
} from "./flowchart-types";

export const FlowchartNodeModel = types
  .model("FlowchartNode", {
    id: types.optional(types.identifier, () => uniqueId()),
    shape: types.enumeration<FlowchartShape>("FlowchartShape", kFlowchartShapes),
    x: 0,
    y: 0,
    // The size is saved (rather than derived from the shape) so that it can grow to fit text.
    width: 0,
    height: 0
  })
  .preProcessSnapshot(snapshot => {
    // Fill in the minimum size for a shape created without one.
    const minSize = kFlowchartMinSize[snapshot.shape];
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
    }
  }));
export interface FlowchartNodeModelType extends Instance<typeof FlowchartNodeModel> {}
export interface FlowchartNodeSnapshotIn extends SnapshotIn<typeof FlowchartNodeModel> {}

export function defaultFlowchartContent(): FlowchartContentModelType {
  return FlowchartContentModel.create();
}

export const FlowchartContentModel = TileContentModel
  .named("FlowchartTool")
  .props({
    type: types.optional(types.literal(kFlowchartTileType), kFlowchartTileType),
    nodes: types.array(FlowchartNodeModel)
  })
  .volatile(self => ({
    // Ids of the selected shapes. Selection is not saved with the document.
    selection: [] as string[]
  }))
  .views(self => ({
    get isUserResizable() {
      return true;
    },
    get hasSelection() {
      return self.selection.length > 0;
    },
    isSelected(id: string) {
      return self.selection.includes(id);
    },
    getNode(id: string) {
      return self.nodes.find(node => node.id === id);
    },
    exportJson(options?: ITileExportOptions) {
      return stringify(getSnapshot(self), {maxLength: 200});
    }
  }))
  .views(self => ({
    get nextNodePosition() {
      const step = self.nodes.length % kFlowchartNewNodeCascade;
      return {
        x: kFlowchartNewNodeOrigin.x + step * kFlowchartNewNodeOffset,
        y: kFlowchartNewNodeOrigin.y + step * kFlowchartNewNodeOffset
      };
    }
  }))
  .actions(self => ({
    setSelectedIds(ids: string[]) {
      self.selection = ids.filter(id => self.getNode(id));
    },
    clearSelection() {
      self.selection = [];
    }
  }))
  .actions(self => ({
    /**
     * Adds a shape at `position`, or at the next cascaded position if none is given.
     * The new shape is not selected.
     */
    addNode(shape: FlowchartShape, position?: { x: number, y: number }) {
      const { x, y } = position ?? self.nextNodePosition;
      self.nodes.push({ shape, x, y });
      return self.nodes[self.nodes.length - 1];
    },
    moveNode(id: string, x: number, y: number) {
      self.getNode(id)?.setPosition(x, y);
    },
    /** Moves several shapes in one action, so dragging a selection is a single undo step. */
    moveNodes(moves: { id: string, x: number, y: number }[]) {
      moves.forEach(({ id, x, y }) => self.getNode(id)?.setPosition(x, y));
    },
    deleteNodes(ids: string[]) {
      const toDelete = new Set(ids);
      self.nodes
        .filter(node => toDelete.has(node.id))
        .forEach(node => self.nodes.remove(node));
      self.selection = self.selection.filter(id => !toDelete.has(id));
    }
  }))
  .actions(self => ({
    deleteSelection() {
      self.deleteNodes([...self.selection]);
    }
  }));

export interface FlowchartContentModelType extends Instance<typeof FlowchartContentModel> {}
