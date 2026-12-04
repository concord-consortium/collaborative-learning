import { observer } from "mobx-react";
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { Controls, Node, NodeChange, NodeDragHandler, ReactFlow, XYPosition } from "reactflow";
import { useContainerContext } from "../../../components/document/container-context";
import { BasicEditableTileTitle } from "../../../components/tiles/basic-editable-tile-title";
import { ITileProps } from "../../../components/tiles/tile-component";
import { TileToolbar } from "../../../components/toolbar/tile-toolbar";
import { useUIStore } from "../../../hooks/use-stores";
import { userSelectTile } from "../../../models/stores/ui";
import { layoutLabel, normalizeLabel } from "../flowchart-label";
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

/** The shape whose label is being edited, its label when the edit started, and the text typed so far. */
interface ILabelEdit { id: string; startText: string; text: string; }

function hasModifier(e: React.KeyboardEvent) {
  return e.shiftKey || e.metaKey || e.ctrlKey || e.altKey;
}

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
  const canvasRef = useRef<HTMLDivElement>(null);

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
      // otherwise show it too.
      selected: !readOnly && content.isSelected(node.id)
    };
  });

  // React Flow stops presses from reaching anything above a shape, so this listens in the capture
  // phase. Any press in the tile makes it the one selected tile. The tile handles its own
  // selection (see flowchart-registration), so a modifier-press on a shape doesn't also toggle
  // the tile out of the selection and hide its toolbar.
  const handlePressCapture = useCallback((e: React.MouseEvent | React.TouchEvent) => {
    userSelectTile(ui, model, { append: false, readOnly, container: containerContext.model });
    // A press in the label's text box is for the text. A press anywhere else in the tile ends
    // the edit: the text box loses focus too, but not on presses that React Flow cancels.
    if (!(e.target as HTMLElement).closest(".flowchart-label-editor")) saveLabelEdit();
  }, [containerContext.model, model, readOnly, saveLabelEdit, ui]);

  // Delete and Backspace delete the selected shapes, the same as the toolbar's Delete button.
  // Enter edits the label of the selected shape, when there is just one. The keys are handled on
  // the canvas, which takes focus when a shape or the canvas is clicked, so typing in the tile's
  // title never reaches this; a label's text box stops its keys from reaching it.
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // Only when the canvas itself has focus, not a zoom button or link inside it.
    if (e.target !== e.currentTarget || readOnly) return;
    if ((e.key === "Delete" || e.key === "Backspace") && content.hasSelection) {
      e.preventDefault();
      content.deleteSelection();
    } else if (e.key === "Enter" && !hasModifier(e) && content.selectedIds.size === 1) {
      e.preventDefault();
      const [id] = content.selectedIds;
      startLabelEdit(id);
    }
  }, [content, readOnly, startLabelEdit]);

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
      <div className="flowchart-canvas" ref={canvasRef} tabIndex={-1} onKeyDown={handleKeyDown}>
        <ReactFlow
          id={flowId}
          nodes={nodes}
          nodeTypes={kFlowchartNodeTypes}
          onNodesChange={readOnly ? undefined : handleNodesChange}
          onNodeDragStop={readOnly ? undefined : handleNodeDragStop}
          onNodeDoubleClick={readOnly ? undefined : (e, node) => startLabelEdit(node.id)}
          defaultViewport={kDefaultViewport}
          minZoom={kMinZoom}
          nodesDraggable={!readOnly}
          elementsSelectable={!readOnly}
          nodesConnectable={false}
          nodesFocusable={false}
          // Pressing on empty canvas deselects everything, and dragging there draws a box that
          // selects the shapes inside it. Dragging a shape to the canvas's edge pans the view.
          selectionOnDrag={!readOnly}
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
