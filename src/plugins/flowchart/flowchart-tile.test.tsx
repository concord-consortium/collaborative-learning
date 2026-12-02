import { act, fireEvent, render as rtlRender } from "@testing-library/react";
import { Provider } from "mobx-react";
import { applySnapshot, getSnapshot } from "mobx-state-tree";
import React from "react";
import { ITileApi } from "../../components/tiles/tile-api";
import { specStores } from "../../models/stores/spec-stores";
import { TileModel } from "../../models/tiles/tile-model";
import { defaultFlowchartContent, FlowchartContentModelType } from "./flowchart-content";
import { kSelectionMargin } from "./flowchart-nodes";
import { FlowchartToolComponent } from "./flowchart-tile";
import { kFlowchartTileType } from "./flowchart-types";
import { getTileComponentInfo } from "../../models/tiles/tile-component-info";

// The flowchart tile needs to be registered so the TileModel.create
// knows it is a supported tile type
import "./flowchart-registration";

// jsdom can't measure text, so labels are measured at 10 pixels a character.
jest.mock("../../components/tiles/hooks/use-measure-text", () => ({
  measureText: (text: string) => text.length * 10
}));

// React Flow measures a shape when a ResizeObserver reports it, reading the zoom with
// DOMMatrixReadOnly. jsdom has neither. Once React Flow has seen a ResizeObserver it keeps
// using it, so these stay for the whole file.
(window as any).DOMMatrixReadOnly = class { m22 = 1; };
(window as any).ResizeObserver = class {
  constructor(private report: (entries: { target: Element }[]) => void) {}
  observe(target: Element) { this.report([{ target }]); }
  unobserve() { /* nothing to stop */ }
  disconnect() { /* nothing to stop */ }
};

// The tile toolbar reads the app's stores.
const stores = specStores();
const render = (ui: React.ReactElement) =>
  rtlRender(ui, { wrapper: ({ children }) => <Provider stores={stores}>{children}</Provider> });

