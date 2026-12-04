import { act, fireEvent, render as rtlRender } from "@testing-library/react";
import { Provider } from "mobx-react";
import React from "react";
import { ITileApi } from "../../../components/tiles/tile-api";
import { specStores } from "../../../models/stores/spec-stores";
import { TileModel } from "../../../models/tiles/tile-model";
import { defaultFlowchartContent, FlowchartContentModelType } from "../models/flowchart-content";
import { FlowchartToolComponent } from "./flowchart-tile";

// The flowchart tile needs to be registered so the TileModel.create
// knows it is a supported tile type
import "../flowchart-registration";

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

/**
 * jsdom has no layout, so give the canvas a 400 by 300 size and each shape 120 by 60. React Flow
 * reads sizes from offsetWidth/offsetHeight and the canvas's place on the page from
 * getBoundingClientRect. Returns a function that removes the mocks.
 */
function mockLayout() {
  const isShape = (el: HTMLElement) => el.classList.contains("react-flow__node");
  const spies = [
    jest.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      { x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect),
    jest.spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockImplementation(function(this: HTMLElement) { return isShape(this) ? 120 : 400; }),
    jest.spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(function(this: HTMLElement) { return isShape(this) ? 60 : 300; })
  ];
  return () => spies.forEach(spy => spy.mockRestore());
}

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
    expect(content.hasSelection).toBe(true);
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
    expect(content.selectedIds).toEqual(new Set([rectId]));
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

  it("doesn't save a move when a shape is clicked without moving", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    const spy = jest.spyOn(content, "moveNodes");
    const node = nodeElt(container, rectId);
    act(() => {
      fireEvent.mouseDown(node, { button: 0, view: window, clientX: 20, clientY: 30 });
      fireEvent.mouseUp(node, { button: 0, view: window, clientX: 20, clientY: 30 });
    });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  describe("selection with a modifier key", () => {
    // React Flow tracks the modifier from keydown/keyup on the document, and CLUE from the press.
    const flagFor = (key: string) => key === "Shift" ? "shiftKey" : key === "Meta" ? "metaKey" : "ctrlKey";
    const withKey = (key: string, fn: () => void) => {
      const code = key === "Shift" ? "ShiftLeft" : key === "Meta" ? "MetaLeft" : "ControlLeft";
      act(() => { fireEvent.keyDown(document, { key, code, [flagFor(key)]: true }); });
      fn();
      act(() => { fireEvent.keyUp(document, { key, code }); });
    };
    const click = (el: Element, init: object = {}) => act(() => {
      fireEvent.mouseDown(el, { button: 0, view: window, ...init });
      fireEvent.mouseUp(el, { button: 0, view: window, ...init });
      fireEvent.click(el, init);
    });

    it.each(["Shift", "Meta", "Control"])("%s-click adds a shape to the selection", key => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId]); });
      withKey(key, () => click(nodeElt(container, diamondId), { [flagFor(key)]: true }));
      expect(content.selectedIds).toEqual(new Set([rectId, diamondId]));
    });

    it("Shift-click takes a selected shape out of the selection", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId, diamondId]); });
      withKey("Shift", () => click(nodeElt(container, rectId), { shiftKey: true }));
      expect(content.selectedIds).toEqual(new Set([diamondId]));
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
    // React Flow needs the canvas's bounds and each shape's size to tell what is in the box.
    let restoreLayout: () => void;
    beforeEach(() => { restoreLayout = mockLayout(); });
    afterEach(() => restoreLayout());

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
      expect(content.selectedIds).toEqual(new Set([rectId]));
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
      expect(content.selectedIds).toEqual(new Set([rectId]));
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

  it("shows zoom and fit-view controls, also in a read-only copy", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} readOnly={true} />);
    expect(container.querySelector(".react-flow__controls-zoomin")).toBeInTheDocument();
    expect(container.querySelector(".react-flow__controls-zoomout")).toBeInTheDocument();
    expect(container.querySelector(".react-flow__controls-fitview")).toBeInTheDocument();
  });

  describe("view", () => {
    let restoreLayout: () => void;
    beforeEach(() => { restoreLayout = mockLayout(); });
    afterEach(() => restoreLayout());

    // The view's pan and zoom, from the viewport's transform: [x, y, zoom].
    const viewOf = (container: HTMLElement) => {
      const transform = (container.querySelector(".react-flow__viewport") as HTMLElement).style.transform;
      return transform.match(/-?[\d.]+/g)!.map(Number);
    };

    it("starts at the top left at full size when every shape is in view", () => {
      const {container} = render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      expect(viewOf(container)).toEqual([0, 0, 1]);
    });

    it("fits the view on load when a shape would start out of view", () => {
      act(() => { content.moveNodes([{ id: diamondId, x: 1500, y: 20 }]); });
      const {container} = render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const [, , zoom] = viewOf(container);
      expect(zoom).toBeLessThan(1);
    });

    it("doesn't zoom in past full size when it fits the view on load", () => {
      // One small shape just past the right edge, so fitting it would otherwise zoom in.
      act(() => {
        content.deleteNodes([rectId]);
        content.moveNodes([{ id: diamondId, x: 350, y: 20 }]);
      });
      const {container} = render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const [x, , zoom] = viewOf(container);
      expect(zoom).toBe(1);
      expect(x).toBeLessThan(0);
    });

    it("fits the view only on load, not when a shape is moved out of view later", () => {
      const {container} = render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.moveNodes([{ id: diamondId, x: 1500, y: 20 }]); });
      expect(viewOf(container)).toEqual([0, 0, 1]);
    });

    it("fits shapes spread far apart when the fit-view button is clicked", () => {
      const {container} = render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      // Over 1500px apart, which needs a zoom well below React Flow's default minimum of 0.5.
      act(() => { content.moveNodes([{ id: diamondId, x: 1500, y: 20 }]); });
      act(() => { fireEvent.click(container.querySelector(".react-flow__controls-fitview")!); });
      const [, , zoom] = viewOf(container);
      expect(zoom).toBeLessThan(0.5);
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
