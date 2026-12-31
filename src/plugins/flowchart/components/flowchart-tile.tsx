import classNames from "classnames";
import { observer } from "mobx-react";
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  Connection, ConnectionLineType, ConnectionMode, Edge, EdgeChange, MarkerType, Node, NodeChange,
  NodeDragHandler, OnConnectStartParams, ReactFlow, ReactFlowProvider, SelectionMode, useStoreApi, XYPosition
} from "reactflow";
import { useContainerContext } from "../../../components/document/container-context";
import { BasicEditableTileTitle } from "../../../components/tiles/basic-editable-tile-title";
import { ITileProps } from "../../../components/tiles/tile-component";
import { TileToolbar } from "../../../components/toolbar/tile-toolbar";
import { ClueTileAccessibilityBridge } from "../../../hooks/use-clue-accessibility";
import { useLiveAnnouncer } from "../../../hooks/use-live-announcer";
import { useUIStore } from "../../../hooks/use-stores";
import { userSelectTile } from "../../../models/stores/ui";
import { getEditableTitleElement } from "../../../utilities/dom-utils";
import { layoutLabel, normalizeLabel } from "../flowchart-label";
import {
  FlowchartArrows, isFlowchartPoint, IWireEnd, kFlowchartMaxZoom, kFlowchartMinZoom
} from "../flowchart-types";
import { isFlowchartContentModel } from "../models/flowchart-content";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import {
  getShapeId, getTabbableWire, getTabStops, getWireId, isInLabelEditor, isInShape, kCanvasClass, kPointClass,
  kShapeClass, kWireClass
} from "./flowchart-dom";
import { FlowchartFitViewAlways, FlowchartFitViewOnLoad } from "./flowchart-fit-view";
import {
  IFlowchartNodeData, kFlowchartNodeTypes, kFlowchartShapeStyle, shapeAriaLabel
} from "./flowchart-nodes";
import { IFlowchartWireData, kFlowchartEdgeTypes, wireAriaLabel } from "./flowchart-wire";
import "reactflow/dist/style.css";
import "./flowchart-tile.scss";

// Each viewer starts at the top left at full size (see FlowchartFitViewOnLoad for when it doesn't),
// and can zoom or fit the view from the toolbar. A read-only copy always fits every shape.
const kDefaultViewport = { x: 0, y: 0, zoom: 1 };
// The keys that add to or take away from the selection.
const kMultiSelectionKeys = ["Shift", "Meta", "Control"];
// How far each arrow key moves the selected shapes.
const kArrowKeyMoves: Record<string, XYPosition> = {
  ArrowLeft: { x: -10, y: 0 }, ArrowRight: { x: 10, y: 0 }, ArrowUp: { x: 0, y: -10 }, ArrowDown: { x: 0, y: 10 }
};
const kArrowhead = { type: MarkerType.ArrowClosed, color: kFlowchartShapeStyle.stroke };
// While a wire end is dragged, React Flow hides the wire and draws this line in its place.
const kDraggedWireStyle = {
  stroke: kFlowchartShapeStyle.stroke, strokeWidth: kFlowchartShapeStyle.strokeWidth,
  strokeDasharray: "none", strokeLinecap: "butt" as const
};

/** The shape or wire whose label is being edited, its label when the edit started, and the text typed so far. */
interface ILabelEdit { id: string; startText: string; text: string; }

/** A wire being dragged from a point, whether it was dropped on another point, and whether Escape cancelled it. */
interface IWireDrag { from: IWireEnd; connected: boolean; cancelled?: boolean; }

/** The shape and point of the connection point an element is in, if it is in one. */
function pointEnd(elt: Element): IWireEnd | undefined {
  const pointElt = elt.closest<HTMLElement>(`.${kPointClass}`);
  const node = pointElt?.dataset.nodeid;
  const point = pointElt?.dataset.handleid;
  return node && isFlowchartPoint(point) ? { node, point } : undefined;
}

/** Hands the tile React Flow's cancelConnection, which only a component inside the provider can reach. */
const CancelConnection = ({ cancelRef }: { cancelRef: React.MutableRefObject<(() => void) | undefined> }) => {
  const store = useStoreApi();
  useEffect(() => { cancelRef.current = () => store.getState().cancelConnection(); }, [cancelRef, store]);
  return null;
};