describe("FlowchartToolComponent", () => {
  let content: FlowchartContentModelType;
  let model: ReturnType<typeof TileModel.create>;
  let rectId: string;
  let diamondId: string;

  beforeEach(() => {
    content = defaultFlowchartContent();
    rectId = content.addNode("rectangle", { x: 10, y: 20 }).id;
    diamondId = content.addNode("diamond", { x: 200, y: 20 }).id;
    model = TileModel.create({content});
  });

  const nodeElt = (container: HTMLElement, id: string) =>
    container.querySelector(`.react-flow__node[data-id="${id}"]`) as HTMLElement;

  const defaultProps = {
    tileElt: null,
    context: "",
    docId: "",
    documentContent: null,
    isUserResizable: true,
    onResizeRow: (e: React.DragEvent<HTMLElement>): void => {
      throw new Error("Function not implemented.");
    },
    onSetCanAcceptDrop: (tileId?: string): void => {
      throw new Error("Function not implemented.");
    },
    onRequestRowHeight: (tileId: string, height?: number, deltaHeight?: number): void => {
      throw new Error("Function not implemented.");
    },
    onRegisterTileApi: (tileApi: ITileApi, facet?: string): void => {
      throw new Error("Function not implemented.");
    },
    onUnregisterTileApi: (facet?: string): void => {
      throw new Error("Function not implemented.");
    }
  };

  it("renders a node for each saved shape, using the shape's node type", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    expect(container.querySelectorAll(".react-flow__node")).toHaveLength(2);
    expect(nodeElt(container, rectId)).toHaveClass("react-flow__node-rectangle");
    expect(nodeElt(container, diamondId)).toHaveClass("react-flow__node-diamond");
  });

  it("renders nothing for a flowchart with no shapes", () => {
    const empty = TileModel.create({content: defaultFlowchartContent()});
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} model={empty} />);
    expect(container.querySelectorAll(".react-flow__node")).toHaveLength(0);
  });

  it("places each shape at its saved position", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    expect(nodeElt(container, diamondId).style.transform).toBe("translate(200px,20px)");
  });

  it("shows shapes added and removed in the model", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    act(() => { content.addNode("diamond"); });
    expect(container.querySelectorAll(".react-flow__node")).toHaveLength(3);
    act(() => { content.deleteNodes([rectId]); });
    expect(nodeElt(container, rectId)).toBeNull();
    expect(container.querySelectorAll(".react-flow__node")).toHaveLength(2);
  });

  it("follows a move in the model", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    act(() => { content.moveNodes([{ id: rectId, x: 50, y: 60 }]); });
    expect(nodeElt(container, rectId).style.transform).toBe("translate(50px,60px)");
  });

  it("shows the selection border on the shapes selected in the model", () => {
    const {container, getAllByTestId} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    act(() => { content.setSelectedIds([diamondId]); });
    expect(getAllByTestId("flowchart-selection-box")).toHaveLength(1);
    expect(nodeElt(container, diamondId)).toHaveClass("selected");
    expect(nodeElt(container, rectId)).not.toHaveClass("selected");
  });

  it("clears the selection when the empty canvas is pressed", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    act(() => { content.setSelectedIds([rectId, diamondId]); });
    const pane = container.querySelector(".react-flow__pane")!;
    fireEvent.mouseDown(pane, { button: 0 });
    fireEvent.mouseUp(pane, { button: 0 });
    expect(content.hasSelection).toBe(false);
  });

  it("selects a shape when it is clicked, replacing the selection", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    act(() => { content.setSelectedIds([diamondId]); });
    const node = nodeElt(container, rectId);
    fireEvent.mouseDown(node, { button: 0, view: window });
    fireEvent.mouseUp(node, { button: 0, view: window });
    fireEvent.click(node);
    expect(content.selection).toEqual(new Set([rectId]));
  });

  it("moves a dragged shape in the model once, when the drag ends", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    const node = nodeElt(container, rectId);
    const moves: unknown[] = [];
    const origMoveNodes = content.moveNodes;
    const spy = jest.spyOn(content, "moveNodes").mockImplementation(m => { moves.push(m); origMoveNodes(m); });

    act(() => {
      fireEvent.mouseDown(node, { button: 0, view: window, clientX: 20, clientY: 30 });
      fireEvent.mouseMove(window, { view: window, clientX: 40, clientY: 50 });
      fireEvent.mouseMove(window, { view: window, clientX: 60, clientY: 80 });
    });
    // Nothing reaches the model while the drag is under way, but the shape follows the pointer.
    expect(moves).toHaveLength(0);
    expect([content.getNode(rectId)!.x, content.getNode(rectId)!.y]).toEqual([10, 20]);
    const [, x, y] = nodeElt(container, rectId).style.transform.match(/translate\((.+)px,(.+)px\)/)!.map(Number);
    expect([x, y]).not.toEqual([10, 20]);

    act(() => { fireEvent.mouseUp(window, { view: window, clientX: 60, clientY: 80 }); });
    // Then the position it was dropped at arrives in a single moveNodes call.
    expect(moves).toEqual([[{ id: rectId, x, y }]]);
    expect([content.getNode(rectId)!.x, content.getNode(rectId)!.y]).toEqual([x, y]);
    expect(nodeElt(container, rectId).style.transform).toBe(`translate(${x}px,${y}px)`);
    spy.mockRestore();
  });

  it("moves all the selected shapes together in one moveNodes call", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    act(() => { content.setSelectedIds([rectId, diamondId]); });
    const spy = jest.spyOn(content, "moveNodes");

    act(() => {
      fireEvent.mouseDown(nodeElt(container, rectId), { button: 0, view: window, clientX: 20, clientY: 30 });
      fireEvent.mouseMove(window, { view: window, clientX: 60, clientY: 80 });
      fireEvent.mouseUp(window, { view: window, clientX: 60, clientY: 80 });
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const [moves] = spy.mock.calls[0];
    expect(moves.map(m => m.id).sort()).toEqual([rectId, diamondId].sort());
    // Both shapes moved by the same amount.
    const rect = content.getNode(rectId)!;
    const diamond = content.getNode(diamondId)!;
    expect([rect.x - 10, rect.y - 20]).toEqual([diamond.x - 200, diamond.y - 20]);
    expect(rect.x).not.toBe(10);
    spy.mockRestore();
  });

  describe("selection with a modifier key", () => {
    // React Flow tracks the modifier from keydown/keyup on the document, and CLUE from the press.
    const withKey = (key: string, fn: () => void) => {
      const code = key === "Shift" ? "ShiftLeft" : key === "Meta" ? "MetaLeft" : "ControlLeft";
      const flag = key === "Shift" ? "shiftKey" : key === "Meta" ? "metaKey" : "ctrlKey";
      act(() => { fireEvent.keyDown(document, { key, code, [flag]: true }); });
      fn();
      act(() => { fireEvent.keyUp(document, { key, code }); });
    };
    // Only the events a browser sends. d3-drag stops the mouseup on its way down to the shape,
    // so a listener that only hears it bubbling back up never does.
    const click = (el: Element, init: object = {}) => act(() => {
      fireEvent.mouseDown(el, { button: 0, view: window, ...init });
      fireEvent.mouseUp(el, { button: 0, view: window, ...init });
      fireEvent.click(el, init);
    });

    it.each(["Shift", "Meta", "Control"])("%s-click adds a shape to the selection", key => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId]); });
      const flag = key === "Shift" ? "shiftKey" : key === "Meta" ? "metaKey" : "ctrlKey";
      withKey(key, () => click(nodeElt(container, diamondId), { [flag]: true }));
      expect(content.selection).toEqual(new Set([rectId, diamondId]));
    });

    it("Shift-click takes a selected shape out of the selection", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      withKey("Shift", () => click(nodeElt(container, rectId), { shiftKey: true }));
      expect(content.selection).toEqual(new Set([diamondId]));
    });

    it("Shift-dragging a selected shape keeps it selected and moves the whole selection", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      withKey("Shift", () => act(() => {
        fireEvent.mouseDown(nodeElt(container, rectId),
          { button: 0, view: window, shiftKey: true, clientX: 20, clientY: 30 });
        fireEvent.mouseMove(window, { view: window, shiftKey: true, clientX: 60, clientY: 80 });
        fireEvent.mouseUp(window, { view: window, shiftKey: true, clientX: 60, clientY: 80 });
      }));
      expect(content.selection).toEqual(new Set([rectId, diamondId]));
      expect(content.getNode(rectId)!.x).not.toBe(10);
      expect(content.getNode(diamondId)!.x).not.toBe(200);
    });

    it("leaves tile selection to the tile, so TileComponent doesn't toggle it on a modifier-click", () => {
      expect(getTileComponentInfo(kFlowchartTileType)?.tileHandlesOwnSelection).toBe(true);
    });

    it("Shift-clicking the empty canvas keeps the selection", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId]); });
      withKey("Shift", () => click(container.querySelector(".react-flow__pane")!, { shiftKey: true }));
      expect(content.selection).toEqual(new Set([rectId]));
    });

    it("keeps this the one selected tile, so the toolbar stays up", async () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      stores.ui.setSelectedTileId(model.id);
      withKey("Shift", () => click(nodeElt(container, diamondId), { shiftKey: true }));
      expect(stores.ui.selectedTileIds).toEqual([model.id]);

      stores.ui.setSelectedTileId("another-tile");
      // Tile selection is debounced by 50ms (see userSelectTile), so wait before the next press.
      await act(() => new Promise(resolve => setTimeout(resolve, 60)));
      withKey("Shift", () => click(nodeElt(container, rectId), { shiftKey: true }));
      expect(stores.ui.selectedTileIds).toEqual([model.id]);
    });
  });

  describe("drag-select box", () => {
    // React Flow needs the canvas's bounds and each shape's size to tell what is in the box,
    // and jsdom has no layout (see also the ResizeObserver at the top of the file).
    let restore: () => void;
    beforeEach(() => {
      const rectSpy = jest.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        { x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect);
      const width = jest.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(120);
      const height = jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
      restore = () => {
        rectSpy.mockRestore(); width.mockRestore(); height.mockRestore();
      };
    });
    afterEach(() => restore());

    // Separate act() calls, so React Flow re-renders between events as it would in a browser.
    const dragBox = (pane: Element, init: object = {}) => {
      act(() => { fireEvent.mouseDown(pane, { button: 0, view: window, clientX: 0, clientY: 0, ...init }); });
      act(() => { fireEvent.mouseMove(pane, { view: window, clientX: 150, clientY: 100, ...init }); });
      act(() => { fireEvent.mouseUp(pane, { button: 0, view: window, clientX: 150, clientY: 100, ...init }); });
    };

    it("selects the shapes inside it, replacing the selection", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([diamondId]); });
      dragBox(container.querySelector(".react-flow__pane")!);
      expect(content.selection).toEqual(new Set([rectId]));
    });

    it("adds to the selection when Shift is held", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([diamondId]); });
      act(() => { fireEvent.keyDown(document, { key: "Shift", code: "ShiftLeft", shiftKey: true }); });
      dragBox(container.querySelector(".react-flow__pane")!, { shiftKey: true });
      act(() => { fireEvent.keyUp(document, { key: "Shift", code: "ShiftLeft" }); });
      expect(content.selection).toEqual(new Set([rectId, diamondId]));
    });

    it("keeps showing, and dragging, a selected shape left out of a Shift box", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      act(() => { fireEvent.keyDown(document, { key: "Shift", code: "ShiftLeft", shiftKey: true }); });
      dragBox(container.querySelector(".react-flow__pane")!, { shiftKey: true });
      act(() => { fireEvent.keyUp(document, { key: "Shift", code: "ShiftLeft" }); });
      expect(content.selection).toEqual(new Set([rectId, diamondId]));
      expect(nodeElt(container, diamondId).querySelector("[data-testid=flowchart-selection-box]")).toBeTruthy();

      act(() => {
        fireEvent.mouseDown(nodeElt(container, rectId), { button: 0, view: window, clientX: 20, clientY: 30 });
        fireEvent.mouseMove(window, { view: window, clientX: 60, clientY: 80 });
        fireEvent.mouseUp(window, { view: window, clientX: 60, clientY: 80 });
      });
      expect(content.getNode(diamondId)!.x).not.toBe(200);
    });
  });

  describe("dragging to the edge of the canvas", () => {
    let rectSpy: jest.SpyInstance;
    beforeEach(() => {
      jest.useFakeTimers();
      rectSpy = jest.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        { x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect);
    });
    afterEach(() => {
      rectSpy.mockRestore();
      jest.useRealTimers();
    });

    it("doesn't pan the view, and keeps the shape inside the top edge", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const viewport = container.querySelector(".react-flow__viewport") as HTMLElement;
      const before = viewport.style.transform;
      act(() => {
        fireEvent.mouseDown(nodeElt(container, rectId), { button: 0, view: window, clientX: 20, clientY: 30 });
        fireEvent.mouseMove(window, { view: window, clientX: 40, clientY: 2 });
      });
      act(() => { jest.advanceTimersByTime(500); });
      act(() => { fireEvent.mouseUp(window, { view: window, clientX: 40, clientY: 2 }); });
      expect(viewport.style.transform).toBe(before);
      // Stopped at the top, far enough in that its selection border isn't cut off, and moved
      // right as far as the pointer did. The dragged-selection test below checks the left edge.
      const rect = content.getNode(rectId)!;
      expect([rect.x, rect.y]).toEqual([30, kSelectionMargin]);
    });

    it("keeps the shape inside the right and bottom edges", () => {
      const width = jest.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
      const height = jest.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => {
        fireEvent.mouseDown(nodeElt(container, rectId), { button: 0, view: window, clientX: 20, clientY: 30 });
        fireEvent.mouseMove(window, { view: window, clientX: 900, clientY: 700 });
      });
      act(() => { fireEvent.mouseUp(window, { view: window, clientX: 900, clientY: 700 }); });
      // The rectangle is 120 by 60.
      const rect = content.getNode(rectId)!;
      expect([rect.x, rect.y]).toEqual([400 - kSelectionMargin - 120, 300 - kSelectionMargin - 60]);
      width.mockRestore(); height.mockRestore();
    });

    it("stops a dragged selection at the edge without changing its arrangement", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      act(() => {
        fireEvent.mouseDown(nodeElt(container, rectId), { button: 0, view: window, clientX: 20, clientY: 30 });
        fireEvent.mouseMove(window, { view: window, clientX: 2, clientY: 30 });
      });
      act(() => { fireEvent.mouseUp(window, { view: window, clientX: 2, clientY: 30 }); });
      const rect = content.getNode(rectId)!;
      const diamond = content.getNode(diamondId)!;
      expect(rect.x).toBe(kSelectionMargin);
      // The diamond started 190 to the right of the rectangle, and still is.
      expect(diamond.x - rect.x).toBe(190);
    });

    it("stops a dragged selection at the right and bottom edges by its outermost shape", () => {
      const width = jest.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
      const height = jest.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      act(() => {
        fireEvent.mouseDown(nodeElt(container, rectId), { button: 0, view: window, clientX: 20, clientY: 30 });
        fireEvent.mouseMove(window, { view: window, clientX: 900, clientY: 700 });
      });
      act(() => { fireEvent.mouseUp(window, { view: window, clientX: 900, clientY: 700 }); });
      const rect = content.getNode(rectId)!;
      const diamond = content.getNode(diamondId)!;
      // The diamond (120 by 80) is the rightmost and lowest shape, so it sets the stop.
      expect([diamond.x, diamond.y]).toEqual([400 - kSelectionMargin - 120, 300 - kSelectionMargin - 80]);
      expect([diamond.x - rect.x, diamond.y - rect.y]).toEqual([190, 0]);
      width.mockRestore(); height.mockRestore();
    });
  });

  describe("delete keys", () => {
    const canvas = (container: HTMLElement) =>
      container.querySelector(".flowchart-canvas") as HTMLElement;

    it.each(["Delete", "Backspace"])("%s deletes the selected shapes", key => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId]); });
      const event = new KeyboardEvent("keydown",
        { key, keyCode: key === "Delete" ? 46 : 8, bubbles: true, cancelable: true });
      act(() => { canvas(container).dispatchEvent(event); });
      expect(content.nodeList.map(n => n.id)).toEqual([diamondId]);
      expect(event.defaultPrevented).toBe(true);
    });

    it("does nothing, and leaves the key's default action alone, when nothing is selected", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const event = new KeyboardEvent("keydown",
        { key: "Backspace", keyCode: 8, bubbles: true, cancelable: true });
      canvas(container).dispatchEvent(event);
      expect(content.nodes.size).toBe(2);
      expect(event.defaultPrevented).toBe(false);
    });

    it("ignores the keys in a read-only copy", () => {
      content.setSelectedIds([rectId]);
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} readOnly={true} />);
      fireEvent.keyDown(canvas(container), { key: "Delete", keyCode: 46 });
      expect(content.nodes.size).toBe(2);
    });

    it("ignores the keys outside the canvas, such as in the title area", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId]); });
      fireEvent.keyDown(container.querySelector(".title-area")!, { key: "Backspace", keyCode: 8 });
      expect(content.nodes.size).toBe(2);
    });
  });

  describe("read-only", () => {
    it("hides the selection and can't be selected or dragged", () => {
      content.setSelectedIds([rectId]);
      const {container, queryByTestId} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} readOnly={true} />);
      expect(queryByTestId("flowchart-selection-box")).toBeNull();
      const node = nodeElt(container, rectId);
      expect(node).not.toHaveClass("selectable");
      // React Flow marks a draggable node with its "nopan" class.
      expect(node).not.toHaveClass("nopan");
      expect(nodeElt(render(<FlowchartToolComponent {...defaultProps} {...{model}} />).container, rectId))
        .toHaveClass("nopan");
    });

    it("leaves the default action of the multi-selection keys alone", () => {
      render(<FlowchartToolComponent {...defaultProps} {...{model}} readOnly={true} />);
      const event = new KeyboardEvent("keydown",
        { key: "Shift", code: "ShiftLeft", shiftKey: true, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      fireEvent.keyUp(document.body, { key: "Shift", code: "ShiftLeft" });
    });

    it("leaves the model's selection alone when its canvas is clicked", () => {
      content.setSelectedIds([rectId]);
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} readOnly={true} />);
      const pane = container.querySelector(".react-flow__pane")!;
      fireEvent.mouseDown(pane, { button: 0 });
      fireEvent.mouseUp(pane, { button: 0 });
      fireEvent.click(pane);
      expect(content.selection).toEqual(new Set([rectId]));
    });
  });

  describe("labels", () => {
    const canvas = (container: HTMLElement) =>
      container.querySelector(".flowchart-canvas") as HTMLElement;
    const textBox = (container: HTMLElement) =>
      container.querySelector(".flowchart-label-editor") as HTMLTextAreaElement | null;
    const pressEnter = (el: HTMLElement) => {
      const event = new KeyboardEvent("keydown",
        { key: "Enter", keyCode: 13, bubbles: true, cancelable: true });
      act(() => { el.dispatchEvent(event); });
      return event;
    };
    const editByDoubleClick = (container: HTMLElement, id: string) => {
      act(() => { fireEvent.doubleClick(nodeElt(container, id)); });
      return textBox(container)!;
    };

    it("starts editing a shape's label when the shape is double-clicked, and selects it", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId]); });
      const box = editByDoubleClick(container, diamondId);
      expect(nodeElt(container, diamondId)).toContainElement(box);
      expect(box).toHaveFocus();
      expect(content.selection).toEqual(new Set([diamondId]));
    });

    it("starts editing when Enter is pressed with one shape selected, and not with none or two", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      expect(pressEnter(canvas(container)).defaultPrevented).toBe(false);
      expect(textBox(container)).toBeNull();
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      expect(pressEnter(canvas(container)).defaultPrevented).toBe(false);
      expect(textBox(container)).toBeNull();

      act(() => { content.setSelectedIds([rectId]); });
      expect(pressEnter(canvas(container)).defaultPrevented).toBe(true);
      expect(nodeElt(container, rectId)).toContainElement(textBox(container));
    });

    it("grows the shape while typing, then saves the text and size in one action on Enter", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const spy = jest.spyOn(content, "setNodeLabel");
      const box = editByDoubleClick(container, rectId);
      const longText = "Read the sensor value from the pin and save it";
      act(() => { fireEvent.change(box, { target: { value: longText } }); });
      const node = nodeElt(container, rectId).querySelector(".flowchart-node") as HTMLElement;
      const size = { width: parseFloat(node.style.width), height: parseFloat(node.style.height) };
      expect(size.width).toBeGreaterThan(120);
      expect(size.height).toBeGreaterThan(60);
      expect(content.getNode(rectId)!.text).toBe("");

      act(() => { fireEvent.keyDown(box, { key: "Enter" }); });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(content.getNode(rectId)).toMatchObject({ text: longText, ...size });
      expect(textBox(container)).toBeNull();
      expect(canvas(container)).toHaveFocus();
      spy.mockRestore();
    });

    it("keeps line breaks but tidies extra spaces and blank lines at the ends when saving", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const box = editByDoubleClick(container, rectId);
      act(() => { fireEvent.change(box, { target: { value: "\n  Is x\n >   5? \n" } }); });
      act(() => { fireEvent.blur(box); });
      expect(content.getNode(rectId)!.text).toBe("Is x\n> 5?");
      // Two lines of text, each on its own line of the label.
      const tspans = nodeElt(container, rectId).querySelectorAll(".flowchart-label tspan");
      expect(Array.from(tspans).map(t => t.textContent)).toEqual(["Is x", "> 5?"]);
    });

    it("cancels the edit on Escape, leaving the label and size alone", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setNodeLabel(rectId, "Start", { width: 120, height: 60 }); });
      const box = editByDoubleClick(container, rectId);
      act(() => { fireEvent.change(box, { target: { value: "Something much longer than before" } }); });
      act(() => { fireEvent.keyDown(box, { key: "Escape" }); });
      expect(textBox(container)).toBeNull();
      expect(content.getNode(rectId)).toMatchObject({ text: "Start", width: 120, height: 60 });
      expect(canvas(container)).toHaveFocus();
    });

    it("saves when the text box loses focus or the canvas is pressed", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      let box = editByDoubleClick(container, rectId);
      act(() => { fireEvent.change(box, { target: { value: "One" } }); });
      act(() => { fireEvent.blur(box); });
      expect(content.getNode(rectId)!.text).toBe("One");

      box = editByDoubleClick(container, diamondId);
      act(() => { fireEvent.change(box, { target: { value: "Two?" } }); });
      act(() => { fireEvent.mouseDown(container.querySelector(".react-flow__pane")!, { button: 0 }); });
      expect(content.getNode(diamondId)!.text).toBe("Two?");
      expect(textBox(container)).toBeNull();
    });

    it("doesn't change the document when the text is unchanged", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const spy = jest.spyOn(content, "setNodeLabel");
      const box = editByDoubleClick(container, rectId);
      act(() => { fireEvent.keyDown(box, { key: "Enter" }); });
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it("doesn't write over another user's change when the edit changed nothing", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setNodeLabel(rectId, "Start", { width: 120, height: 60 }); });
      const box = editByDoubleClick(container, rectId);
      act(() => { content.setNodeLabel(rectId, "Finish", { width: 120, height: 60 }); });
      act(() => { fireEvent.blur(box); });
      expect(content.getNode(rectId)!.text).toBe("Finish");
    });

    it("doesn't delete the shape when Backspace or Delete is typed in the text box", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const box = editByDoubleClick(container, rectId);
      fireEvent.keyDown(box, { key: "Backspace", keyCode: 8 });
      fireEvent.keyDown(box, { key: "Delete", keyCode: 46 });
      expect(content.nodes.size).toBe(2);
      expect(textBox(container)).toBe(box);
    });

    it("keeps editing when the text box is double-clicked to select a word", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const box = editByDoubleClick(container, rectId);
      act(() => { fireEvent.change(box, { target: { value: "Typed so far" } }); });
      // All the events a double-click sends, so the press handler sees them too.
      act(() => {
        [1, 2].forEach(() => {
          fireEvent.mouseDown(box, { button: 0 });
          fireEvent.mouseUp(box, { button: 0 });
          fireEvent.click(box);
        });
        fireEvent.doubleClick(box);
      });
      expect(textBox(container)).toBe(box);
      act(() => { fireEvent.keyDown(box, { key: "Enter" }); });
      expect(content.getNode(rectId)!.text).toBe("Typed so far");
    });

    it("ends the edit when the shape is removed, such as by undo", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const before = getSnapshot(content.nodes);
      editByDoubleClick(container, rectId);
      act(() => { content.deleteNodes([rectId]); });
      expect(textBox(container)).toBeNull();
      expect(canvas(container)).toHaveFocus();
      // Redo would bring the same shape back; the edit stays over.
      act(() => { applySnapshot(content.nodes, before); });
      expect(content.getNode(rectId)).toBeDefined();
      expect(textBox(container)).toBeNull();
    });

    it("can't be edited in a read-only copy", () => {
      content.setSelectedIds([rectId]);
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} readOnly={true} />);
      act(() => { fireEvent.doubleClick(nodeElt(container, rectId)); });
      pressEnter(canvas(container));
      expect(textBox(container)).toBeNull();
    });
  });

  it("leaves the default action of Space and Backspace alone elsewhere on the page", () => {
    render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    [" ", "Backspace"].forEach(key => {
      const event = new KeyboardEvent("keydown",
        { key, code: key === " " ? "Space" : key, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });
  });

  it("gives each instance its own React Flow id", () => {
    const {container} = render(
      <>
        <FlowchartToolComponent {...defaultProps} {...{model}} />
        <FlowchartToolComponent {...defaultProps} {...{model}} />
      </>
    );
    const ids = Array.from(container.querySelectorAll("[data-testid='rf__wrapper']")).map(el => el.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("renders an editable tile title", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    expect(container.querySelector(".title-area")).toBeInTheDocument();
  });
});
