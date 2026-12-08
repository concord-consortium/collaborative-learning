import { observer } from "mobx-react";
import React, { useCallback, useId, useState } from "react";
import {
  Controls, Node, NodeChange, NodeDragHandler, ReactFlow, SelectionMode, XYPosition
} from "reactflow";
import { useContainerContext } from "../../../components/document/container-context";
import { BasicEditableTileTitle } from "../../../components/tiles/basic-editable-tile-title";
import { ITileProps } from "../../../components/tiles/tile-component";
import { TileToolbar } from "../../../components/toolbar/tile-toolbar";
import { useUIStore } from "../../../hooks/use-stores";
import { userSelectTile } from "../../../models/stores/ui";
import { isFlowchartContentModel } from "../models/flowchart-content";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import { FlowchartFitViewOnLoad, kFlowchartFitViewOptions } from "./flowchart-fit-view-on-load";
import { IFlowchartNodeData, kFlowchartNodeTypes } from "./flowchart-nodes";
import "reactflow/dist/style.css";
import "./flowchart-tile.scss";

// Each viewer starts at the top left at full size (see FlowchartFitViewOnLoad for when it doesn't),
// and can zoom or fit the view with the controls.
const kDefaultViewport = { x: 0, y: 0, zoom: 1 };
// Fit view can't zoom out past this, so it is well below React Flow's default of 0.5, which
// leaves out shapes spread more than twice the canvas's width apart.
const kMinZoom = 0.1;
// The keys that add to or take away from the selection.
const kMultiSelectionKeys = ["Shift", "Meta", "Control"];

export const FlowchartToolComponent: React.FC<ITileProps> = observer(({ model, readOnly, tileElt }) => {
  const content = model.content;
  if (!isFlowchartContentModel(content)) {
    throw new Error("FlowchartToolComponent must be used with Flowchart content");
  }
  const ui = useUIStore();
  const containerContext = useContainerContext();
  // React Flow builds its element ids from flowId, so each instance (including read-only copies
  // and thumbnails of the same tile) needs its own.
  const flowId = useId();

  // Where the dragged shapes are while a drag is under way. The model only gets the final
  // positions, when the drag stops, so a drag is a single undo step.
  const [dragPositions, setDragPositions] = useState<Record<string, XYPosition>>({});
  // Whether there were shapes when the tile first rendered (see FlowchartFitViewOnLoad).
  const [hadShapesOnLoad] = useState(() => content.nodes.size > 0);

  const nodes: Node<IFlowchartNodeData>[] = content.nodeList.map(node => ({
    id: node.id,
    type: node.shape,
    position: dragPositions[node.id] ?? { x: node.x, y: node.y },
    data: { width: node.width, height: node.height },
    // Selection lives on the shared content, so a read-only copy of the same document would
    // otherwise show it too.
    selected: !readOnly && content.isSelected(node.id)
  }));

  // React Flow stops presses from reaching anything above a shape, so this listens in the capture
  // phase. Any press in the tile makes it the one selected tile. The tile handles its own
  // selection (see flowchart-registration), so a modifier-press on a shape doesn't also toggle
  // the tile out of the selection and hide its toolbar.
  const handlePressCapture = useCallback(() => {
    userSelectTile(ui, model, { append: false, readOnly, container: containerContext.model });
  }, [containerContext.model, model, readOnly, ui]);

  // Delete and Backspace delete the selected shapes, the same as the toolbar's Delete button.
  // The keys are handled on the canvas, which takes focus when a shape or the canvas is clicked,
  // so typing Backspace in the tile's title never reaches this.
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // Only when the canvas itself has focus, not a zoom button or link inside it.
    if (e.target !== e.currentTarget) return;
    if (readOnly || !content.hasSelection || (e.key !== "Delete" && e.key !== "Backspace")) return;
    e.preventDefault();
    content.deleteSelection();
  }, [content, readOnly]);

  const handleNodesChange = useCallback((changes: NodeChange[]) => {
    const selected = new Set(content.selectedIds);
    let selectionChanged = false;
    const dragged: Record<string, XYPosition> = {};
    changes.forEach(c => {
      if (c.type === "select") {
        selectionChanged = true;
        if (c.selected) {
          selected.add(c.id);
        } else {
          selected.delete(c.id);
        }
      } else if (c.type === "position" && c.dragging && c.position) {
        dragged[c.id] = c.position;
      }
    });
    if (selectionChanged) content.setSelectedIds(selected);
    if (Object.keys(dragged).length) setDragPositions(current => ({ ...current, ...dragged }));
  }, [content]);

  // React Flow also calls this after a click that didn't move anything, so only moved shapes
  // are saved.
  const handleNodeDragStop: NodeDragHandler = useCallback((_e, _node, draggedNodes) => {
    const moves = draggedNodes
      .filter(({ id, position }) => {
        const node = content.getNode(id);
        return node && (node.x !== position.x || node.y !== position.y);
      })
      .map(({ id, position }) => ({ id, x: position.x, y: position.y }));
    if (moves.length) content.moveNodes(moves);
    setDragPositions({});
  }, [content]);

  return (
    <FlowchartContentModelContext.Provider value={content}>
      <div className="tile-content flowchart-tool"
          onMouseDownCapture={handlePressCapture} onTouchStartCapture={handlePressCapture}>
        <BasicEditableTileTitle />
        <TileToolbar tileType="flowchart" readOnly={!!readOnly} tileElement={tileElt} />
        <div className="flowchart-canvas" tabIndex={-1} onKeyDown={handleKeyDown}>
          <ReactFlow
            id={flowId}
            nodes={nodes}
            nodeTypes={kFlowchartNodeTypes}
            onNodesChange={readOnly ? undefined : handleNodesChange}
            onNodeDragStop={readOnly ? undefined : handleNodeDragStop}
            defaultViewport={kDefaultViewport}
            minZoom={kMinZoom}
            nodesDraggable={!readOnly}
            elementsSelectable={!readOnly}
            nodesConnectable={false}
            nodesFocusable={false}
            // Pressing on empty canvas deselects everything, and dragging there draws a box that
            // selects every shape it touches. Dragging a shape to the canvas's edge pans the view.
            selectionOnDrag={!readOnly}
            selectionMode={SelectionMode.Partial}
            panOnDrag={false}
            // The wheel and double-click don't zoom, so the wheel still scrolls the document. The
            // view is zoomed with the controls.
            zoomOnScroll={false}
            zoomOnPinch={false}
            zoomOnDoubleClick={false}
            preventScrolling={false}
            disableKeyboardA11y
            attributionPosition="bottom-left"
            // React Flow listens for these keys on the whole document and cancels their default
            // action, so only the multi-selection keys are turned on, and only where shapes can be
            // selected. Deleting goes through the toolbar and handleKeyDown instead.
            deleteKeyCode={null}
            selectionKeyCode={null}
            multiSelectionKeyCode={readOnly ? null : kMultiSelectionKeys}
            panActivationKeyCode={null}
            zoomActivationKeyCode={null}
          >
            <Controls showInteractive={false} fitViewOptions={kFlowchartFitViewOptions} />
            {hadShapesOnLoad && <FlowchartFitViewOnLoad />}
          </ReactFlow>
        </div>
      </div>
    </FlowchartContentModelContext.Provider>
  );
});
FlowchartToolComponent.displayName = "FlowchartToolComponent";
