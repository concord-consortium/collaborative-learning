import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Provider } from "mobx-react";
import { applyPatch, applySnapshot, getSnapshot } from "mobx-state-tree";
import React from "react";
import { ITileProps } from "../../../components/tiles/tile-component";
import { specStores } from "../../../models/stores/spec-stores";
import { TileModel } from "../../../models/tiles/tile-model";
import { FlowchartArrows, kFlowchartMinZoom } from "../flowchart-types";
import { defaultFlowchartContent, FlowchartContentModelType } from "../models/flowchart-content";
import { FlowchartToolComponent } from "./flowchart-tile";
import { mockReactFlowLayout, stubReactFlowMeasuring } from "../../../test/react-flow-layout";

// Registers the Flowchart type, so TileModel.create accepts Flowchart content.
import "../flowchart-registration";

// These tiles aren't in a document, so the real logger would warn about each one.
jest.mock("../flowchart-logging", () => ({ logFlowchartEvent: jest.fn() }));

// jsdom can't measure text, so labels are measured at 10 pixels a character.
jest.mock("../../../components/tiles/hooks/use-measure-text", () => ({
  measureText: (text: string) => text.length * 10
}));

stubReactFlowMeasuring();

// The tile toolbar reads the app's stores.
const stores = specStores();

const tileProps = {
  tileElt: null, context: "", docId: "", documentContent: null, isUserResizable: true,
  onResizeRow: jest.fn(), onSetCanAcceptDrop: jest.fn(), onRequestRowHeight: jest.fn(),
  onRegisterTileApi: jest.fn(), onUnregisterTileApi: jest.fn()
};

// Mouse events as a browser sends them. Separate act() calls let React Flow re-render between
// events, as it would in a browser.
const press = (el: Element, x = 0, y = 0, init: object = {}) =>
  act(() => { fireEvent.mouseDown(el, { button: 0, view: window, clientX: x, clientY: y, ...init }); });
const move = (el: Element | Window, x: number, y: number, init: object = {}) =>
  act(() => { fireEvent.mouseMove(el, { view: window, clientX: x, clientY: y, ...init }); });
const release = (el: Element | Window, x = 0, y = 0, init: object = {}) =>
  act(() => { fireEvent.mouseUp(el, { button: 0, view: window, clientX: x, clientY: y, ...init }); });
const click = (el: Element, init: object = {}) => {
  press(el, 0, 0, init);
  release(el, 0, 0, init);
  act(() => { fireEvent.click(el, init); });
};

// A keydown on the given element, returned so a test can check whether its default was cancelled.
const keyDown = (el: Element, key: string, init: object = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => { el.dispatchEvent(event); });
  return event;
};

// React Flow tracks the modifier keys from keydown/keyup on the document.
const flagFor = (key: string) => key === "Shift" ? "shiftKey" : key === "Meta" ? "metaKey" : "ctrlKey";
const withKey = (key: string, fn: () => void) => {
  act(() => { fireEvent.keyDown(document, { key, [flagFor(key)]: true }); });
  fn();
  act(() => { fireEvent.keyUp(document, { key }); });
};

