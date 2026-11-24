import { observer } from "mobx-react";
import React, { useCallback, useId, useRef, useState } from "react";
import { Node, NodeChange, ReactFlow, XYPosition } from "reactflow";
import { BasicEditableTileTitle } from "../../components/tiles/basic-editable-tile-title";
import { ITileProps } from "../../components/tiles/tile-component";
import { TileToolbar } from "../../components/toolbar/tile-toolbar";
import { HotKeys } from "../../utilities/hot-keys";
import { FlowchartContentModelType } from "./flowchart-content";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import { IFlowchartNodeData, kFlowchartNodeTypes } from "./flowchart-nodes";
import "reactflow/dist/style.css";
import "./flowchart-tile.scss";

// Shapes are placed in canvas coordinates, and the canvas can't be panned or zoomed yet, so
// show it from the origin at full size.
const kDefaultViewport = { x: 0, y: 0, zoom: 1 };

type DragPositions = Record<string, XYPosition>;

export const FlowchartToolComponent: React.FC<ITileProps> = observer(({ model, readOnly, tileElt }) => {
  const content = model.content as FlowchartContentModelType;
  // React Flow builds its element ids from this, so each instance (including read-only copies
  // and thumbnails of the same tile) needs its own.
  const flowId = useId();

  // While a drag is under way the shapes follow the pointer here, and the model is only told
  // where they ended up once the drag stops. That keeps each drag to one change (and one undo
  // step) rather than one per mouse move.
  const dragPositionsRef = useRef<DragPositions>({});
  const [dragPositions, setDragPositions] = useState<DragPositions>({});
  const updateDragPositions = useCallback((next: DragPositions) => {
    dragPositionsRef.current = next;
    setDragPositions(next);
  }, []);

  const nodes: Node<IFlowchartNodeData>[] = content.nodes.map(node => ({
    id: node.id,
    type: node.shape,
    position: dragPositions[node.id] ?? { x: node.x, y: node.y },
    data: { width: node.width, height: node.height },
    // Selection lives on the shared content, so a read-only copy of the same document would
    // otherwise show it too. Drawing hides it there as well.
    selected: !readOnly && content.isSelected(node.id)
  }));

  // Delete and Backspace delete the selected shapes, the same as the toolbar's Delete button.
  // The keys are handled on the canvas, which takes focus when a shape or the canvas is clicked,
  // so typing Backspace in the tile's title never reaches this.
  const hotKeys = useRef<HotKeys>();
  if (!hotKeys.current) {
    const deleteSelection = () => {
      if (!content.hasSelection) return false;
      content.deleteSelection();
      return true; // cancels the key's default action
    };
    hotKeys.current = new HotKeys();
    hotKeys.current.register({ "delete": deleteSelection, "backspace": deleteSelection });
  }
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!readOnly) hotKeys.current?.dispatch(e);
  }, [readOnly]);

  const handleNodesChange = useCallback((changes: NodeChange[]) => {
    // Selection: apply React Flow's changes to the model's selection, in one action.
    const selectChanges = changes.filter(c => c.type === "select");
    if (selectChanges.length) {
      const selected = new Set(content.selection);
      selectChanges.forEach(c => {
        if (c.type !== "select") return;
        if (c.selected) {
          selected.add(c.id);
        } else {
          selected.delete(c.id);
        }
      });
      // Keep the shapes' order so the selection doesn't depend on the order of clicks.
      const nextSelection = content.nodes.map(n => n.id).filter(id => selected.has(id));
      const unchanged = nextSelection.length === content.selection.length &&
        nextSelection.every((id, i) => id === content.selection[i]);
      if (!unchanged) content.setSelectedIds(nextSelection);
    }

    // Dragging: positions arrive while dragging, then a final change with no position.
    let nextDrag: DragPositions | undefined;
    const moves: { id: string, x: number, y: number }[] = [];
    changes.forEach(c => {
      if (c.type !== "position") return;
      if (c.dragging && c.position) {
        nextDrag = { ...(nextDrag ?? dragPositionsRef.current), [c.id]: c.position };
      } else if (!c.dragging) {
        const current = nextDrag ?? dragPositionsRef.current;
        const end = c.position ?? current[c.id];
        if (end) moves.push({ id: c.id, x: end.x, y: end.y });
        const { [c.id]: _done, ...rest } = current;
        nextDrag = rest;
      }
    });
    if (moves.length) content.moveNodes(moves);
    if (nextDrag) updateDragPositions(nextDrag);
  }, [content, updateDragPositions]);

  return (
    <FlowchartContentModelContext.Provider value={content}>
    <div className="tile-content flowchart-tool">
      <BasicEditableTileTitle />
      <TileToolbar tileType="flowchart" readOnly={!!readOnly} tileElement={tileElt} />
      <div className="flowchart-canvas" tabIndex={-1} onKeyDown={handleKeyDown}>
        <ReactFlow
          id={flowId}
          nodes={nodes}
          nodeTypes={kFlowchartNodeTypes}
          onNodesChange={readOnly ? undefined : handleNodesChange}
          defaultViewport={kDefaultViewport}
          nodesDraggable={!readOnly}
          elementsSelectable={!readOnly}
          nodesConnectable={false}
          nodesFocusable={false}
          // Like Drawing: pressing on empty canvas deselects everything, and dragging there draws
          // a box that selects the shapes inside it. Both arrive as "select" changes.
          selectionOnDrag={!readOnly}
          panOnDrag={false}
          zoomOnScroll={false}
          zoomOnPinch={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          disableKeyboardA11y
          // React Flow listens for these keys on the whole document and cancels their default
          // action. Shift (to add to the selection, as in Drawing) is the only one used; delete
          // goes through the toolbar and the tile's own key handling instead.
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={readOnly ? null : "Shift"}
          panActivationKeyCode={null}
          zoomActivationKeyCode={null}
          attributionPosition="bottom-left"
        />
      </div>
    </div>
    </FlowchartContentModelContext.Provider>
  );
});
FlowchartToolComponent.displayName = "FlowchartToolComponent";
