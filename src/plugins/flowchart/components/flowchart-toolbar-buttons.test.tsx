import { act, fireEvent, render, waitFor } from "@testing-library/react";
import React from "react";
import { ReactFlow, ReactFlowProvider } from "reactflow";
import { getToolbarButtonInfo } from "../../../components/toolbar/toolbar-button-manager";
import { defaultFlowchartContent, FlowchartContentModelType } from "../models/flowchart-content";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import { kFlowchartMaxZoom, kFlowchartMinZoom, kFlowchartNewNodeOrigin } from "../flowchart-types";
import {
  BothArrowsWireButton, DeleteButton, DiamondButton, EndArrowWireButton, FitAllButton, PlainWireButton,
  RectangleButton, SelectButton, ZoomInButton, ZoomOutButton
} from "./flowchart-toolbar-buttons";
import { mockReactFlowLayout, stubReactFlowMeasuring } from "../../../test/react-flow-layout";
import "../flowchart-registration";

stubReactFlowMeasuring();

// These tiles aren't in a document, so the real logger would warn about each one.
jest.mock("../flowchart-logging", () => ({ logFlowchartEvent: jest.fn() }));

describe("Flowchart toolbar buttons", () => {
  let content: FlowchartContentModelType;

  beforeEach(() => {
    content = defaultFlowchartContent();
  });

  const renderButtons = () => render(
    <FlowchartContentModelContext.Provider value={content}>
      <ReactFlowProvider>
        <SelectButton name="select" />
        <RectangleButton name="rectangle" />
        <DiamondButton name="diamond" />
        <PlainWireButton name="wire" />
        <EndArrowWireButton name="wire-end-arrow" />
        <BothArrowsWireButton name="wire-both-arrows" />
        <DeleteButton name="delete" />
      </ReactFlowProvider>
    </FlowchartContentModelContext.Provider>
  );

  const button = (container: HTMLElement, name: string) =>
    container.querySelector(`button.${name}`) as HTMLButtonElement;

  it("are registered for the flowchart toolbar", () => {
    const names = ["select", "rectangle", "diamond", "wire", "wire-end-arrow", "wire-both-arrows",
      "zoom-in", "zoom-out", "fit-all", "delete"];
    names.forEach(name => {
      expect(getToolbarButtonInfo("flowchart", name)).toBeDefined();
    });
  });

  it("puts Select first in the default toolbar", () => {
    const appConfig = require("../../../clue/app-config.json");
    expect(appConfig.config.settings.flowchart.tools[0]).toBe("select");
  });

  it("shows Select on while no wire tool is in use, and puts a wire tool away", () => {
    const { container } = renderButtons();
    const select = button(container, "select");
    expect(select).toHaveClass("selected");

    act(() => { fireEvent.click(button(container, "wire-end-arrow")); });
    expect(content.wireTool).toBe("end");
    expect(select).not.toHaveClass("selected");

    act(() => { fireEvent.click(select); });
    expect(content.wireTool).toBeUndefined();
    expect(select).toHaveClass("selected");
  });

  it("adds a rectangle and a diamond", () => {
    const { container } = renderButtons();
    fireEvent.click(button(container, "rectangle"));
    fireEvent.click(button(container, "diamond"));
    expect(content.nodeList.map(n => n.shape)).toEqual(["rectangle", "diamond"]);
  });

  it("selects only the new shape, so dragging it moves only it", () => {
    const selected = content.addNode("rectangle", { x: 200, y: 100 }).id;
    content.setSelectedIds([selected]);
    const { container } = renderButtons();
    fireEvent.click(button(container, "diamond"));
    expect(content.nodes.size).toBe(2);
    const added = content.nodeList.find(n => n.id !== selected)!;
    expect(content.selectedIds).toEqual(new Set([added.id]));
  });

  it("disables delete until a shape is selected, then deletes the selection", () => {
    const keep = content.addNode("rectangle").id;
    const remove = content.addNode("diamond").id;
    const { container } = renderButtons();
    const deleteButton = button(container, "delete");
    expect(deleteButton).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(deleteButton);
    expect(content.nodes.size).toBe(2);

    act(() => { content.setSelectedIds([remove]); });
    expect(deleteButton).not.toHaveAttribute("aria-disabled");

    expect(content.nodeList.map(n => n.id)).toEqual([keep, remove]);
    fireEvent.click(deleteButton);
    expect(content.nodeList.map(n => n.id)).toEqual([keep]);
    expect(deleteButton).toHaveAttribute("aria-disabled", "true");
  });

  it("picks the wire tool for each kind of wire, and puts it away when clicked again", () => {
    const { container } = renderButtons();
    const tools = [["wire", "none"], ["wire-end-arrow", "end"], ["wire-both-arrows", "both"]] as const;
    tools.forEach(([name, arrows]) => {
      act(() => { fireEvent.click(button(container, name)); });
      expect(content.wireTool).toBe(arrows);
      expect(button(container, name)).toHaveAttribute("aria-pressed", "true");
    });
    act(() => { fireEvent.click(button(container, "wire-both-arrows")); });
    expect(content.wireTool).toBeUndefined();
    expect(button(container, "wire-both-arrows")).toHaveAttribute("aria-pressed", "false");
  });

  it("clears the selection when a wire tool is picked", () => {
    content.setSelectedIds([content.addNode("rectangle").id]);
    const { container } = renderButtons();
    act(() => { fireEvent.click(button(container, "wire")); });
    expect(content.hasSelection).toBe(false);
  });

  it("puts the wire tool away when a shape is added, so the new shape can be dragged", () => {
    content.setWireTool("end");
    const { container } = renderButtons();
    act(() => { fireEvent.click(button(container, "rectangle")); });
    expect(content.wireTool).toBeUndefined();
  });

  describe("zoom", () => {
    beforeEach(() => mockReactFlowLayout());
    afterEach(() => jest.restoreAllMocks());

    // The buttons share React Flow's store with a flowchart of the content's shapes, as in the tile.
    const renderZoom = () => render(
      <FlowchartContentModelContext.Provider value={content}>
        <ReactFlowProvider>
          <ReactFlow minZoom={kFlowchartMinZoom} maxZoom={kFlowchartMaxZoom} edges={[]}
            nodes={content.nodeList.map(n => ({ id: n.id, position: { x: n.x, y: n.y }, data: {} }))} />
          <ZoomInButton name="zoom-in" />
          <ZoomOutButton name="zoom-out" />
          <FitAllButton name="fit-all" />
          <RectangleButton name="rectangle" />
        </ReactFlowProvider>
      </FlowchartContentModelContext.Provider>
    );
    const zoomOf = (container: HTMLElement) => Number(
      (container.querySelector(".react-flow__viewport") as HTMLElement).style.transform.match(/scale\(([\d.]+)\)/)![1]);
    // React Flow zooms through a d3 transition, which lands a frame later even with no duration, so
    // each click waits for its zoom. A disabled button doesn't zoom.
    const clickTimes = async (container: HTMLElement, name: string, times: number) => {
      for (let i = 0; i < times; i++) {
        const before = zoomOf(container);
        const enabled = !button(container, name).hasAttribute("aria-disabled");
        act(() => { fireEvent.click(button(container, name)); });
        if (enabled) await waitFor(() => expect(zoomOf(container)).not.toBe(before));
      }
    };

    it("zooms in and out by a tenth, stopping at the limits", async () => {
      const { container } = renderZoom();
      await clickTimes(container, "zoom-in", 1);
      expect(zoomOf(container)).toBe(1.1);
      await clickTimes(container, "zoom-in", 12);
      expect(zoomOf(container)).toBe(2);
      expect(button(container, "zoom-in")).toHaveAttribute("aria-disabled", "true");
      await clickTimes(container, "zoom-out", 25);
      expect(zoomOf(container)).toBe(0.1);
      expect(button(container, "zoom-out")).toHaveAttribute("aria-disabled", "true");
    });

    it("says why a disabled zoom button does nothing", async () => {
      const { container, getByRole } = renderZoom();
      act(() => { fireEvent.click(button(container, "fit-all")); });
      expect(getByRole("status")).toHaveTextContent("Add a shape to enable this action");
      await clickTimes(container, "zoom-in", 11);
      expect(container).toHaveTextContent("Already zoomed in all the way");
      await clickTimes(container, "zoom-out", 20);
      expect(container).toHaveTextContent("Already zoomed out all the way");
    });

    it("keeps each added shape in view when zoomed in, where fewer fit down the diagonal", async () => {
      const { container } = renderZoom();
      await clickTimes(container, "zoom-in", 10);
      for (let i = 0; i < 7; i++) {
        act(() => { fireEvent.click(button(container, "rectangle")); });
      }
      // At twice the size, the 400 by 300 canvas shows 200 by 150.
      content.nodeList.forEach(node => {
        expect(node.x + node.width).toBeLessThanOrEqual(200);
        expect(node.y + node.height).toBeLessThanOrEqual(150);
      });
    });

    it("disables Fit all until there is a shape", () => {
      const { container } = renderZoom();
      expect(button(container, "fit-all")).toHaveAttribute("aria-disabled", "true");
      act(() => { content.addNode("rectangle"); });
      expect(button(container, "fit-all")).not.toHaveAttribute("aria-disabled");
    });

    it("fits the shapes without zooming in past full size", () => {
      content.addNode("rectangle", { x: 10, y: 20 });
      const { container } = renderZoom();
      act(() => { fireEvent.click(button(container, "fit-all")); });
      expect(zoomOf(container)).toBe(1);
    });

    it("fits shapes spread far apart, zooming out past React Flow's default limit", () => {
      content.addNode("rectangle", { x: 10, y: 20 });
      content.addNode("rectangle", { x: 1500, y: 20 });
      const { container } = renderZoom();
      act(() => { fireEvent.click(button(container, "fit-all")); });
      expect(zoomOf(container)).toBeLessThan(0.5);
    });

    it("adds a shape down from the top left of the view, after the view has moved", () => {
      content.addNode("rectangle", { x: 1000, y: 800 });
      const { container } = renderZoom();
      act(() => { fireEvent.click(button(container, "fit-all")); });
      const [tx, ty, zoom] = (container.querySelector(".react-flow__viewport") as HTMLElement).style.transform
        .match(/-?[\d.]+/g)!.map(Number);
      act(() => { fireEvent.click(button(container, "rectangle")); });
      const added = content.nodeList[1];
      expect({ x: added.x, y: added.y }).toEqual({
        x: Math.round(-tx / zoom) + kFlowchartNewNodeOrigin.x, y: Math.round(-ty / zoom) + kFlowchartNewNodeOrigin.y
      });
      expect(added.x).toBeGreaterThan(500);
    });
  });
});
