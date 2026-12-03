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
import { layoutLabel, normalizeLabel } from "./flowchart-label";
import { IFlowchartSize } from "./flowchart-types";
import { IFlowchartNodeData, kFlowchartNodeTypes, kSelectionMargin } from "./flowchart-nodes";
import "reactflow/dist/style.css";
import "./flowchart-tile.scss";

// Shapes are placed in canvas coordinates, and the canvas can't be panned or zoomed yet, so
// show it from the origin at full size.
const kDefaultViewport = { x: 0, y: 0, zoom: 1 };
// The keys that add to or take away from the selection, as in Drawing.
const kMultiSelectionKeys = ["Shift", "Meta", "Control"];

type DragPositions = Record<string, XYPosition>;

/** The shape whose label is being edited, its label when the edit started, and the text typed so far. */
interface ILabelEdit { id: string; startText: string; text: string; }


/**
 * How far to shift the span [start, end] so that it, plus the selection margin, fits in
 * [0, size]. The start edge wins when the span is too big to fit.
 */
function shiftOntoCanvas(start: number, end: number, size: number) {
  const intoEnd = size > 0 ? Math.min(0, size - kSelectionMargin - end) : 0;
  return Math.max(intoEnd, kSelectionMargin - start);
}

/**
 * Keeps dragged shapes, and their selection borders, inside the canvas, which can't be panned
 * to bring them back. All the shapes in one drag are shifted by the same amount, so a selection
 * keeps its arrangement. A canvas size of 0 (not laid out yet) only limits the top and left.
 */