describe("FlowchartToolComponent", () => {
  let content: FlowchartContentModelType;
  let model: ReturnType<typeof TileModel.create>;
  let rectId: string;
  let diamondId: string;

  beforeEach(() => {
    content = defaultFlowchartContent();
    rectId = content.addNode("rectangle", { x: 10, y: 20 }).id;
    diamondId = content.addNode("diamond", { x: 200, y: 20 }).id;
    model = TileModel.create({ content });
  });
  // Removes the layout mocks and method spies, even when a test fails.
  afterEach(() => jest.restoreAllMocks());

  const renderTile = (props: Partial<ITileProps> = {}) => {
    const result = render(
      <Provider stores={stores}>
        <FlowchartToolComponent {...tileProps} model={model} {...props} />
      </Provider>
    );
    const { container } = result;
    return {
      ...result,
      shape: (id: string) => container.querySelector(`.react-flow__node[data-id="${id}"]`) as HTMLElement,
      node: (id: string) => container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"] .flowchart-node`)!,
      shapeCount: () => container.querySelectorAll(".react-flow__node").length,
      pane: () => container.querySelector(".react-flow__pane")!,
      canvas: () => container.querySelector(".flowchart-canvas")!
    };
  };

  describe("showing the model", () => {
    it("draws each saved shape with its type, at its saved position", () => {
      const { shape, shapeCount } = renderTile();
      expect(shapeCount()).toBe(2);
      expect(shape(rectId)).toHaveClass("react-flow__node-rectangle");
      expect(shape(diamondId)).toHaveClass("react-flow__node-diamond");
      expect(shape(diamondId).style.transform).toBe("translate(200px,20px)");
    });

    it("follows shapes being added, moved and deleted in the model", () => {
      const { shape, shapeCount } = renderTile();
      act(() => { content.addNode("diamond"); });
      expect(shapeCount()).toBe(3);
      act(() => { content.moveNodes([{ id: rectId, x: 50, y: 60 }]); });
      expect(shape(rectId).style.transform).toBe("translate(50px,60px)");
      act(() => { content.deleteNodes(content.nodeList.map(n => n.id)); });
      expect(shapeCount()).toBe(0);
    });

    it("shows the selection border on the shapes selected in the model", () => {
      const { shape, getAllByTestId } = renderTile();
      act(() => { content.setSelectedIds([diamondId]); });
      expect(getAllByTestId("flowchart-selection-box")).toHaveLength(1);
      expect(shape(diamondId)).toHaveClass("selected");
      expect(shape(rectId)).not.toHaveClass("selected");
    });
  });

  describe("selecting", () => {
    it("selects a clicked shape, replacing the selection", () => {
      const { shape } = renderTile();
      act(() => { content.setSelectedIds([diamondId]); });
      click(shape(rectId));
      expect(content.selectedIds).toEqual(new Set([rectId]));
    });

    it("clears the selection when the empty canvas is pressed", () => {
      const { pane } = renderTile();
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      expect(content.hasSelection).toBe(true);
      press(pane());
      release(pane());
      expect(content.hasSelection).toBe(false);
    });

    it.each(["Shift", "Meta", "Control"])("adds a %s-clicked shape to the selection", key => {
      const { shape } = renderTile();
      act(() => { content.setSelectedIds([rectId]); });
      withKey(key, () => click(shape(diamondId), { [flagFor(key)]: true }));
      expect(content.selectedIds).toEqual(new Set([rectId, diamondId]));
    });

    it("takes a Shift-clicked selected shape out of the selection", () => {
      const { shape } = renderTile();
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      withKey("Shift", () => click(shape(rectId), { shiftKey: true }));
      expect(content.selectedIds).toEqual(new Set([diamondId]));
    });

    it("selects the shapes a box dragged on the empty canvas covers, replacing the selection", () => {
      mockReactFlowLayout();
      const { pane } = renderTile();
      act(() => { content.setSelectedIds([diamondId]); });
      press(pane(), 0, 0);
      move(pane(), 150, 100);
      release(pane(), 150, 100);
      expect(content.selectedIds).toEqual(new Set([rectId]));
    });

    it("selects a shape the box only partly covers", () => {
      mockReactFlowLayout();
      const { pane } = renderTile();
      press(pane(), 0, 0);
      move(pane(), 60, 40);
      release(pane(), 60, 40);
      expect(content.selectedIds).toEqual(new Set([rectId]));
    });

    it("makes this the one selected tile on a modifier-click, so its toolbar stays up", async () => {
      // Tile selection is debounced by 50ms (see userSelectTile), and the stores are shared with
      // earlier tests, so let any earlier selection finish first.
      await act(() => new Promise(resolve => setTimeout(resolve, 60)));
      const { shape } = renderTile();
      stores.ui.setSelectedTileId("another-tile");
      withKey("Shift", () => click(shape(rectId), { shiftKey: true }));
      expect(stores.ui.selectedTileIds).toEqual([model.id]);
    });
  });

  describe("hover", () => {
    const hoverBoxes = (container: HTMLElement) => container.querySelectorAll("[data-testid=flowchart-hover-box]");
    const hoverBands = (container: HTMLElement) => container.querySelectorAll("[data-testid=flowchart-wire-hover]");
    const enter = (el: Element) => act(() => { fireEvent.mouseEnter(el); });
    const leave = (el: Element) => act(() => { fireEvent.mouseLeave(el); });
    const addLabeledWire = () => {
      const wire = content.addWire({ node: rectId, point: "right" }, { node: diamondId, point: "left" }, "none");
      content.setWireLabel(wire.id, "yes");
      return wire.id;
    };
    const wireElt = (container: HTMLElement, id: string) =>
      container.querySelector(`.react-flow__edge[data-testid="rf__edge-${id}"]`)!;

    it("rings a shape under the pointer in the hover color, until the pointer leaves", () => {
      const { container, shape } = renderTile();
      enter(shape(rectId));
      expect(hoverBoxes(container)).toHaveLength(1);
      expect(hoverBoxes(container)[0]).toHaveAttribute("stroke", "#bbdd00");
      leave(shape(rectId));
      expect(hoverBoxes(container)).toHaveLength(0);
    });

    it("doesn't ring a selected shape, or any shape while a wire tool is in use", () => {
      const { container, shape } = renderTile();
      act(() => { content.setSelectedIds([rectId]); });
      enter(shape(rectId));
      expect(hoverBoxes(container)).toHaveLength(0);
      act(() => { content.setSelectedIds([]); content.setWireTool("none"); });
      expect(hoverBoxes(container)).toHaveLength(0);
    });

    it("doesn't ring shapes in a read-only copy", () => {
      const { container, shape } = renderTile({ readOnly: true });
      enter(shape(rectId));
      expect(hoverBoxes(container)).toHaveLength(0);
    });

    it("draws a band in the hover color under a wire, or its label, under the pointer", () => {
      mockReactFlowLayout();
      const wireId = addLabeledWire();
      const { container } = renderTile();
      enter(wireElt(container, wireId));
      expect(hoverBands(container)).toHaveLength(1);
      expect(hoverBands(container)[0]).toHaveAttribute("stroke", "#bbdd00");
      leave(wireElt(container, wireId));
      expect(hoverBands(container)).toHaveLength(0);

      const label = container.querySelector(".flowchart-wire-label")!;
      enter(label);
      expect(hoverBands(container)).toHaveLength(1);
      leave(label);
      expect(hoverBands(container)).toHaveLength(0);
    });

    it("keeps a wire's band when the pointer moves from its label onto the wire", () => {
      mockReactFlowLayout();
      const wireId = addLabeledWire();
      const { container } = renderTile();
      const label = container.querySelector(".flowchart-wire-label")!;
      enter(label);
      const path = wireElt(container, wireId).querySelector(".react-flow__edge-path")!;
      act(() => { fireEvent.mouseOut(label, { relatedTarget: path }); });
      expect(hoverBands(container)).toHaveLength(1);
    });

    it("doesn't ring a shape while a label is being edited", () => {
      const { container, shape } = renderTile();
      act(() => { fireEvent.doubleClick(shape(rectId)); });
      expect(container.querySelector(".flowchart-label-editor")).toBeInTheDocument();
      enter(shape(diamondId));
      expect(hoverBoxes(container)).toHaveLength(0);
    });

    it("doesn't band a selected wire", () => {
      mockReactFlowLayout();
      const wireId = addLabeledWire();
      content.setSelectedIds([wireId]);
      const { container } = renderTile();
      enter(wireElt(container, wireId));
      expect(hoverBands(container)).toHaveLength(0);
    });
  });

  describe("dragging", () => {
    // After a drag, d3-drag (which React Flow drags with) swallows the next click until a
    // zero-delay timer runs, so let it run before the next test clicks anything.
    afterEach(() => act(() => new Promise(resolve => setTimeout(resolve, 0))));

    it("moves the selected shapes together, saving them in one moveNodes call when the drag ends",
    () => {
      const { shape } = renderTile();
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      const spy = jest.spyOn(content, "moveNodes");

      press(shape(rectId), 20, 30);
      move(window, 40, 50);
      move(window, 60, 80);
      // The shapes follow the pointer, but nothing reaches the model until the drag ends.
      expect(spy).not.toHaveBeenCalled();
      expect(shape(rectId).style.transform).not.toBe("translate(10px,20px)");

      release(window, 60, 80);
      expect(spy).toHaveBeenCalledTimes(1);
      const rect = content.getNode(rectId)!;
      const diamond = content.getNode(diamondId)!;
      expect(rect.x).not.toBe(10);
      // Both moved by the same amount, and are drawn where the model now has them.
      expect([rect.x - 10, rect.y - 20]).toEqual([diamond.x - 200, diamond.y - 20]);
      expect(shape(rectId).style.transform).toBe(`translate(${rect.x}px,${rect.y}px)`);

      // The drag is over, so the shape follows the model again (as on undo).
      act(() => { content.moveNodes([{ id: rectId, x: 300, y: 200 }]); });
      expect(shape(rectId).style.transform).toBe("translate(300px,200px)");
    });

    it("doesn't save a move when a shape is clicked without moving", () => {
      const { shape } = renderTile();
      const spy = jest.spyOn(content, "moveNodes");
      press(shape(rectId), 20, 30);
      release(shape(rectId), 20, 30);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe("delete keys", () => {
    it.each(["Delete", "Backspace"])("%s on the canvas deletes the selected shapes", key => {
      const { canvas } = renderTile();
      act(() => { content.setSelectedIds([rectId]); });
      const event = keyDown(canvas(), key);
      expect(content.nodeList.map(n => n.id)).toEqual([diamondId]);
      expect(event.defaultPrevented).toBe(true);
    });

    it("do nothing, and leave the key's default action alone, when nothing is selected", () => {
      const { canvas } = renderTile();
      const event = keyDown(canvas(), "Backspace");
      expect(content.nodes.size).toBe(2);
      expect(event.defaultPrevented).toBe(false);
    });

    it("are ignored outside the canvas", () => {
      const { container } = renderTile();
      act(() => { content.setSelectedIds([rectId]); });
      keyDown(container.querySelector(".title-area")!, "Backspace");
      expect(content.nodes.size).toBe(2);
    });

    it("work on a shape that has focus, and pass focus to the next shape, or else the one before", () => {
      const thirdId = content.addNode("rectangle", { x: 400, y: 20 }).id;
      const { node } = renderTile();
      act(() => { content.setSelectedIds([diamondId]); });
      node(diamondId).focus();
      keyDown(node(diamondId), "Delete");
      expect(content.nodeList.map(n => n.id)).toEqual([rectId, thirdId]);
      expect(node(thirdId)).toHaveFocus();
      act(() => { content.setSelectedIds([thirdId]); });
      keyDown(node(thirdId), "Delete");
      expect(node(rectId)).toHaveFocus();
    });

    it("leave focus on a shape that wasn't deleted, and on the canvas when no shape is left", () => {
      const { node, canvas } = renderTile();
      act(() => { content.setSelectedIds([diamondId]); });
      node(rectId).focus();
      keyDown(node(rectId), "Delete");
      expect(node(rectId)).toHaveFocus();
      act(() => { content.setSelectedIds([rectId]); });
      keyDown(node(rectId), "Delete");
      expect(canvas()).toHaveFocus();
    });

    it("pass focus on when the focused shape is removed another way, such as by undo", () => {
      const { node } = renderTile();
      node(rectId).focus();
      act(() => { content.deleteNodes([rectId]); });
      expect(node(diamondId)).toHaveFocus();
    });
  });

  describe("keyboard access", () => {
    const renderWithApi = (props: Partial<ITileProps> = {}) => {
      const onRegisterTileApi = jest.fn();
      const result = renderTile({ onRegisterTileApi, ...props });
      // The content element the tile gives the focus trap, if any.
      const contentElement = () => onRegisterTileApi.mock.calls[0]?.[0].getFocusableElements?.()?.contentElement;
      return { ...result, onRegisterTileApi, contentElement };
    };
    const textBox = () => document.querySelector<HTMLElement>(".flowchart-label-editor");

    it("reaches each shape, through the shapes the tile gives the focus trap", () => {
      const { node, contentElement } = renderWithApi();
      expect(node(rectId)).toHaveAttribute("tabindex", "0");
      expect(node(diamondId)).toHaveAttribute("tabindex", "0");
      expect(contentElement()).toContainElement(node(rectId));
    });

    it("gives the focus trap no content when there are no shapes", () => {
      content.deleteNodes([rectId, diamondId]);
      const { contentElement } = renderWithApi();
      expect(contentElement()).toBeUndefined();
    });

    it("reaches each point instead of the shapes while a wire tool is in use", () => {
      content.setWireTool("end");
      const { node, contentElement } = renderWithApi();
      expect(node(rectId)).not.toHaveAttribute("tabindex");
      const points = Array.from(node(rectId).querySelectorAll(".flowchart-point"));
      expect(points.map(p => p.getAttribute("data-handleid"))).toEqual(["top", "right", "bottom", "left"]);
      points.forEach(p => expect(p).toHaveAttribute("tabindex", "0"));
      expect(contentElement()).toContainElement(points[0] as HTMLElement);
    });

    it("skips the points while no wire tool is in use", () => {
      const { node } = renderTile();
      node(rectId).querySelectorAll(".flowchart-point").forEach(p => {
        expect(p).toHaveAttribute("tabindex", "-1");
        expect(p).not.toHaveAttribute("role");
      });
    });

    it("names each point by its side and shape for a screen reader, and says whether a wire starts there", () => {
      content.setWireTool("end");
      const { node, container } = renderTile();
      const top = node(rectId).querySelector(".flowchart-point[data-handleid='top']")!;
      expect(top).toHaveAttribute("role", "button");
      expect(top).toHaveAttribute("aria-label", "Top point of Rectangle (empty)");
      expect(top).toHaveAttribute("aria-pressed", "false");
      act(() => { fireEvent.click(top); });
      expect(container.querySelector(".flowchart-point.wire-start")).toHaveAttribute("aria-pressed", "true");
    });

    it("places a wire with Enter or Space on two points, and leaves other keys and modifiers alone", () => {
      content.setWireTool("end");
      const { node } = renderTile();
      const point = (id: string, which: string) =>
        node(id).querySelector<HTMLElement>(`.flowchart-point[data-handleid='${which}']`)!;
      expect(keyDown(point(rectId, "right"), "Enter", { shiftKey: true }).defaultPrevented).toBe(false);
      expect(content.hasSelection).toBe(false);
      expect(keyDown(point(rectId, "right"), "a").defaultPrevented).toBe(false);
      expect(point(rectId, "right")).toHaveAttribute("aria-pressed", "false");
      expect(keyDown(point(rectId, "right"), "Enter").defaultPrevented).toBe(true);
      expect(point(rectId, "right")).toHaveAttribute("aria-pressed", "true");
      // Holding Enter down doesn't finish the wire as a loop.
      expect(keyDown(point(rectId, "right"), "Enter", { repeat: true }).defaultPrevented).toBe(true);
      expect(content.wires.size).toBe(0);
      expect(keyDown(point(diamondId, "left"), " ").defaultPrevented).toBe(true);
      expect(content.wireList.map(w => [w.fromNode, w.fromPoint, w.toNode, w.toPoint, w.arrows]))
        .toEqual([[rectId, "right", diamondId, "left", "end"]]);
      expect(content.wireTool).toBeUndefined();
    });

    it("gives focus to a wire placed from the keyboard, so Enter edits its label", () => {
      mockReactFlowLayout();
      content.setWireTool("end");
      const { container, node } = renderTile();
      const point = (id: string, which: string) =>
        node(id).querySelector<HTMLElement>(`.flowchart-point[data-handleid='${which}']`)!;
      act(() => point(rectId, "right").focus());
      keyDown(point(rectId, "right"), "Enter");
      act(() => point(diamondId, "left").focus());
      keyDown(point(diamondId, "left"), "Enter");
      const wireId = content.wireList[0].id;
      expect(container.querySelector(`.flowchart-wire[data-wireid="${wireId}"]`)).toHaveFocus();
      keyDown(document.activeElement!, "Enter");
      expect(container.querySelector("[aria-label='Wire label']")).toBeInTheDocument();
    });

    it("Escape on a point cancels a started wire, then puts the tool away and gives focus to the point's shape", () => {
      content.setWireTool("end");
      const { node } = renderTile();
      const right = node(rectId).querySelector<HTMLElement>(".flowchart-point[data-handleid='right']")!;
      right.focus();
      keyDown(right, "Enter");
      expect(keyDown(right, "Escape").defaultPrevented).toBe(true);
      expect(right).toHaveAttribute("aria-pressed", "false");
      expect(content.wireTool).toBe("end");
      keyDown(right, "Escape");
      expect(content.wireTool).toBeUndefined();
      expect(node(rectId)).toHaveFocus();
    });

    it("tells a screen reader when a wire is connected or cancelled", async () => {
      content.setWireTool("end");
      const { node, container } = renderTile();
      const point = (id: string, which: string) =>
        node(id).querySelector<HTMLElement>(`.flowchart-point[data-handleid='${which}']`)!;
      const liveRegion = container.querySelector("[aria-live='polite']");
      keyDown(point(rectId, "right"), "Enter");
      keyDown(point(diamondId, "left"), "Enter");
      await waitFor(() => expect(liveRegion).toHaveTextContent("Connected Rectangle (empty) to Diamond (empty)"));
      act(() => content.setWireTool("end"));
      keyDown(point(rectId, "top"), "Enter");
      keyDown(point(rectId, "top"), "Escape");
      await waitFor(() => expect(liveRegion).toHaveTextContent("Cancelled wire"));
    });

    it("leaves Escape on a point in another flowchart tile to that tile", () => {
      content.setWireTool("end");
      const otherContent = defaultFlowchartContent();
      const otherShapeId = otherContent.addNode("rectangle").id;
      otherContent.setWireTool("end");
      const { node } = renderTile();
      const other = renderTile({ model: TileModel.create({ content: otherContent }) });
      const otherPoint = other.node(otherShapeId).querySelector<HTMLElement>(".flowchart-point[data-handleid='top']")!;
      keyDown(node(rectId).querySelector(".flowchart-point[data-handleid='right']")!, "Enter");
      keyDown(otherPoint, "Escape");
      expect(otherContent.wireTool).toBeUndefined();
      expect(content.wireTool).toBe("end");
      const start = node(rectId).querySelector(".flowchart-point[data-handleid='right']");
      expect(start).toHaveAttribute("aria-pressed", "true");
    });

    describe("wires", () => {
      let outId: string;
      let backId: string;
      beforeEach(() => {
        outId = content.addWire({ node: rectId, point: "right" }, { node: diamondId, point: "left" }, "end").id;
        backId = content.addWire({ node: diamondId, point: "bottom" }, { node: rectId, point: "bottom" }, "end").id;
        content.setWireLabel(outId, "yes");
        mockReactFlowLayout();
      });
      const renderWires = (props: Partial<ITileProps> = {}) => {
        const result = renderWithApi(props);
        const api = () => result.onRegisterTileApi.mock.calls[0][0].getFocusableElements();
        const wire = (id: string) =>
          result.container.querySelector<HTMLElement>(`.flowchart-wire[data-wireid="${id}"]`)!;
        // Presses Tab in the content slot, as the tile's focus trap does, and returns what has focus.
        const tab = (reverse = false) => {
          const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: reverse, cancelable: true });
          let handled = "";
          act(() => { handled = api().tabHandlers.content(event, reverse); });
          return handled === "handled" ? document.activeElement : handled;
        };
        return { ...result, api, wire, tab };
      };

      it("reaches each shape followed by the wires that leave it, in both directions", () => {
        const { node, wire, api, tab, contentElement } = renderWires();
        expect(contentElement()).toContainElement(wire(outId));
        act(() => { api().focusContent({ entryMode: "forward" }); });
        expect(node(rectId)).toHaveFocus();
        expect(tab()).toBe(wire(outId));
        expect(tab()).toBe(node(diamondId));
        expect(tab()).toBe(wire(backId));
        expect(tab()).toBe("exit");
        expect(tab(true)).toBe(node(diamondId));
        act(() => { api().focusContent({ entryMode: "reverse" }); });
        expect(wire(backId)).toHaveFocus();
      });

      it("goes on from the shape or wire whose label is being edited", () => {
        const { node, wire, tab } = renderWires();
        act(() => { content.setSelectedIds([rectId]); });
        node(rectId).focus();
        keyDown(node(rectId), "Enter");
        expect(document.querySelector(".flowchart-label-editor")).toHaveFocus();
        expect(tab()).toBe(wire(outId));
        act(() => { content.setSelectedIds([outId]); });
        keyDown(wire(outId), "Enter");
        expect(document.querySelector(".flowchart-label-editor")).toHaveFocus();
        expect(tab(true)).toBe(node(rectId));
      });

      it("names each wire by its shapes and label for a screen reader, and says whether it is selected", () => {
        const { wire } = renderWires();
        expect(wire(outId)).toHaveAttribute("role", "button");
        expect(wire(outId)).toHaveAttribute("aria-label", "Wire from Rectangle (empty) to Diamond (empty), label yes");
        expect(wire(backId)).toHaveAttribute("aria-label", "Wire from Diamond (empty) to Rectangle (empty), no label");
        expect(wire(outId)).toHaveAttribute("aria-pressed", "false");
        act(() => { content.setSelectedIds([outId]); });
        expect(wire(outId)).toHaveAttribute("aria-pressed", "true");
      });

      it("skips the wires while a wire tool is in use, and in a read-only copy", () => {
        content.setWireTool("end");
        const { wire, unmount } = renderWires();
        expect(wire(outId)).not.toHaveAttribute("tabindex");
        unmount();
        content.setWireTool(undefined);
        const readOnly = renderWires({ readOnly: true });
        expect(readOnly.wire(outId)).not.toHaveAttribute("tabindex");
        expect(readOnly.wire(outId)).not.toHaveAttribute("role");
      });

      it("selects a focused wire with Enter or Space, toggles it with Shift, and edits its label on Enter", () => {
        const { wire } = renderWires();
        wire(outId).focus();
        keyDown(wire(outId), " ");
        expect(content.selectedIds).toEqual(new Set([outId]));
        keyDown(wire(backId), "Enter", { shiftKey: true });
        expect(content.selectedIds).toEqual(new Set([outId, backId]));
        keyDown(wire(backId), " ", { shiftKey: true });
        expect(content.selectedIds).toEqual(new Set([outId]));
        keyDown(wire(outId), "Enter");
        const editor = document.querySelector<HTMLTextAreaElement>(".flowchart-label-editor")!;
        expect(editor).toHaveFocus();
        act(() => { fireEvent.keyDown(editor, { key: "Escape" }); });
        expect(wire(outId)).toHaveFocus();
      });

      it("deletes a selected wire with Delete, passing focus to what Tab reaches next", () => {
        const { node, wire } = renderWires();
        wire(outId).focus();
        keyDown(wire(outId), "Enter");
        keyDown(wire(outId), "Delete");
        expect(content.getWire(outId)).toBeUndefined();
        expect(node(diamondId)).toHaveFocus();
      });

      it("passes focus past a removed shape's own wires", () => {
        const { node } = renderWires();
        node(rectId).focus();
        act(() => { content.deleteNodes([rectId]); });
        expect(node(diamondId)).toHaveFocus();
      });

      it("passes focus from a removed shape's focused point to the next shape's point", () => {
        content.setWireTool("end");
        const { node } = renderWires();
        node(rectId).querySelector<HTMLElement>(".flowchart-point[data-handleid='left']")!.focus();
        act(() => { content.deleteNodes([rectId]); });
        expect(node(diamondId).querySelector(".flowchart-point[data-handleid='top']")).toHaveFocus();
      });
    });

    it("skips the shapes in a read-only copy, which has no focus trap or screen reader role", () => {
      const { node, onRegisterTileApi } = renderWithApi({ readOnly: true });
      expect(node(rectId)).not.toHaveAttribute("tabindex");
      expect(node(rectId)).not.toHaveAttribute("role");
      expect(node(rectId)).not.toHaveAttribute("aria-pressed");
      expect(onRegisterTileApi).not.toHaveBeenCalled();
    });

    it("names each shape by its type and text for a screen reader, and says whether it is selected", () => {
      const { node } = renderTile();
      expect(node(rectId)).toHaveAttribute("role", "button");
      expect(node(rectId)).toHaveAttribute("aria-label", "Rectangle (empty)");
      expect(node(rectId)).toHaveAttribute("aria-pressed", "false");
      act(() => {
        content.setNodeLabel(diamondId, "Is x\n> 5?", { width: 120, height: 60 });
        content.setSelectedIds([diamondId]);
      });
      expect(node(diamondId)).toHaveAttribute("aria-label", "Diamond: Is x > 5?");
      expect(node(diamondId)).toHaveAttribute("aria-pressed", "true");
    });

    it.each(["Enter", " "])("%p on a focused shape selects it alone, keeping the key from the page", key => {
      const { node } = renderTile();
      const outside = jest.fn();
      document.addEventListener("keydown", outside);
      try {
        act(() => { content.setSelectedIds([diamondId]); });
        const event = keyDown(node(rectId), key);
        expect(content.selectedIds).toEqual(new Set([rectId]));
        expect(event.defaultPrevented).toBe(true);
        expect(outside).not.toHaveBeenCalled();
        expect(textBox()).toBeNull();
      } finally {
        document.removeEventListener("keydown", outside);
      }
    });

    it("Enter on a focused shape that is already selected edits its label, then focus returns to it", () => {
      const { node } = renderTile();
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      keyDown(node(rectId), "Enter");
      expect(content.selectedIds).toEqual(new Set([rectId]));
      expect(node(rectId)).toContainElement(textBox());
      expect(node(rectId)).toHaveAttribute("role", "group");
      expect(node(rectId)).not.toHaveAttribute("aria-pressed");
      keyDown(textBox()!, "Enter");
      expect(textBox()).toBeNull();
      expect(node(rectId)).toHaveFocus();
      expect(node(rectId)).toHaveAttribute("role", "button");
    });

    it.each(["Enter", " "])("Shift+%p on a focused shape adds it to the selection or takes it out", key => {
      const { node } = renderTile();
      act(() => { content.setSelectedIds([diamondId]); });
      keyDown(node(rectId), key, { shiftKey: true });
      expect(content.selectedIds).toEqual(new Set([diamondId, rectId]));
      keyDown(node(rectId), key, { shiftKey: true });
      expect(content.selectedIds).toEqual(new Set([diamondId]));
      expect(textBox()).toBeNull();
    });

    it("the arrow keys move the selected shapes, in one moveNodes call a press", () => {
      const { node } = renderTile();
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      const spy = jest.spyOn(content, "moveNodes");
      const event = keyDown(node(rectId), "ArrowRight");
      expect(event.defaultPrevented).toBe(true);
      keyDown(node(rectId), "ArrowUp");
      expect(spy).toHaveBeenCalledTimes(2);
      expect(content.getNode(rectId)).toMatchObject({ x: 20, y: 10 });
      expect(content.getNode(diamondId)).toMatchObject({ x: 210, y: 10 });
    });

    it("keeps an arrow key that moves shapes from the tile, which takes ArrowUp to leave the shapes", () => {
      const { node } = renderTile();
      const outside = jest.fn();
      document.addEventListener("keydown", outside);
      try {
        keyDown(node(rectId), "ArrowUp");
        expect(outside).toHaveBeenCalledTimes(1);
        act(() => { content.setSelectedIds([rectId]); });
        keyDown(node(rectId), "ArrowUp");
        expect(outside).toHaveBeenCalledTimes(1);
      } finally {
        document.removeEventListener("keydown", outside);
      }
    });

    it("the arrow keys leave the shapes and the key's default action alone when no shape is selected", () => {
      const { node } = renderTile();
      const event = keyDown(node(rectId), "ArrowDown");
      expect(event.defaultPrevented).toBe(false);
      expect(content.getNode(rectId)).toMatchObject({ x: 10, y: 20 });
    });

    it("Escape on a shape clears the selection, or leaves the tile when nothing is selected", () => {
      const { onRegisterTileApi } = renderWithApi();
      const escape = () => {
        let result: string | undefined;
        act(() => {
          result = onRegisterTileApi.mock.calls[0][0].getFocusableElements().escapeHandlers.content(
            new KeyboardEvent("keydown", { key: "Escape" }));
        });
        return result;
      };
      act(() => { content.setSelectedIds([rectId]); });
      expect(escape()).toBe("handled");
      expect(content.hasSelection).toBe(false);
      expect(escape()).toBe("exit");
    });

    it("Space on a focused shape that is already selected leaves it selected, without editing", () => {
      const { node } = renderTile();
      act(() => { content.setSelectedIds([rectId]); });
      keyDown(node(rectId), " ");
      expect(content.selectedIds).toEqual(new Set([rectId]));
      expect(textBox()).toBeNull();
    });
  });

  describe("labels", () => {
    const textBox = (container: HTMLElement) =>
      container.querySelector(".flowchart-label-editor") as HTMLTextAreaElement | null;
    const renderForEditing = (props: Partial<ITileProps> = {}) => {
      const result = renderTile(props);
      const editByDoubleClick = (id: string) => {
        act(() => { fireEvent.doubleClick(result.shape(id)); });
        return textBox(result.container)!;
      };
      return { ...result, textBox: () => textBox(result.container), editByDoubleClick };
    };

    it("starts editing a shape's label when the shape is double-clicked, and selects it", () => {
      const { shape, editByDoubleClick } = renderForEditing();
      act(() => { content.setSelectedIds([rectId]); });
      const box = editByDoubleClick(diamondId);
      expect(shape(diamondId)).toContainElement(box);
      expect(box).toHaveFocus();
      expect(content.selectedIds).toEqual(new Set([diamondId]));
    });

    it("starts editing on Enter with one shape selected, even with its wires, and not with none or two", () => {
      const wire = content.addWire({ node: rectId, point: "right" }, { node: diamondId, point: "left" }, "none");
      const { canvas, shape, textBox: box } = renderForEditing();
      expect(keyDown(canvas(), "Enter").defaultPrevented).toBe(false);
      expect(box()).toBeNull();
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      expect(keyDown(canvas(), "Enter").defaultPrevented).toBe(false);
      expect(box()).toBeNull();

      // Box-selecting a shape selects its wires too.
      act(() => { content.setSelectedIds([rectId, wire.id]); });
      expect(keyDown(canvas(), "Enter", { shiftKey: true }).defaultPrevented).toBe(false);
      expect(box()).toBeNull();
      expect(keyDown(canvas(), "Enter").defaultPrevented).toBe(true);
      expect(shape(rectId)).toContainElement(box());
    });

    it("grows the shape while typing, then saves the text and size in one action on Enter", () => {
      const { shape, textBox: box, editByDoubleClick } = renderForEditing();
      const spy = jest.spyOn(content, "setNodeLabel");
      const editor = editByDoubleClick(rectId);
      const longText = "Read the sensor value from the pin and save it";
      act(() => { fireEvent.change(editor, { target: { value: longText } }); });
      const node = shape(rectId).querySelector(".flowchart-node") as HTMLElement;
      const size = { width: parseFloat(node.style.width), height: parseFloat(node.style.height) };
      expect(size.width).toBeGreaterThan(120);
      expect(size.height).toBeGreaterThan(60);
      expect(content.getNode(rectId)!.text).toBe("");

      act(() => { fireEvent.keyDown(editor, { key: "Enter" }); });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(content.getNode(rectId)).toMatchObject({ text: longText, ...size });
      expect(box()).toBeNull();
      expect(node).toHaveFocus();
    });

    it("tidies the text when saving, keeping line breaks", () => {
      const { shape, editByDoubleClick } = renderForEditing();
      const editor = editByDoubleClick(rectId);
      act(() => { fireEvent.change(editor, { target: { value: " Is x\n> 5? " } }); });
      act(() => { fireEvent.blur(editor); });
      expect(content.getNode(rectId)!.text).toBe("Is x\n> 5?");
      const tspans = shape(rectId).querySelectorAll(".flowchart-label tspan");
      expect(Array.from(tspans).map(t => t.textContent)).toEqual(["Is x", "> 5?"]);
    });

    it("cancels the edit on Escape, leaving the label and size alone", () => {
      const { shape, textBox: box, editByDoubleClick } = renderForEditing();
      act(() => { content.setNodeLabel(rectId, "Start", { width: 120, height: 60 }); });
      const editor = editByDoubleClick(rectId);
      act(() => { fireEvent.change(editor, { target: { value: "Something much longer than before" } }); });
      act(() => { fireEvent.keyDown(editor, { key: "Escape" }); });
      expect(box()).toBeNull();
      expect(content.getNode(rectId)).toMatchObject({ text: "Start", width: 120, height: 60 });
      expect(shape(rectId).querySelector(".flowchart-node")).toHaveFocus();
    });

    it("saves when the text box loses focus or the canvas is pressed", () => {
      const { pane, textBox: box, editByDoubleClick } = renderForEditing();
      let editor = editByDoubleClick(rectId);
      act(() => { fireEvent.change(editor, { target: { value: "One" } }); });
      act(() => { fireEvent.blur(editor); });
      expect(content.getNode(rectId)!.text).toBe("One");

      editor = editByDoubleClick(diamondId);
      act(() => { fireEvent.change(editor, { target: { value: "Two?" } }); });
      press(pane());
      expect(content.getNode(diamondId)!.text).toBe("Two?");
      expect(box()).toBeNull();
    });

    it("writes nothing when the text is unchanged, so another user's change made meanwhile stays", () => {
      const { editByDoubleClick } = renderForEditing();
      act(() => { content.setNodeLabel(rectId, "Start", { width: 120, height: 60 }); });
      const editor = editByDoubleClick(rectId);
      act(() => { content.setNodeLabel(rectId, "Finish", { width: 120, height: 60 }); });
      const spy = jest.spyOn(content, "setNodeLabel");
      act(() => { fireEvent.blur(editor); });
      expect(spy).not.toHaveBeenCalled();
      expect(content.getNode(rectId)!.text).toBe("Finish");
    });

    it("keeps editing when the text box is double-clicked to select a word", () => {
      const { textBox: box, editByDoubleClick } = renderForEditing();
      const editor = editByDoubleClick(rectId);
      act(() => { fireEvent.change(editor, { target: { value: "Typed so far" } }); });
      // All the events a double-click sends, so the press handler sees them too.
      click(editor);
      click(editor);
      act(() => { fireEvent.doubleClick(editor); });
      expect(box()).toBe(editor);
      act(() => { fireEvent.keyDown(editor, { key: "Enter" }); });
      expect(content.getNode(rectId)!.text).toBe("Typed so far");
    });

    it("ends the edit when the shape is removed, such as by undo", () => {
      const { node, textBox: box, editByDoubleClick } = renderForEditing();
      const before = getSnapshot(content.nodes);
      editByDoubleClick(rectId);
      act(() => { content.deleteNodes([rectId]); });
      expect(box()).toBeNull();
      expect(node(diamondId)).toHaveFocus();
      // Redo would bring the same shape back; the edit stays over.
      act(() => { applySnapshot(content.nodes, before); });
      expect(content.getNode(rectId)).toBeDefined();
      expect(box()).toBeNull();
    });

    it("can't be edited in a read-only copy", () => {
      content.setSelectedIds([rectId]);
      const { canvas, shape, textBox: box } = renderForEditing({ readOnly: true });
      // Starting an edit selects the shape first, so this catches either way of starting one.
      const setSelectedIds = jest.spyOn(content, "setSelectedIds");
      act(() => { fireEvent.doubleClick(shape(rectId)); });
      keyDown(canvas(), "Enter");
      expect(setSelectedIds).not.toHaveBeenCalled();
      expect(box()).toBeNull();
    });
  });

  describe("wire labels", () => {
    let wireId: string;
    let otherWireId: string;
    beforeEach(() => {
      wireId = content.addWire({ node: rectId, point: "right" }, { node: diamondId, point: "left" }, "none").id;
      otherWireId = content.addWire({ node: rectId, point: "top" }, { node: diamondId, point: "top" }, "none").id;
    });

    const renderForEditing = (props: Partial<ITileProps> = {}) => {
      mockReactFlowLayout();
      const result = renderTile(props);
      const { container } = result;
      const wire = (id: string) => container.querySelector(`.react-flow__edge[data-testid="rf__edge-${id}"]`)!;
      const label = () => container.querySelector<HTMLElement>(".flowchart-wire-label");
      const textBox = () => container.querySelector<HTMLTextAreaElement>(".flowchart-label-editor");
      const editByDoubleClick = (id: string) => {
        act(() => { fireEvent.doubleClick(wire(id)); });
        return textBox()!;
      };
      return { ...result, wire, label, textBox, editByDoubleClick };
    };

    it("starts editing when the wire is double-clicked, selects it, and saves on Enter, focusing the wire", () => {
      const { wire, label, textBox, editByDoubleClick } = renderForEditing();
      const spy = jest.spyOn(content, "setWireLabel");
      const editor = editByDoubleClick(wireId);
      expect(label()).toContainElement(editor);
      expect(editor).toHaveAttribute("aria-label", "Wire label");
      expect(editor).toHaveFocus();
      expect(content.selectedIds).toEqual(new Set([wireId]));

      act(() => { fireEvent.change(editor, { target: { value: " yes " } }); });
      act(() => { fireEvent.keyDown(editor, { key: "Enter" }); });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(content.getWire(wireId)!.text).toBe("yes");
      expect(textBox()).toBeNull();
      expect(label()).toHaveTextContent("yes");
      expect(wire(wireId).querySelector(".flowchart-wire")).toHaveFocus();
    });

    it("selects the wire on a click on its label, and edits the label on a double-click", () => {
      content.setWireLabel(wireId, "no");
      const { label, textBox } = renderForEditing();
      click(label()!);
      expect(content.selectedIds).toEqual(new Set([wireId]));
      act(() => { fireEvent.doubleClick(label()!); });
      expect(textBox()).toHaveValue("no");
    });

    it("starts editing on Enter with one wire and no shapes selected, and not with two wires", () => {
      const { canvas, textBox } = renderForEditing();
      act(() => { content.setSelectedIds([wireId, otherWireId]); });
      expect(keyDown(canvas(), "Enter").defaultPrevented).toBe(false);
      expect(textBox()).toBeNull();
      act(() => { content.setSelectedIds([wireId]); });
      expect(keyDown(canvas(), "Enter").defaultPrevented).toBe(true);
      expect(textBox()).not.toBeNull();
    });

    it("cancels on Escape, writes nothing when unchanged, and removes the label when it's cleared", () => {
      content.setWireLabel(wireId, "yes");
      const { label, editByDoubleClick } = renderForEditing();
      const spy = jest.spyOn(content, "setWireLabel");
      let editor = editByDoubleClick(wireId);
      act(() => { fireEvent.change(editor, { target: { value: "maybe" } }); });
      act(() => { fireEvent.keyDown(editor, { key: "Escape" }); });
      editor = editByDoubleClick(wireId);
      act(() => { fireEvent.blur(editor); });
      expect(spy).not.toHaveBeenCalled();
      expect(content.getWire(wireId)!.text).toBe("yes");

      editor = editByDoubleClick(wireId);
      act(() => { fireEvent.change(editor, { target: { value: "  " } }); });
      act(() => { fireEvent.blur(editor); });
      expect(content.getWire(wireId)!.text).toBe("");
      expect(label()).toBeNull();
    });

    it("ends the edit when the wire is removed, such as by undo", () => {
      const { canvas, textBox, editByDoubleClick } = renderForEditing();
      editByDoubleClick(wireId);
      act(() => { content.deleteWires([wireId]); });
      expect(textBox()).toBeNull();
      expect(canvas()).toHaveFocus();
    });

    it("can't be edited in a read-only copy, or while a wire tool is in use", () => {
      content.setWireLabel(wireId, "yes");
      content.setSelectedIds([wireId]);
      const setSelectedIds = jest.spyOn(content, "setSelectedIds");
      const { canvas, wire, label, textBox, unmount } = renderForEditing({ readOnly: true });
      act(() => { fireEvent.doubleClick(wire(wireId)); });
      act(() => { fireEvent.doubleClick(label()!); });
      keyDown(canvas(), "Enter");
      expect(setSelectedIds).not.toHaveBeenCalled();
      expect(textBox()).toBeNull();
      unmount();

      content.setWireTool("end");
      const withWireTool = renderForEditing();
      act(() => { fireEvent.doubleClick(withWireTool.wire(wireId)); });
      act(() => { fireEvent.doubleClick(withWireTool.label()!); });
      expect(withWireTool.textBox()).toBeNull();
    });
  });

  describe("read-only copy", () => {
    it("hides the selection and can't change the shapes or the selection", () => {
      content.setSelectedIds([rectId]);
      const { shape, pane, canvas, queryByTestId } = renderTile({ readOnly: true });
      expect(queryByTestId("flowchart-selection-box")).toBeNull();
      expect(shape(rectId)).not.toHaveClass("selectable");
      // React Flow marks a draggable shape with its "nopan" class.
      expect(shape(rectId)).not.toHaveClass("nopan");

      click(pane());
      keyDown(canvas(), "Delete");
      expect(content.selectedIds).toEqual(new Set([rectId]));
      expect(content.nodes.size).toBe(2);
    });

    it("leaves the default action of the multi-selection keys alone", () => {
      renderTile({ readOnly: true });
      const event = keyDown(document.body, "Shift", { shiftKey: true });
      expect(event.defaultPrevented).toBe(false);
      fireEvent.keyUp(document.body, { key: "Shift" });
    });
  });

  it("leaves the default action of Space and Backspace alone elsewhere on the page", () => {
    renderTile();
    expect(keyDown(document.body, " ", { code: "Space" }).defaultPrevented).toBe(false);
    expect(keyDown(document.body, "Backspace").defaultPrevented).toBe(false);
  });

  describe("wires", () => {
    const point = (container: HTMLElement, id: string, which: string) =>
      container.querySelector(`.react-flow__node[data-id="${id}"] .flowchart-point[data-handleid="${which}"]`)!;
    const wireElt = (container: HTMLElement, id: string) =>
      container.querySelector(`.react-flow__edge[data-testid="rf__edge-${id}"]`);
    const useTool = (tool: FlowchartArrows) => act(() => { content.setWireTool(tool); });
    // Undo and redo change the model with patches, not through its actions.
    const undoAddShape = (id: string) => {
      const shape = getSnapshot(content.getNode(id)!);
      act(() => { applyPatch(content, { op: "remove", path: `/nodes/${id}` }); });
      return () => act(() => { applyPatch(content, { op: "add", path: `/nodes/${id}`, value: shape }); });
    };

    it("draws each wire, with its arrowheads", () => {
      mockReactFlowLayout();
      const plain = content.addWire({ node: rectId, point: "right" }, { node: diamondId, point: "left" }, "none");
      const endArrow = content.addWire({ node: rectId, point: "bottom" }, { node: diamondId, point: "bottom" }, "end");
      const bothArrows = content.addWire({ node: rectId, point: "left" }, { node: diamondId, point: "right" }, "both");
      const { container } = renderTile();
      // React Flow writes url(#) for an end with no arrowhead.
      const hasArrowhead = /^url\(#.+\)$/;
      const expectArrowheads = (id: string, start: boolean, end: boolean) => {
        const path = wireElt(container, id)!.querySelector(".react-flow__edge-path")!;
        const ends = ["marker-start", "marker-end"].map(attr => hasArrowhead.test(path.getAttribute(attr) ?? ""));
        expect(ends).toEqual([start, end]);
      };
      expectArrowheads(plain.id, false, false);
      expectArrowheads(endArrow.id, false, true);
      expectArrowheads(bothArrows.id, true, true);
    });

    it("draws a wire's label, and nothing for a wire without one", () => {
      mockReactFlowLayout();
      const labeled = content.addWire({ node: rectId, point: "right" }, { node: diamondId, point: "left" }, "none");
      content.addWire({ node: rectId, point: "top" }, { node: diamondId, point: "top" }, "none");
      content.setWireLabel(labeled.id, "yes");
      const { container } = renderTile();
      const labels = Array.from(container.querySelectorAll(".flowchart-wire-label")).map(l => l.textContent);
      expect(labels).toEqual(["yes"]);
    });

    it("centers a wire's label on the wire, and puts a loop's label past the loop, away from the shape", () => {
      mockReactFlowLayout();
      const wire = content.addWire({ node: rectId, point: "right" }, { node: diamondId, point: "left" }, "none");
      const loop = content.addWire({ node: rectId, point: "bottom" }, { node: rectId, point: "bottom" }, "none");
      content.setWireLabel(wire.id, "yes");
      content.setWireLabel(loop.id, "again");
      const { container } = renderTile();
      const transforms = Array.from(container.querySelectorAll<HTMLElement>(".flowchart-wire-label"))
        .map(l => [l.textContent, l.style.transform]);
      expect(transforms).toEqual([
        ["yes", "translate(-50%, -50%) translate(305px, 170px)"],
        // 0.75 of the way out to the loop's tip (50px), and 4px more.
        ["again", "translate(-50%, 0%) translate(210px, 361.5px)"]
      ]);
    });

    it.each([
      ["top", "-50%, -100%"],
      ["right", "0%, -50%"],
      ["bottom", "-50%, 0%"],
      ["left", "-100%, -50%"]
    ] as const)("lines up a %s loop's label on the side away from the shape", (side, align) => {
      mockReactFlowLayout();
      const loop = content.addWire({ node: rectId, point: side }, { node: rectId, point: side }, "none");
      content.setWireLabel(loop.id, "again");
      const { container } = renderTile();
      const label = container.querySelector<HTMLElement>(".flowchart-wire-label");
      expect(label?.style.transform).toMatch(new RegExp(`^translate\\(${align}\\) `));
    });

    it("places a wire with the tool's arrowheads by clicking two points, selects it and puts the tool away", () => {
      const { container, canvas } = renderTile();
      useTool("end");
      expect(canvas()).toHaveClass("wiring");
      act(() => { fireEvent.click(point(container, rectId, "right")); });
      expect(point(container, rectId, "right")).toHaveClass("wire-start");
      expect(content.wires.size).toBe(0);
      act(() => { fireEvent.click(point(container, diamondId, "left")); });
      expect(content.wireList.map(w => [w.fromNode, w.fromPoint, w.toNode, w.toPoint, w.arrows]))
        .toEqual([[rectId, "right", diamondId, "left", "end"]]);
      expect(point(container, rectId, "right")).not.toHaveClass("wire-start");
      expect(content.selectedIds).toEqual(new Set([content.wireList[0].id]));
      expect(content.wireTool).toBeUndefined();
    });

    it("places a loop when the same point is clicked twice", () => {
      const { container } = renderTile();
      useTool("none");
      act(() => { fireEvent.click(point(container, rectId, "top")); });
      act(() => { fireEvent.click(point(container, rectId, "top")); });
      expect(content.wireList.map(w => [w.fromNode, w.fromPoint, w.toNode, w.toPoint]))
        .toEqual([[rectId, "top", rectId, "top"]]);
    });

    it("selects a loop placed by double-clicking a point, without editing the shape's label", () => {
      const { container } = renderTile();
      useTool("none");
      act(() => { fireEvent.click(point(container, rectId, "top")); });
      act(() => { fireEvent.click(point(container, rectId, "top")); });
      act(() => { fireEvent.doubleClick(point(container, rectId, "top")); });
      expect(container.querySelector(".flowchart-label-editor")).not.toBeInTheDocument();
      expect(content.selectedIds).toEqual(new Set([content.wireList[0].id]));
    });

    it("cancels a half-placed wire on a click anywhere else on the canvas, or on picking another tool", () => {
      const { container, pane } = renderTile();
      useTool("none");
      act(() => { fireEvent.click(point(container, rectId, "top")); });
      act(() => { fireEvent.click(pane()); });
      act(() => { fireEvent.click(point(container, diamondId, "top")); });
      expect(content.wires.size).toBe(0);
      expect(point(container, diamondId, "top")).toHaveClass("wire-start");
      useTool("end");
      expect(point(container, diamondId, "top")).not.toHaveClass("wire-start");
    });

    it("keeps shapes from being dragged or selected while a tool is in use", () => {
      const { shape } = renderTile();
      useTool("none");
      // React Flow marks a draggable shape with its "nopan" class.
      expect(shape(rectId)).not.toHaveClass("nopan");
      click(shape(rectId));
      expect(content.hasSelection).toBe(false);
    });

    it("Escape cancels a half-placed wire, then puts the tool away, before the tile's focus trap sees it", () => {
      // The tile's focus trap listens on the document and takes Escape to leave the tile.
      const trap = jest.fn();
      document.addEventListener("keydown", trap, true);
      const { container, canvas } = renderTile();
      useTool("both");
      act(() => { fireEvent.click(point(container, rectId, "top")); });
      expect(keyDown(canvas(), "Escape").defaultPrevented).toBe(true);
      expect(point(container, rectId, "top")).not.toHaveClass("wire-start");
      expect(content.wireTool).toBe("both");
      keyDown(canvas(), "Escape");
      expect(content.wireTool).toBeUndefined();
      expect(canvas()).not.toHaveClass("wiring");
      expect(trap).not.toHaveBeenCalled();
      // With no wire tool, Escape is left to the focus trap.
      expect(keyDown(canvas(), "Escape").defaultPrevented).toBe(false);
      expect(trap).toHaveBeenCalledTimes(1);
      document.removeEventListener("keydown", trap, true);
    });

    it("selects a clicked wire, and deletes it with the Delete key", () => {
      mockReactFlowLayout();
      const wire = content.addWire({ node: rectId, point: "right" }, { node: diamondId, point: "left" }, "none");
      const { container, canvas } = renderTile();
      act(() => { fireEvent.click(wireElt(container, wire.id)!); });
      expect(content.selectedIds).toEqual(new Set([wire.id]));
      keyDown(canvas(), "Delete");
      expect(content.wires.size).toBe(0);
      expect(content.nodes.size).toBe(2);
    });

    it("lets only a selected wire's ends be dragged, and not while a wire tool is in use", () => {
      mockReactFlowLayout();
      const wire = content.addWire({ node: rectId, point: "right" }, { node: diamondId, point: "left" }, "none");
      const { container } = renderTile();
      const endHandles = () => wireElt(container, wire.id)!.querySelectorAll(".react-flow__edgeupdater");
      expect(endHandles()).toHaveLength(0);
      act(() => { content.setSelectedIds([wire.id]); });
      expect(endHandles()).toHaveLength(2);
      useTool("end");
      expect(endHandles()).toHaveLength(0);
    });

    it("can't be placed in a read-only copy", () => {
      content.setWireTool("none");
      const { container, canvas } = renderTile({ readOnly: true });
      expect(canvas()).not.toHaveClass("wiring");
      act(() => { fireEvent.click(point(container, rectId, "top")); });
      act(() => { fireEvent.click(point(container, diamondId, "top")); });
      expect(content.wires.size).toBe(0);
    });

    describe("when undo removes the shape a half-placed wire starts from", () => {
      it("starts over from the next point clicked", () => {
        const { container } = renderTile();
        useTool("end");
        act(() => { fireEvent.click(point(container, rectId, "right")); });
        undoAddShape(rectId);
        expect(container.querySelector(".wire-start")).toBeNull();
        act(() => { fireEvent.click(point(container, diamondId, "left")); });
        expect(content.wires.size).toBe(0);
        expect(point(container, diamondId, "left")).toHaveClass("wire-start");
      });

      it("stays cancelled when redo brings the shape back", () => {
        const { container } = renderTile();
        useTool("end");
        act(() => { fireEvent.click(point(container, rectId, "right")); });
        const redo = undoAddShape(rectId);
        redo();
        expect(point(container, rectId, "right")).not.toHaveClass("wire-start");
        act(() => { fireEvent.click(point(container, diamondId, "left")); });
        expect(content.wires.size).toBe(0);
        expect(point(container, diamondId, "left")).toHaveClass("wire-start");
      });

      it("starts over from the next point pressed with Enter", () => {
        content.setWireTool("end");
        const { container } = renderTile();
        keyDown(point(container, rectId, "right"), "Enter");
        undoAddShape(rectId);
        keyDown(point(container, diamondId, "left"), "Enter");
        expect(content.wires.size).toBe(0);
        expect(point(container, diamondId, "left")).toHaveAttribute("aria-pressed", "true");
      });
    });

    describe("dragging", () => {
      // React Flow finds the point under the pointer with elementFromPoint, which jsdom lacks.
      // Each test says what is under the pointer.
      let under: Element | null = null;
      beforeEach(() => {
        under = null;
        (document as any).elementFromPoint = () => under;
      });
      afterEach(() => { delete (document as any).elementFromPoint; });

      // A press on one element and a release over another, as a browser sends them: React Flow
      // listens for the move and release on the document, and the click goes to the element that
      // holds both.
      const drag = (from: Element, to: Element, clickTarget: Element) => {
        under = from;
        press(from, 0, 0);
        under = to;
        move(document as any, 50, 0);
        release(document as any, 50, 0);
        act(() => { fireEvent.click(clickTarget); });
      };

      it("places a wire with the tool's arrowheads by dragging from one point to another", () => {
        const { container, canvas } = renderTile();
        useTool("both");
        drag(point(container, rectId, "right"), point(container, diamondId, "left"), canvas());
        expect(content.wireList.map(w => [w.fromNode, w.fromPoint, w.toNode, w.toPoint, w.arrows]))
          .toEqual([[rectId, "right", diamondId, "left", "both"]]);
        expect(container.querySelector(".wire-start")).toBeNull();
        expect(content.selectedIds).toEqual(new Set([content.wireList[0].id]));
        expect(content.wireTool).toBeUndefined();
      });

      it("shows the point a wire is dragged from as the wire's start", () => {
        const { container } = renderTile();
        useTool("none");
        under = point(container, rectId, "right");
        press(under, 0, 0);
        expect(point(container, rectId, "right")).toHaveClass("wire-start");
        under = null;
        release(document as any, 50, 0);
      });

      it("takes a wire dropped away from any point for a click on the point it was dragged from", () => {
        const { container, canvas, pane } = renderTile();
        useTool("none");
        drag(point(container, rectId, "bottom"), pane(), canvas());
        expect(content.wires.size).toBe(0);
        expect(point(container, rectId, "bottom")).toHaveClass("wire-start");
        drag(point(container, diamondId, "top"), pane(), canvas());
        expect(content.wireList.map(w => [w.fromNode, w.fromPoint, w.toNode, w.toPoint]))
          .toEqual([[rectId, "bottom", diamondId, "top"]]);
        expect(container.querySelector(".wire-start")).toBeNull();
      });

      it("places one wire, not two, when points are pressed and released in place", () => {
        const { container } = renderTile();
        useTool("none");
        [point(container, rectId, "right"), point(container, diamondId, "left")].forEach(pt => {
          under = pt;
          click(pt);
        });
        expect(content.wireList.map(w => [w.fromNode, w.fromPoint, w.toNode, w.toPoint]))
          .toEqual([[rectId, "right", diamondId, "left"]]);
      });

      it("takes a press that wobbles but is released over the same point for a click", () => {
        const { container } = renderTile();
        useTool("none");
        act(() => { fireEvent.click(point(container, rectId, "right")); });
        under = point(container, diamondId, "left");
        press(under, 0, 0);
        move(document as any, 6, 0);
        release(document as any, 6, 0);
        act(() => { fireEvent.click(point(container, diamondId, "left")); });
        expect(content.wireList.map(w => [w.fromNode, w.fromPoint, w.toNode, w.toPoint]))
          .toEqual([[rectId, "right", diamondId, "left"]]);
      });

      it("takes taps that wobble for clicks, whether released on or off the point", () => {
        const { container } = renderTile();
        useTool("none");
        const touchAt = (clientX: number) =>
          ({ touches: [{ clientX, clientY: 0 }], changedTouches: [{ clientX, clientY: 0 }] });
        // Returns whether the release went uncancelled, which would let the browser follow the tap
        // with mouse events and a click.
        const tap = (pt: Element, releasedOver: Element | null) => {
          let uncancelled = true;
          under = pt;
          act(() => { fireEvent.touchStart(pt, touchAt(0)); });
          under = releasedOver;
          act(() => { fireEvent.touchMove(document, touchAt(6)); });
          act(() => { uncancelled = fireEvent.touchEnd(document, { changedTouches: [{ clientX: 6, clientY: 0 }] }); });
          return uncancelled;
        };
        expect(tap(point(container, rectId, "top"), point(container, rectId, "top"))).toBe(false);
        expect(point(container, rectId, "top")).toHaveClass("wire-start");
        expect(tap(point(container, diamondId, "left"), null)).toBe(false);
        expect(content.wireList.map(w => [w.fromNode, w.fromPoint, w.toNode, w.toPoint]))
          .toEqual([[rectId, "top", diamondId, "left"]]);
      });

      it("cancels a wire being dragged on Escape, keeping the tool", () => {
        const { container, canvas, pane } = renderTile();
        useTool("none");
        act(() => { fireEvent.click(point(container, rectId, "right")); });
        under = point(container, rectId, "bottom");
        press(under, 0, 0);
        keyDown(canvas(), "Escape");
        expect(container.querySelector(".wire-start")).toBeNull();
        under = point(container, diamondId, "left");
        move(document as any, 50, 0);
        release(document as any, 50, 0);
        act(() => { fireEvent.click(pane()); });
        expect(content.wires.size).toBe(0);
        expect(container.querySelector(".wire-start")).toBeNull();
        expect(content.wireTool).toBe("none");
      });

      it("places no wire when undo removes the shape the wire is dragged from", () => {
        const { container, canvas } = renderTile();
        useTool("none");
        under = point(container, rectId, "right");
        press(under, 0, 0);
        undoAddShape(rectId);
        under = point(container, diamondId, "left");
        move(document as any, 50, 0);
        release(document as any, 50, 0);
        act(() => { fireEvent.click(canvas()); });
        expect(content.wires.size).toBe(0);
        expect(container.querySelector(".wire-start")).toBeNull();
      });

      it("doesn't connect a half-placed wire to a shape that undo removes mid-drag", () => {
        const { container, canvas } = renderTile();
        useTool("none");
        act(() => { fireEvent.click(point(container, diamondId, "left")); });
        under = point(container, rectId, "right");
        press(under, 0, 0);
        undoAddShape(rectId);
        under = point(container, diamondId, "top");
        move(document as any, 50, 0);
        release(document as any, 50, 0);
        act(() => { fireEvent.click(canvas()); });
        expect(content.wires.size).toBe(0);
        expect(point(container, diamondId, "left")).toHaveClass("wire-start");
      });

      it("takes nothing from a release in place after Escape", () => {
        const { container, canvas } = renderTile();
        useTool("none");
        under = point(container, rectId, "bottom");
        press(under, 0, 0);
        keyDown(canvas(), "Escape");
        release(document as any, 0, 0);
        act(() => { fireEvent.click(under!); });
        expect(content.wires.size).toBe(0);
        expect(container.querySelector(".wire-start")).toBeNull();
        expect(content.wireTool).toBe("none");
      });

      it("hides the dragged wire on Escape, and puts the tool away on a second Escape", () => {
        const { container, canvas } = renderTile();
        useTool("none");
        under = point(container, rectId, "bottom");
        press(under, 0, 0);
        move(document as any, 30, 0);
        expect(container.querySelector(".react-flow__connectionline")).not.toBeNull();
        keyDown(canvas(), "Escape");
        move(document as any, 40, 0);
        expect(container.querySelector(".react-flow__connectionline")).toBeNull();
        keyDown(canvas(), "Escape");
        expect(content.wireTool).toBeUndefined();
        release(document as any, 40, 0);
      });

      it("doesn't start a wire from a point without a wire tool", () => {
        const { container, canvas } = renderTile();
        drag(point(container, rectId, "right"), point(container, diamondId, "left"), canvas());
        expect(content.wires.size).toBe(0);
      });
    });
  });

  describe("view", () => {
    beforeEach(() => mockReactFlowLayout());

    // The view's pan and zoom, from the viewport's transform: [x, y, zoom].
    const viewOf = (container: HTMLElement) => {
      const transform = (container.querySelector(".react-flow__viewport") as HTMLElement).style.transform;
      return transform.match(/-?\d[\d.]*(e-?\d+)?/g)!.map(Number);
    };
    // Expects every shape, at its mocked 120 by 60, to lie inside the canvas with `margin` to spare.
    const expectAllInView = (container: HTMLElement, canvas = { width: 400, height: 300 }, margin = 0) => {
      const [x, y, zoom] = viewOf(container);
      const edge = margin * zoom - 0.001;
      content.nodeList.forEach(node => {
        expect(node.x * zoom + x).toBeGreaterThanOrEqual(edge);
        expect(node.y * zoom + y).toBeGreaterThanOrEqual(edge);
        expect((node.x + 120) * zoom + x).toBeLessThanOrEqual(canvas.width - edge);
        expect((node.y + 60) * zoom + y).toBeLessThanOrEqual(canvas.height - edge);
      });
    };

    it("draws no zoom controls on the canvas", () => {
      const { container } = renderTile();
      expect(container.querySelector(".react-flow__controls")).toBeNull();
    });

    it("starts at the top left at full size when every shape is in view", () => {
      const { container } = renderTile();
      expect(viewOf(container)).toEqual([0, 0, 1]);
    });

    it("fits the view on load when a shape would start out of view", () => {
      act(() => { content.moveNodes([{ id: diamondId, x: 1500, y: 20 }]); });
      const { container } = renderTile();
      const [, , zoom] = viewOf(container);
      expect(zoom).toBeLessThan(1);
      // Room for a loop on an outer shape.
      expectAllInView(container, undefined, 50);
    });

    it("doesn't zoom in past full size when it fits the view on load", () => {
      // One small shape just past the right edge, so fitting it would otherwise zoom in.
      act(() => {
        content.deleteNodes([rectId]);
        content.moveNodes([{ id: diamondId, x: 350, y: 20 }]);
      });
      const { container } = renderTile();
      const [x, , zoom] = viewOf(container);
      expect(zoom).toBe(1);
      expect(x).toBeLessThan(0);
    });

    it("fits the view only on load, not when a shape is moved out of view later", () => {
      const { container } = renderTile();
      act(() => { content.moveNodes([{ id: diamondId, x: 1500, y: 20 }]); });
      expect(viewOf(container)).toEqual([0, 0, 1]);
    });

    describe("in a read-only copy", () => {
      it("fits every shape without zooming in past full size, and draws no zoom controls", () => {
        act(() => { content.moveNodes([{ id: diamondId, x: 140, y: 20 }]); });
        const { container } = renderTile({ readOnly: true });
        const [, , zoom] = viewOf(container);
        expect(zoom).toBe(1);
        expect(container.querySelector(".react-flow__controls")).toBeNull();
      });

      it("fits the view again when a shape moves out of view", () => {
        const { container } = renderTile({ readOnly: true });
        act(() => { content.moveNodes([{ id: diamondId, x: 1500, y: 20 }]); });
        expectAllInView(container);
      });

      it("fits the view again when a shape is added out of view", () => {
        const { container } = renderTile({ readOnly: true });
        act(() => { content.addNode("rectangle", { x: 1500, y: 900 }); });
        expectAllInView(container);
      });

      it("fits shapes spread too far apart for the toolbar's minimum zoom", () => {
        act(() => { content.moveNodes([{ id: diamondId, x: 20000, y: 20 }]); });
        const { container } = renderTile({ readOnly: true });
        expect(viewOf(container)[2]).toBeLessThan(kFlowchartMinZoom);
        expectAllInView(container);
      });

      it("fits the view again when the canvas changes size", () => {
        act(() => { content.moveNodes([{ id: diamondId, x: 1500, y: 20 }]); });
        const { container } = renderTile({ readOnly: true });
        const canvas = { width: 200, height: 150 };
        mockReactFlowLayout(canvas);
        act(() => { window.dispatchEvent(new Event("resize")); });
        expectAllInView(container, canvas);
      });
    });
  });
});