export const FlowchartToolComponent: React.FC<ITileProps> = observer(({
  model, readOnly, tileElt, onRegisterTileApi, onUnregisterTileApi
}) => {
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
  // Tells a screen reader when a wire is connected or cancelled, which focus alone doesn't show.
  const { announcerRef, announce } = useLiveAnnouncer();

  // The wire tool in use, if any. While one is, clicking or dragging between points places wires and
  // nothing can be selected, dragged or edited.
  const wireTool = readOnly ? undefined : content.wireTool;
  // The first end of a half-placed wire. Picking another wire tool, or putting it away, cancels it.
  const [wireStart, setWireStart] = useState<IWireEnd | null>(null);
  useEffect(() => setWireStart(null), [wireTool]);
  // Undo or another user removing the start's shape cancels it too, so redo doesn't bring it back.
  const wireStartRemoved = !!wireStart && !content.getNode(wireStart.node);
  useEffect(() => { if (wireStartRemoved) setWireStart(null); }, [wireStartRemoved]);
  // The wire being dragged from a point, if any (see handleConnectStart). The point it's dragged
  // from shows as the wire's start while the drag is under way.
  const wireDragRef = useRef<IWireDrag | null>(null);
  const [wireDragStart, setWireDragStart] = useState<IWireEnd | null>(null);
  const cancelConnectionRef = useRef<() => void>();
  // Set when a drag ends, so the click the browser sends straight after the release, if any, isn't
  // taken for a click on a point.
  const ignoreClickRef = useRef(false);
  // Whether a wire end is being dragged, which shows the points.
  const [movingWireEnd, setMovingWireEnd] = useState(false);

  // The label being edited. A shape is sized to it on screen, and the model only changes when the
  // edit is saved. Handlers read the ref, since the text box can lose focus in the same tick as a
  // state change.
  const labelEditRef = useRef<ILabelEdit | null>(null);
  const [labelEdit, setLabelEdit] = useState<ILabelEdit | null>(null);
  const updateLabelEdit = useCallback((next: ILabelEdit | null) => {
    labelEditRef.current = next;
    setLabelEdit(next);
  }, []);

  // The shape or wire under the pointer. Only shown in Select mode, on something not selected, and
  // never while a label is edited.
  const [hoveredId, setHoveredId] = useState<string>();

  const getLabeled = useCallback((id: string) => content.getNode(id) ?? content.getWire(id), [content]);

  const startLabelEdit = useCallback((id: string) => {
    const labeled = getLabeled(id);
    // A double-click in the text box (to select a word) shouldn't start the edit over.
    if (!labeled || labelEditRef.current?.id === id) return;
    content.setSelectedIds([id]);
    updateLabelEdit({ id, startText: labeled.text, text: labeled.text });
  }, [content, getLabeled, updateLabelEdit]);

  const saveLabelEdit = useCallback(() => {
    const edit = labelEditRef.current;
    if (!edit) return;
    updateLabelEdit(null);
    const text = normalizeLabel(edit.text);
    // Comparing with the text the edit started with, not the label now, means an edit that
    // changed nothing never writes over a change another user made meanwhile.
    if (text === normalizeLabel(edit.startText)) return;
    const node = content.getNode(edit.id);
    if (node) {
      content.setNodeLabel(edit.id, text, layoutLabel(node.shape, text).size);
    } else {
      content.setWireLabel(edit.id, text);
    }
  }, [content, updateLabelEdit]);

  const changeLabelEdit = useCallback((text: string) => {
    const edit = labelEditRef.current;
    if (edit) updateLabelEdit({ ...edit, text });
  }, [updateLabelEdit]);

  const cancelLabelEdit = useCallback(() => updateLabelEdit(null), [updateLabelEdit]);

  // Undo or another user can remove the shape or wire being edited. The edit ends, and focus goes
  // back to the canvas unless it has already moved somewhere else.
  const edited = labelEdit && !readOnly ? getLabeled(labelEdit.id) : undefined;
  useEffect(() => {
    if (labelEdit && !edited) {
      updateLabelEdit(null);
      const focused = document.activeElement;
      const isFocusLost = focused === document.body;
      // When a wire is removed, focus moves from its label to the canvas. When a shape is removed,
      // ShapeNode moves focus to a nearby shape instead.
      const isInWireLabelEditor = isInLabelEditor(focused) && !isInShape(focused);
      if (isFocusLost || isInWireLabelEditor) {
        canvasRef.current?.focus();
      }
    }
  }, [edited, labelEdit, updateLabelEdit]);

  const editor = { onChange: changeLabelEdit, onSave: saveLabelEdit, onCancel: cancelLabelEdit };

  const canHover = !readOnly && !wireTool && !labelEdit;
  const isHovered = (id: string) => canHover && hoveredId === id && !content.isSelected(id);

  const shownWireStart = wireDragStart ?? wireStart;
  const nodes: Node<IFlowchartNodeData>[] = content.nodeList.map(node => {
    const editing = labelEdit && node === edited;
    const size = editing ? layoutLabel(node.shape, labelEdit.text).size : node;
    return {
      id: node.id,
      type: node.shape,
      position: dragPositions[node.id] ?? { x: node.x, y: node.y },
      data: {
        width: size.width,
        height: size.height,
        text: node.text,
        editor: editing ? editor : undefined,
        wireStart: shownWireStart?.node === node.id ? shownWireStart.point : undefined,
        wiring: !!wireTool,
        focusable: !readOnly && !wireTool,
        hovered: isHovered(node.id)
      },
      // Selection lives on the shared content, so a read-only copy of the same document would
      // otherwise show it too.
      selected: !readOnly && content.isSelected(node.id)
    };
  });

  const shapeName = useCallback((id: string) => {
    const node = content.getNode(id);
    return node ? shapeAriaLabel(node.shape, node.text) : "";
  }, [content]);
  const edges: Edge<IFlowchartWireData>[] = content.wireList.map(wire => ({
    id: wire.id,
    type: "wire",
    source: wire.fromNode,
    sourceHandle: wire.fromPoint,
    target: wire.toNode,
    targetHandle: wire.toPoint,
    markerStart: wire.arrows === "both" ? kArrowhead : undefined,
    markerEnd: wire.arrows === "end" || wire.arrows === "both" ? kArrowhead : undefined,
    ariaLabel: "Wire",
    data: {
      text: wire.text,
      editor: wire === edited ? editor : undefined,
      // Tab reaches wires where it reaches shapes.
      ariaLabel: !readOnly && !wireTool
        ? wireAriaLabel(shapeName(wire.fromNode), shapeName(wire.toNode), wire.text)
        : undefined,
      hovered: isHovered(wire.id)
    },
    selected: !readOnly && content.isSelected(wire.id),
    // Only a selected wire's ends can be dragged.
    updatable: !wireTool && content.isSelected(wire.id)
  }));

  // As in Sketch, adding something selects it and goes back to Select. A wire whose shape has been
  // removed meanwhile is hidden (see getWire), so it isn't selected.
  const finishWire = useCallback((from: IWireEnd, to: IWireEnd, arrows: FlowchartArrows) => {
    const wire = content.addWire(from, to, arrows);
    if (content.getWire(wire.id)) content.setSelectedIds([wire.id]);
    content.setWireTool(undefined);
    announce(`Connected ${shapeName(from.node)} to ${shapeName(to.node)}`);
  }, [announce, content, shapeName]);

  // While a wire tool is in use, clicking a point starts a wire and clicking a second point, or the
  // same one for a loop, finishes it.
  const clickPoint = useCallback((end: IWireEnd) => {
    // A release counts as a click on the point it was dragged from, whose shape may be gone by then.
    if (!wireTool || !content.getNode(end.node)) return;
    if (!wireStart) {
      setWireStart(end);
    } else {
      finishWire(wireStart, end, wireTool);
      setWireStart(null);
    }
  }, [content, finishWire, wireStart, wireTool]);

  // Clicking anywhere but a point cancels a started wire. Clicks rather than presses, since a tap on
  // a touch screen sends both a touch and a mouse press.
  const handleWireClick = useCallback((e: React.MouseEvent) => {
    if (!wireTool) return;
    if (ignoreClickRef.current) {
      ignoreClickRef.current = false;
      return;
    }
    const end = pointEnd(e.target as HTMLElement);
    if (end) {
      clickPoint(end);
    } else {
      setWireStart(null);
    }
  }, [clickPoint, wireTool]);

  // While a wire tool is in use, a wire can also be dragged from one point to another. React Flow
  // calls these for every press on a point, clicks included. A press that isn't dropped on another
  // point counts as a click on its own point, handled on release rather than by handleWireClick.
  const handleConnectStart = useCallback((_e: unknown, { nodeId, handleId }: OnConnectStartParams) => {
    if (!wireTool || !nodeId || !isFlowchartPoint(handleId)) return;
    const from = { node: nodeId, point: handleId };
    wireDragRef.current = { from, connected: false };
    setWireDragStart(from);
  }, [wireTool]);

  // The connection's source is always the point the drag started from.
  const handleConnect = useCallback(({ target, targetHandle }: Connection) => {
    const drag = wireDragRef.current;
    if (!wireTool || !drag || drag.cancelled || !target || !isFlowchartPoint(targetHandle)) return;
    // Undo or another user may have removed the shape during the drag.
    if (!content.getNode(drag.from.node)) return;
    finishWire(drag.from, { node: target, point: targetHandle }, wireTool);
    drag.connected = true;
  }, [content, finishWire, wireTool]);

  const handleConnectEnd = useCallback((e: MouseEvent | TouchEvent) => {
    const drag = wireDragRef.current;
    wireDragRef.current = null;
    setWireDragStart(null);
    if (!drag) return;
    if (drag.connected) {
      setWireStart(null);
    } else if (!drag.cancelled) {
      clickPoint(drag.from);
    }
    if ("changedTouches" in e) {
      // Stops the mouse events and click the browser sends after a tap, in a later task.
      e.preventDefault();
    } else {
      ignoreClickRef.current = true;
      setTimeout(() => { ignoreClickRef.current = false; });
    }
  }, [clickPoint]);

  // React Flow stops presses from reaching anything above a shape, so this listens in the capture
  // phase. Any press in the tile makes it the one selected tile. The tile handles its own
  // selection (see flowchart-registration), so a modifier-press on a shape doesn't also toggle
  // the tile out of the selection and hide its toolbar.
  const handlePressCapture = useCallback((e: React.MouseEvent | React.TouchEvent) => {
    userSelectTile(ui, model, { append: false, readOnly, container: containerContext.model });
    // A press anywhere else in the tile saves the edit. Blur alone misses presses React Flow cancels.
    if (!isInLabelEditor(e.target as HTMLElement)) saveLabelEdit();
  }, [containerContext.model, model, readOnly, saveLabelEdit, ui]);

  // While a wire tool is in use, Escape on the canvas or a point cancels a half-placed or dragged wire,
  // or else puts the tool away. Caught on the window, like LabelEditor's Escape, so the focus trap
  // doesn't take it.
  useEffect(() => {
    if (!wireTool) return;
    const handleEscape = (e: KeyboardEvent) => {
      // Only this tile's own points, since every tile with a wire tool in use listens on the window.
      const onPoint = e.target instanceof Element && canvasRef.current?.contains(e.target) && pointEnd(e.target);
      if (e.key !== "Escape" || (e.target !== canvasRef.current && !onPoint)) return;
      e.preventDefault();
      e.stopPropagation();
      const drag = wireDragRef.current;
      if (drag && !drag.cancelled) {
        // React Flow keeps the drag going until the release, which then places nothing. Its line is
        // hidden now, but dragging near the canvas's edge still pans the view.
        drag.cancelled = true;
        cancelConnectionRef.current?.();
        setWireDragStart(null);
        setWireStart(null);
        announce("Cancelled wire");
      } else if (wireStart) {
        setWireStart(null);
        announce("Cancelled wire");
      } else {
        content.setWireTool(undefined);
      }
    };
    window.addEventListener("keydown", handleEscape, true);
    return () => window.removeEventListener("keydown", handleEscape, true);
  }, [announce, content, wireStart, wireTool]);

  // Delete and Backspace delete the selected shapes and wires, the same as the toolbar's Delete
  // button, and the arrow keys move the selected shapes. Enter edits the label of the selected shape or
  // wire, when there is just one. The keys are handled on the canvas, shape, wire or point that has focus, so
  // typing in the tile's title never reaches this. Escape is handled with the tile's focus trap, below.
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // Only when the canvas, a shape, a wire or a point has focus, not a link or label editor.
    const target = e.target as HTMLElement;
    const focusedPoint = pointEnd(target);
    const isCanvasShapeOrWire = target === e.currentTarget
      || target.classList.contains(kShapeClass) || target.classList.contains(kWireClass);
    if (!(isCanvasShapeOrWire || focusedPoint) || readOnly) return;
    const otherModifiers = e.metaKey || e.ctrlKey || e.altKey;
    const noModifiers = !e.shiftKey && !otherModifiers;
    // Enter or Space on a focused point starts or finishes a wire, as a click on it does. The point's
    // shape takes no other keys.
    if (focusedPoint) {
      if (noModifiers && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        // Kept from document listeners too, such as Read Aloud's Space to pause.
        e.stopPropagation();
        // Holding the key down doesn't also finish the wire it started, as a loop.
        if (!e.repeat) clickPoint(focusedPoint);
      }
      return;
    }
    // Enter or Space on a focused shape or wire selects it alone. Enter on one already selected edits
    // its label instead. With Shift, either key adds it to the selection or takes it out.
    const focusedId = getShapeId(target) ?? getWireId(target);
    if (focusedId && !otherModifiers && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      // Kept from document listeners too, such as Read Aloud's Space to pause.
      e.stopPropagation();
      if (e.shiftKey) {
        const selected = new Set(content.selectedIds);
        if (!selected.delete(focusedId)) selected.add(focusedId);
        content.setSelectedIds(selected);
      } else if (e.key === "Enter" && content.isSelected(focusedId)) {
        startLabelEdit(focusedId);
      } else {
        content.setSelectedIds([focusedId]);
      }
      return;
    }
    const arrowMove = noModifiers ? kArrowKeyMoves[e.key] : undefined;
    if (arrowMove) {
      const moves = content.nodeList
        .filter(node => content.isSelected(node.id))
        .map(node => ({ id: node.id, x: node.x + arrowMove.x, y: node.y + arrowMove.y }));
      if (!moves.length) return;
      e.preventDefault();
      // Not passed on to the tile, which takes ArrowUp to move focus out of the shapes.
      e.stopPropagation();
      // One action per key press, so each press is one undo step.
      content.moveNodes(moves);
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && content.hasSelection) {
      e.preventDefault();
      content.deleteSelection();
    } else if (e.key === "Enter" && noModifiers) {
      // Box-selecting a shape selects its wires too, so a wire is only edited when no shape is selected.
      const selectedIds = Array.from(content.selectedIds);
      const shapeIds = selectedIds.filter(id => content.getNode(id));
      const toEdit = shapeIds.length ? shapeIds : selectedIds;
      if (toEdit.length !== 1) return;
      e.preventDefault();
      startLabelEdit(toEdit[0]);
    }
  }, [clickPoint, content, readOnly, startLabelEdit]);

  const applySelectChanges = useCallback((changes: (NodeChange | EdgeChange)[]) => {
    const selected = new Set(content.selectedIds);
    let selectionChanged = false;
    changes.forEach(c => {
      if (c.type !== "select") return;
      selectionChanged = true;
      if (c.selected) {
        selected.add(c.id);
      } else {
        selected.delete(c.id);
      }
    });
    if (selectionChanged) content.setSelectedIds(selected);
  }, [content]);

  const handleNodesChange = useCallback((changes: NodeChange[]) => {
    applySelectChanges(changes);
    const dragged: Record<string, XYPosition> = {};
    changes.forEach(c => {
      if (c.type === "position" && c.dragging && c.position) {
        dragged[c.id] = c.position;
      }
    });
    if (Object.keys(dragged).length) setDragPositions(current => ({ ...current, ...dragged }));
  }, [applySelectChanges]);

  // A wire end dragged to another point. React Flow doesn't call this when the end is dropped away
  // from any point, so the wire stays as it was.
  const handleEdgeUpdate = useCallback((wire: Edge, { source, sourceHandle, target, targetHandle }: Connection) => {
    if (source && target && isFlowchartPoint(sourceHandle) && isFlowchartPoint(targetHandle)) {
      content.setWireEnds(wire.id, { node: source, point: sourceHandle }, { node: target, point: targetHandle });
    }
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
      {/* Around the toolbar too, so its zoom buttons reach this flowchart's view. */}
      <ReactFlowProvider>
        <div className="tile-content flowchart-tool"
            onMouseDownCapture={handlePressCapture} onTouchStartCapture={handlePressCapture}>
          <BasicEditableTileTitle />
          {!readOnly && <div ref={announcerRef} className="visually-hidden" aria-live="polite" />}
          <TileToolbar tileType="flowchart" readOnly={!!readOnly} tileElement={tileElt} />
          <div className={classNames(kCanvasClass, { wiring: !!wireTool, "moving-wire-end": movingWireEnd })}
              ref={canvasRef} tabIndex={-1} onKeyDown={handleKeyDown} onClickCapture={handleWireClick}>
            <ReactFlow
              id={flowId}
              nodes={nodes}
              nodeTypes={kFlowchartNodeTypes}
              edges={edges}
              edgeTypes={kFlowchartEdgeTypes}
              onNodesChange={readOnly ? undefined : handleNodesChange}
              onEdgesChange={readOnly ? undefined : applySelectChanges}
              onNodeDragStop={readOnly ? undefined : handleNodeDragStop}
              // A double-click on a point is the end of placing a loop, which puts the wire tool away.
              onNodeDoubleClick={readOnly || wireTool ? undefined : (e, node) => {
                if (!pointEnd(e.target as Element)) startLabelEdit(node.id);
              }}
              onEdgeDoubleClick={readOnly || wireTool ? undefined : (e, wire) => startLabelEdit(wire.id)}
              onNodeMouseEnter={readOnly ? undefined : (e, node) => setHoveredId(node.id)}
              onNodeMouseLeave={readOnly ? undefined : () => setHoveredId(undefined)}
              onEdgeMouseEnter={readOnly ? undefined : (e, wire) => setHoveredId(wire.id)}
              onEdgeMouseLeave={readOnly ? undefined : () => setHoveredId(undefined)}
              onEdgeUpdate={readOnly ? undefined : handleEdgeUpdate}
              onEdgeUpdateStart={() => setMovingWireEnd(true)}
              onEdgeUpdateEnd={() => setMovingWireEnd(false)}
              onConnectStart={readOnly ? undefined : handleConnectStart}
              onConnect={readOnly ? undefined : handleConnect}
              onConnectEnd={readOnly ? undefined : handleConnectEnd}
              // handleWireClick handles clicks on points, so React Flow doesn't keep its own click-to-connect state.
              connectOnClick={false}
              defaultViewport={kDefaultViewport}
              minZoom={kFlowchartMinZoom}
              maxZoom={kFlowchartMaxZoom}
              nodesDraggable={!readOnly && !wireTool}
              elementsSelectable={!readOnly && !wireTool}
              // React Flow only draws a dragged wire end when nodes are connectable.
              nodesConnectable={!readOnly}
              // Every point is a source handle, so this lets a wire end at any point.
              connectionMode={ConnectionMode.Loose}
              connectionLineType={ConnectionLineType.SmoothStep}
              connectionLineStyle={kDraggedWireStyle}
              nodesFocusable={false}
              edgesFocusable={false}
              // Pressing on empty canvas deselects everything, and dragging there draws a box that
              // selects every shape it touches and their wires. Dragging a shape to the canvas's edge
              // pans the view.
              selectionOnDrag={!readOnly && !wireTool}
              selectionMode={SelectionMode.Partial}
              panOnDrag={false}
              // The wheel and double-click don't zoom, so the wheel still scrolls the document.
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
              {readOnly ? <FlowchartFitViewAlways /> : hadShapesOnLoad && <FlowchartFitViewOnLoad />}
              <CancelConnection cancelRef={cancelConnectionRef} />
            </ReactFlow>
            {!readOnly &&
              <ClueTileAccessibilityBridge
                tileType="flowchart"
                onRegisterTileApi={onRegisterTileApi}
                onUnregisterTileApi={onUnregisterTileApi}
                getTitleElement={() => getEditableTitleElement(tileElt)}
                // The shapes and wires. The focus trap stalls on a slot with nothing focusable, so they
                // are only reported while there is something.
                getContentElement={() => {
                  const viewport = canvasRef.current?.querySelector<HTMLElement>(".react-flow__viewport");
                  return viewport && getTabStops(viewport).length ? viewport : undefined;
                }}
                // Tab walks the order getTabStops gives, rather than the page's, which has every
                // wire before any shape. Geometry's content Tab handler does the same.
                focusContent={({ entryMode }) => {
                  const stops = getTabStops(canvasRef.current);
                  const stop = entryMode === "reverse" ? stops[stops.length - 1] : stops[0];
                  stop?.focus();
                  return !!stop;
                }}
                tabHandlers={{
                  content: (e, reverse) => {
                    const stops = getTabStops(canvasRef.current);
                    // A label's text box goes on from the shape it's in or the wire it labels.
                    const focused = document.activeElement;
                    const current = getTabbableWire(focused) ?? focused;
                    const index = stops.findIndex(stop => stop.contains(current));
                    const next = index < 0 ? undefined : stops[index + (reverse ? -1 : 1)];
                    if (!next) return "exit";
                    e.preventDefault();
                    next.focus();
                    return "handled";
                  }
                }}
                // Escape on a shape or wire clears the selection, if there is one, before it leaves the tile.
                escapeHandlers={{
                  content: () => {
                    if (!content.hasSelection) return "exit";
                    content.setSelectedIds([]);
                    return "handled";
                  }
                }}
              />
            }
          </div>
        </div>
      </ReactFlowProvider>
    </FlowchartContentModelContext.Provider>
  );
});
FlowchartToolComponent.displayName = "FlowchartToolComponent";
