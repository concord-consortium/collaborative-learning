import { act, fireEvent, render as rtlRender } from "@testing-library/react";
import { Provider } from "mobx-react";
import React from "react";
import { ITileApi } from "../../components/tiles/tile-api";
import { specStores } from "../../models/stores/spec-stores";
import { TileModel } from "../../models/tiles/tile-model";
import { defaultFlowchartContent, FlowchartContentModelType } from "./flowchart-content";
import { FlowchartToolComponent } from "./flowchart-tile";

// The flowchart tile needs to be registered so the TileModel.create
// knows it is a supported tile type
import "./flowchart-registration";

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
    act(() => { content.moveNode(rectId, 50, 60); });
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
    expect(content.selection).toEqual([rectId]);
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
      expect(content.nodes.map(n => n.id)).toEqual([diamondId]);
      expect(event.defaultPrevented).toBe(true);
    });

    it("does nothing, and leaves the key's default action alone, when nothing is selected", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      const event = new KeyboardEvent("keydown",
        { key: "Backspace", keyCode: 8, bubbles: true, cancelable: true });
      canvas(container).dispatchEvent(event);
      expect(content.nodes.length).toBe(2);
      expect(event.defaultPrevented).toBe(false);
    });

    it("ignores the keys in a read-only copy", () => {
      content.setSelectedIds([rectId]);
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} readOnly={true} />);
      fireEvent.keyDown(canvas(container), { key: "Delete", keyCode: 46 });
      expect(content.nodes.length).toBe(2);
    });

    it("doesn't delete shapes when Backspace is typed in the title", () => {
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
      act(() => { content.setSelectedIds([rectId]); });
      fireEvent.keyDown(container.querySelector(".title-area")!, { key: "Backspace", keyCode: 8 });
      expect(content.nodes.length).toBe(2);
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
      expect(node).not.toHaveClass("draggable");
    });

    it("leaves the model's selection alone when its canvas is clicked", () => {
      content.setSelectedIds([rectId]);
      const {container} =
        render(<FlowchartToolComponent {...defaultProps} {...{model}} readOnly={true} />);
      const pane = container.querySelector(".react-flow__pane")!;
      fireEvent.mouseDown(pane, { button: 0 });
      fireEvent.mouseUp(pane, { button: 0 });
      fireEvent.click(pane);
      expect(content.selection).toEqual([rectId]);
    });
  });

  it("does not make shapes keyboard tab stops", () => {
    const {container} =
      render(<FlowchartToolComponent {...defaultProps} {...{model}} />);
    const node = nodeElt(container, rectId);
    expect(node).not.toHaveAttribute("tabindex");
    expect(node).not.toHaveAttribute("role", "button");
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
