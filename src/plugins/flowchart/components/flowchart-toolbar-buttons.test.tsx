import { act, fireEvent, render } from "@testing-library/react";
import React from "react";
import { getToolbarButtonInfo } from "../../../components/toolbar/toolbar-button-manager";
import { defaultFlowchartContent, FlowchartContentModelType } from "../models/flowchart-content";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import {
  BothArrowsWireButton, DeleteButton, DiamondButton, EndArrowWireButton, PlainWireButton, RectangleButton,
  SelectButton
} from "./flowchart-toolbar-buttons";
import "../flowchart-registration";

// These tiles aren't in a document, so the real logger would warn about each one.
jest.mock("../flowchart-logging", () => ({ logFlowchartEvent: jest.fn() }));

describe("Flowchart toolbar buttons", () => {
  let content: FlowchartContentModelType;

  beforeEach(() => {
    content = defaultFlowchartContent();
  });

  const renderButtons = () => render(
    <FlowchartContentModelContext.Provider value={content}>
      <SelectButton name="select" />
      <RectangleButton name="rectangle" />
      <DiamondButton name="diamond" />
      <PlainWireButton name="wire" />
      <EndArrowWireButton name="wire-end-arrow" />
      <BothArrowsWireButton name="wire-both-arrows" />
      <DeleteButton name="delete" />
    </FlowchartContentModelContext.Provider>
  );

  const button = (container: HTMLElement, name: string) =>
    container.querySelector(`button.${name}`) as HTMLButtonElement;

  it("are registered for the flowchart toolbar", () => {
    const names = ["select", "rectangle", "diamond", "wire", "wire-end-arrow", "wire-both-arrows", "delete"];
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
});