function keepDraggedShapesOnCanvas(changes: NodeChange[], canvas: IFlowchartSize,
    sizeOf: (id: string) => IFlowchartSize | undefined) {
  const dragged = changes.filter((c): c is NodePositionChange & { position: XYPosition } =>
    c.type === "position" && !!c.dragging && !!c.position);
  if (!dragged.length) return;
  const bounds = dragged.map(c => {
    const size = sizeOf(c.id) ?? { width: 0, height: 0 };
    return { x: c.position.x, y: c.position.y, right: c.position.x + size.width,
      bottom: c.position.y + size.height };
  });
  const dx = shiftOntoCanvas(Math.min(...bounds.map(b => b.x)),
    Math.max(...bounds.map(b => b.right)), canvas.width);
  const dy = shiftOntoCanvas(Math.min(...bounds.map(b => b.y)),
    Math.max(...bounds.map(b => b.bottom)), canvas.height);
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

  const canvasRef = useRef<HTMLDivElement>(null);

  // While a drag is under way the shapes follow the pointer here, and the model is only told
  // where they ended up once the drag stops, in one moveNodes call.
  const dragPositionsRef = useRef<DragPositions>({});
  const [dragPositions, setDragPositions] = useState<DragPositions>({});
  const updateDragPositions = useCallback((next: DragPositions) => {
    dragPositionsRef.current = next;
    setDragPositions(next);
  }, []);
  const [, setRenderCount] = useState(0);
  const rerender = useCallback(() => setRenderCount(n => n + 1), []);

  // While a label is being edited the text is kept here, and the shape grows or shrinks to fit it
  // on screen; the model is only changed when the edit is saved. Saving reads the ref, since the
  // text box can lose focus in the same tick as a state change (as with valueRef in
  // cell-text-editor.tsx).
  const labelEditRef = useRef<ILabelEdit | null>(null);
  const [labelEdit, setLabelEdit] = useState<ILabelEdit | null>(null);
  const updateLabelEdit = useCallback((next: ILabelEdit | null) => {
    labelEditRef.current = next;
    setLabelEdit(next);
  }, []);

  const startLabelEdit = useCallback((id: string) => {
    const node = content.getNode(id);
    // A double-click in the text box (to select a word) shouldn't start the edit over.
    if (readOnly || !node || labelEditRef.current?.id === id) return;
    content.setSelectedIds([id]);
    updateLabelEdit({ id, startText: node.text, text: node.text });
  }, [content, readOnly, updateLabelEdit]);

  const saveLabelEdit = useCallback(() => {
    const edit = labelEditRef.current;
    if (!edit) return;
    updateLabelEdit(null);
    const node = content.getNode(edit.id);
    const text = normalizeLabel(edit.text);
    // Comparing with the text the edit started with, not the label now, means an edit that
    // changed nothing never writes over a change another user made meanwhile.
    if (node && text !== normalizeLabel(edit.startText)) {
      content.setNodeLabel(edit.id, text, layoutLabel(node.shape, text).size);
    }
  }, [content, updateLabelEdit]);

  const cancelLabelEdit = useCallback(() => updateLabelEdit(null), [updateLabelEdit]);

  // Undo or another user can remove the shape being edited. Focus, if it's still in the shape's
  // text box (which React Flow removes a render later) or already lost, goes back to the canvas.
  const editedNode = labelEdit && !readOnly ? content.getNode(labelEdit.id) : undefined;
  useEffect(() => {
    if (labelEdit && !editedNode) {
      updateLabelEdit(null);
      const focused = document.activeElement;
      if (focused === document.body || focused?.closest(".flowchart-label-editor")) {
        canvasRef.current?.focus();
      }
    }
  }, [editedNode, labelEdit, updateLabelEdit]);

  const nodes: Node<IFlowchartNodeData>[] = content.nodeList.map(node => {
    const editing = labelEdit && node === editedNode;
    const size = editing ? layoutLabel(node.shape, labelEdit.text).size : node;
    return {
      id: node.id,
      type: node.shape,
      position: dragPositions[node.id] ?? { x: node.x, y: node.y },
      data: {
        width: size.width,
        height: size.height,
        text: node.text,
        editor: editing
          ? {
              text: labelEdit.startText,
              onChange: (text: string) => updateLabelEdit({ ...labelEdit, text }),
              onSave: saveLabelEdit,
              onCancel: cancelLabelEdit
            }
          : undefined
      },
      // Selection lives on the shared content, so a read-only copy of the same document would
      // otherwise show it too. Drawing hides it there as well.
      selected: !readOnly && content.isSelected(node.id)
    };
  });

  // Two selection cases that Drawing supports and React Flow doesn't are handled here. Both are
  // set up on the press, then finished in handleNodesChange or on the release:
  // - A modifier-press on empty canvas starts a box that adds to the selection. React Flow
  //   clears the selection first, so the shapes selected before the press are kept here.
  // - React Flow takes a modifier-pressed shape that is already selected out of the selection as
  //   soon as the button goes down. That should only happen on a click, so the deselect waits for
  //   the button to come up and is dropped if the press turns into a drag.
  const boxBaseSelection = useRef<Set<string> | null>(null);
  const pendingDeselect = useRef<string | null>(null);

  useEffect(() => {
    const applyPendingDeselect = () => {
      const id = pendingDeselect.current;
      pendingDeselect.current = null;
      if (id && content.isSelected(id)) {
        const next = new Set(content.selectedIds);
        next.delete(id);
        content.setSelectedIds(next);
      }
    };
    const endBox = () => { boxBaseSelection.current = null; };
    // The two cases need opposite phases on the release. React Flow drags shapes with d3-drag,
    // which stops the release from going any further, so the deselect listens in the capture
    // phase (d3's own capture listener is added on each press, after this one, so this runs
    // first). React Flow's empty-canvas release clears the selection again unless a box was
    // drawn, so the box's base selection lasts until after that, in the bubble phase.
    const listeners: [string, () => void, boolean][] = [
      ["mouseup", applyPendingDeselect, true], ["touchend", applyPendingDeselect, true],
      ["mouseup", endBox, false], ["touchend", endBox, false]
    ];
    listeners.forEach(([type, listener, capture]) => window.addEventListener(type, listener, capture));
    return () => {
      listeners.forEach(([type, listener, capture]) => window.removeEventListener(type, listener, capture));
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
    // A press in the label's text box is for the text. A press anywhere else in the tile ends
    // the edit: the text box loses focus too, but not on presses that React Flow cancels.
    if (target.closest(".flowchart-label-editor")) return;
    saveLabelEdit();
    const modifier = hasSelectionModifier(e);
    const nodeId = target.closest<HTMLElement>(".react-flow__node")?.dataset.id;
    boxBaseSelection.current = modifier && target.classList.contains("react-flow__pane")
      ? new Set(content.selectedIds) : null;
    pendingDeselect.current = modifier && nodeId && content.isSelected(nodeId) ? nodeId : null;
  }, [containerContext.model, content, model, readOnly, saveLabelEdit, ui]);

  // Delete and Backspace delete the selected shapes, the same as the toolbar's Delete button.
  // Enter edits the label of the selected shape, when there is just one. The keys are handled on
  // the canvas, which takes focus when a shape or the canvas is clicked, so typing in the tile's
  // title never reaches this; a label's text box stops its keys from reaching it.
  const hotKeys = useMemo(() => {
    const deleteSelection = () => {
      if (!content.hasSelection) return false;
      content.deleteSelection();
      return true; // cancels the key's default action
    };
    const editLabel = () => {
      if (content.selectedIds.size !== 1) return false;
      const [id] = content.selectedIds;
      startLabelEdit(id);
      return true;
    };
    const keys = new HotKeys();
    keys.register({ "delete": deleteSelection, "backspace": deleteSelection, "return": editLabel });
    return keys;
  }, [content, startLabelEdit]);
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
      const current = content.selectedIds;
      const unchanged = selected.size === current.size && Array.from(selected).every(id => current.has(id));
      if (!unchanged) {
        content.setSelectedIds(selected);
      } else if (selectChanges.some(c => c.type === "select" && c.selected !== selected.has(c.id))) {
        // React Flow has already marked the shapes as it reported them, so when this keeps a
        // shape it reported as deselected (or the reverse), re-render to hand it the model's
        // selection again. Otherwise the shape is drawn unselected and left out of drags.
        rerender();
      }
    }

    // Dragging: positions arrive while dragging, then a final change with no position.
    const canvas = canvasRef.current;
    keepDraggedShapesOnCanvas(changes,
      { width: canvas?.clientWidth ?? 0, height: canvas?.clientHeight ?? 0 }, id => content.getNode(id));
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
  }, [content, rerender, updateDragPositions]);

  return (
    <FlowchartContentModelContext.Provider value={content}>
    <div className="tile-content flowchart-tool"
        onMouseDownCapture={handlePressCapture} onTouchStartCapture={handlePressCapture}>
      <BasicEditableTileTitle />
      <TileToolbar tileType="flowchart" readOnly={!!readOnly} tileElement={tileElt} />
      <div className="flowchart-canvas" ref={canvasRef} tabIndex={-1} onKeyDown={handleKeyDown}>
        <ReactFlow
          id={flowId}
          nodes={nodes}
          nodeTypes={kFlowchartNodeTypes}
          onNodesChange={readOnly ? undefined : handleNodesChange}
          onNodeDoubleClick={readOnly ? undefined : (e, node) => startLabelEdit(node.id)}
          defaultViewport={kDefaultViewport}
          // Otherwise dragging a shape to the edge pans the view, which can't be panned back.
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
          // action, so only the multi-selection keys are turned on, and only where shapes can be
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
