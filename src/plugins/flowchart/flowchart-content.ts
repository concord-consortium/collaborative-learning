import { reaction } from "mobx";
import { addDisposer, getSnapshot, types, Instance } from "mobx-state-tree";
import stringify from "json-stringify-pretty-compact";
import { TileContentModel } from "../../models/tiles/tile-content";
import { ITileExportOptions } from "../../models/tiles/tile-content-info";
import { uniqueId } from "../../utilities/js-utils";
import {
  FlowchartShape, IFlowchartSize, kFlowchartMinSize, kFlowchartNewNodeOffset, kFlowchartNewNodeOrigin,
  kFlowchartNewNodeSpots, kFlowchartShapes, kFlowchartTileType
} from "./flowchart-types";

export const FlowchartNodeModel = types
  .model("FlowchartNode", {
    id: types.optional(types.identifier, () => uniqueId()),
    shape: types.enumeration<FlowchartShape>("FlowchartShape", kFlowchartShapes),
    x: 0,
    y: 0,
    // Saved rather than derived from the shape, so a shape can be bigger than its minimum.
    width: 0,
    height: 0,
    text: ""
  })
  .preProcessSnapshot(snapshot => {
    // Raise a missing or too-small size to the shape's minimum. An unknown shape is left for
    // MST's own validation to reject.
    const minSize = kFlowchartMinSize[snapshot.shape];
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
    /**
     * Sets the label and the size that fits it, in one action so a label edit is one undo step.
     * The size is never less than the shape's minimum.
     */
    setLabel(text: string, size: IFlowchartSize) {
      const minSize = kFlowchartMinSize[self.shape];
      self.text = text;
      self.width = Math.max(size.width, minSize.width);
      self.height = Math.max(size.height, minSize.height);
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
    nodes: types.map(FlowchartNodeModel)
  })
  .volatile(self => ({
    // Ids of the selected shapes. Selection is not saved with the document. It is replaced
    // rather than changed in place, so MobX sees every change.
    selection: new Set<string>()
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
    // Undo, redo and remote changes can remove a selected shape without going through the
    // actions below, so selection is always read through the shapes that still exist.
    get selectedIds() {
      return new Set(Array.from(self.selection).filter(id => self.getNode(id)));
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
     * The first spot down the diagonal that no shape is sitting on exactly, so shapes added one
     * after another don't stack. When every spot is taken, it cycles through them by shape count.
     */
    get nextNodePosition() {
      const spot = (step: number) => ({
        x: kFlowchartNewNodeOrigin.x + step * kFlowchartNewNodeOffset,
        y: kFlowchartNewNodeOrigin.y + step * kFlowchartNewNodeOffset
      });
      const isTaken = ({ x, y }: { x: number, y: number }) =>
        self.nodeList.some(node => node.x === x && node.y === y);
      for (let step = 0; step < kFlowchartNewNodeSpots; step++) {
        if (!isTaken(spot(step))) return spot(step);
      }
      return spot(self.nodes.size % kFlowchartNewNodeSpots);
    }
  }))
  .actions(self => ({
    setSelectedIds(ids: Iterable<string>) {
      self.selection = new Set(Array.from(ids).filter(id => self.getNode(id)));
    }
  }))
  .actions(self => ({
    afterCreate() {
      // Prune stale ids (see selectedIds), so a shape brought back by redo isn't reselected.
      addDisposer(self, reaction(
        () => self.selectedIds.size !== self.selection.size,
        isStale => { if (isStale) self.setSelectedIds(self.selection); }
      ));
    }
  }))
  .actions(self => ({
    /** Adds a shape at `position`, or at `nextNodePosition`. The new shape is not selected. */
    addNode(shape: FlowchartShape, position?: { x: number, y: number }) {
      const { x, y } = position ?? self.nextNodePosition;
      return self.nodes.put({ id: uniqueId(), shape, x, y });
    },
    /** Moves several shapes in one action, so a drag is a single undo step. */
    moveNodes(moves: { id: string, x: number, y: number }[]) {
      moves.forEach(({ id, x, y }) => self.getNode(id)?.setPosition(x, y));
    },
    setNodeLabel(id: string, text: string, size: IFlowchartSize) {
      self.getNode(id)?.setLabel(text, size);
    },
    deleteNodes(ids: Iterable<string>) {
      const toDelete = new Set(ids);
      toDelete.forEach(id => self.nodes.delete(id));
      self.selection = new Set(Array.from(self.selection).filter(id => !toDelete.has(id)));
    }
  }))
  .actions(self => ({
    deleteSelection() {
      self.deleteNodes(self.selectedIds);
    }
  }));

export interface FlowchartContentModelType extends Instance<typeof FlowchartContentModel> {}
