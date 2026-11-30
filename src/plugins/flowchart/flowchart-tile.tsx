import { observer } from "mobx-react";
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Node, NodeChange, NodePositionChange, ReactFlow, XYPosition } from "reactflow";
import { useContainerContext } from "../../components/document/container-context";
import { BasicEditableTileTitle } from "../../components/tiles/basic-editable-tile-title";
import { ITileProps } from "../../components/tiles/tile-component";
import { TileToolbar } from "../../components/toolbar/tile-toolbar";
import { useUIStore } from "../../hooks/use-stores";
import { userSelectTile } from "../../models/stores/ui";
import { hasSelectionModifier } from "../../utilities/event-utils";
import { HotKeys } from "../../utilities/hot-keys";
import { FlowchartContentModelType } from "./flowchart-content";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import { IFlowchartNodeData, kFlowchartNodeTypes, kSelectionPadding } from "./flowchart-nodes";
import "reactflow/dist/style.css";
import "./flowchart-tile.scss";

// Shapes are placed in canvas coordinates, and the canvas can't be panned or zoomed yet, so
// show it from the origin at full size.
const kDefaultViewport = { x: 0, y: 0, zoom: 1 };
// The keys that add to or take away from the selection, as in Drawing.
const kMultiSelectionKeys = ["Shift", "Meta", "Control"];

type DragPositions = Record<string, XYPosition>;

/**
 * Stops dragged shapes from going so far up or left that they (or their selection border) are
 * off the canvas, which can't be scrolled to bring them back. All the shapes in one drag are
 * shifted by the same amount, so a selection keeps its arrangement.
 */
function keepDraggedShapesOnCanvas(changes: NodeChange[]) {
  const dragged = changes.filter((c): c is NodePositionChange & { position: XYPosition } =>
    c.type === "position" && !!c.dragging && !!c.position);
  if (!dragged.length) return;
  const dx = Math.max(0, kSelectionPadding - Math.min(...dragged.map(c => c.position.x)));
  const dy = Math.max(0, kSelectionPadding - Math.min(...dragged.map(c => c.position.y)));
  if (dx || dy) {
    dragged.forEach(c => { c.position = { x: c.position.x + dx, y: c.position.y + dy }; });
  }
}

export const FlowchartToolComponent: React.FC<ITileProps> = observer(({ model, readOnly, tileElt }) => {
  const content = model.content as FlowchartContentModelType;
  const ui = useUIStore();
  const containerContext = useContainerContext();
  // React Flow builds its element ids from flowId, so each instance (including read-only copies
  // and thumbnails of the same tile) needs its own.
  const flowId = useId();

  // While a drag is under way the shapes follow the pointer here, and the model is only told
  // where they ended up once the drag stops, in one moveNodes call.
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

  // React Flow only knows about one press at a time, so two selection cases that Drawing
  // supports need help from here (both are set up on the press and used in handleNodesChange):
  // - A modifier-press on empty canvas starts a box that adds to the selection. React Flow
  //   clears the selection first, so the shapes selected before the press are kept here.
  // - A modifier-press on a selected shape takes it out of the selection as soon as the button
  //   goes down. That should only happen on a click, so it waits for the button to come up and
  //   is dropped if the press turns into a drag.
  const boxBaseSelection = useRef<Set<string> | null>(null);
  const pendingDeselect = useRef<string | null>(null);

  useEffect(() => {
    const handlePointerUp = () => {
      boxBaseSelection.current = null;
      const id = pendingDeselect.current;
      pendingDeselect.current = null;
      if (id && content.isSelected(id)) {
        content.setSelectedIds(content.selectedIds.filter(selectedId => selectedId !== id));
      }
    };
    window.addEventListener("mouseup", handlePointerUp);
    window.addEventListener("touchend", handlePointerUp);
    return () => {
      window.removeEventListener("mouseup", handlePointerUp);
      window.removeEventListener("touchend", handlePointerUp);
    };
  }, [content]);

  // The tile handles its own selection (see flowchart-registration), so that a modifier-press on
  // a shape changes the shape selection without also toggling this tile out of the selected
  // tiles, which would hide its toolbar. Any press in the tile makes it the one selected tile.
  // Capture phase, because React Flow stops the press from reaching anything above a shape.
  const handlePressCapture = useCallback((e: React.MouseEvent | React.TouchEvent) => {
    userSelectTile(ui, model, { append: false, readOnly, container: containerContext.model });
    if (readOnly) return;
    const target = e.target as HTMLElement;
    const modifier = hasSelectionModifier(e);
    const nodeId = target.closest<HTMLElement>(".react-flow__node")?.dataset.id;
    boxBaseSelection.current = modifier && target.classList.contains("react-flow__pane")
      ? new Set(content.selectedIds) : null;
    pendingDeselect.current = modifier && nodeId && content.isSelected(nodeId) ? nodeId : null;
  }, [containerContext.model, content, model, readOnly, ui]);

  // Delete and Backspace delete the selected shapes, the same as the toolbar's Delete button.
  // The keys are handled on the canvas, which takes focus when a shape or the canvas is clicked,
  // so typing Backspace in the tile's title never reaches this.
  const hotKeys = useMemo(() => {
    const deleteSelection = () => {
      if (!content.hasSelection) return false;
      content.deleteSelection();
      return true; // cancels the key's default action
    };
    const keys = new HotKeys();
    keys.register({ "delete": deleteSelection, "backspace": deleteSelection });
    return keys;
  }, [content]);
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!readOnly) hotKeys.dispatch(e);
  }, [hotKeys, readOnly]);

  const handleNodesChange = useCallback((changes: NodeChange[]) => {
    // Selection: apply React Flow's changes to the model's selection, in one action.
    const selectChanges = changes.filter(c => c.type === "select");
    if (selectChanges.length) {
      const selected = new Set(content.selectedIds);
      selectChanges.forEach(c => {
        if (c.type !== "select") return;
        if (c.selected) {
          selected.add(c.id);
        } else if (c.id !== pendingDeselect.current) {
          selected.delete(c.id);
        }
      });
      boxBaseSelection.current?.forEach(id => selected.add(id));
      // Keep the shapes' order so the selection doesn't depend on the order of clicks.
      const nextSelection = content.nodes.map(n => n.id).filter(id => selected.has(id));
      const current = content.selectedIds;
      const unchanged = nextSelection.length === current.length &&
        nextSelection.every((id, i) => id === current[i]);
      if (!unchanged) content.setSelectedIds(nextSelection);
    }

    // Dragging: positions arrive while dragging, then a final change with no position.
    keepDraggedShapesOnCanvas(changes);
    let nextDrag: DragPositions | undefined;
    const moves: { id: string, x: number, y: number }[] = [];
    changes.forEach(c => {
      if (c.type !== "position") return;
      if (c.dragging && c.position) {
        // A press that turns into a drag keeps the pressed shape selected.
        if (c.id === pendingDeselect.current) pendingDeselect.current = null;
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
    // Skip the re-render for a click, which ends a "drag" that never moved anything.
    const dragChanged = nextDrag &&
      (Object.keys(nextDrag).length || Object.keys(dragPositionsRef.current).length);
    if (nextDrag && dragChanged) updateDragPositions(nextDrag);
  }, [content, updateDragPositions]);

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
          defaultViewport={kDefaultViewport}
          // Otherwise dragging a shape to the edge scrolls the canvas, which can't be scrolled back.
          autoPanOnNodeDrag={false}
          nodesDraggable={!readOnly}
          elementsSelectable={!readOnly}
          nodesConnectable={false}
          nodesFocusable={false}
          // As in Drawing, pressing on empty canvas deselects everything, and dragging there draws
          // a box that selects the shapes inside it. Both arrive as "select" changes.
          selectionOnDrag={!readOnly}
          panOnDrag={false}
          zoomOnScroll={false}
          zoomOnPinch={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          disableKeyboardA11y
          attributionPosition="bottom-left"
          // React Flow listens for these keys on the whole document and cancels their default
          // action, so only the selection keys are turned on, and only where shapes can be
          // selected. Deleting goes through the toolbar and handleKeyDown instead.
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={readOnly ? null : kMultiSelectionKeys}
          panActivationKeyCode={null}
          zoomActivationKeyCode={null}
        />
      </div>
    </div>
    </FlowchartContentModelContext.Provider>
  );
});
FlowchartToolComponent.displayName = "FlowchartToolComponent";
