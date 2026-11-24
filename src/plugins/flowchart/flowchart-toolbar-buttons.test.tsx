import { act, fireEvent, render } from "@testing-library/react";
import React from "react";
import { getToolbarButtonInfo } from "../../components/toolbar/toolbar-button-manager";
import { defaultFlowchartContent, FlowchartContentModelType } from "./flowchart-content";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import { DeleteButton, DiamondButton, RectangleButton } from "./flowchart-toolbar-buttons";
import "./flowchart-registration";

describe("Flowchart toolbar buttons", () => {
  let content: FlowchartContentModelType;

  beforeEach(() => {
    content = defaultFlowchartContent();
  });

  const renderButtons = () => render(
    <FlowchartContentModelContext.Provider value={content}>
      <RectangleButton name="rectangle" />
      <DiamondButton name="diamond" />
      <DeleteButton name="delete" />
    </FlowchartContentModelContext.Provider>
  );

  const button = (container: HTMLElement, name: string) =>
    container.querySelector(`button.${name}`) as HTMLButtonElement;

  it("are registered for the flowchart toolbar", () => {
    ["rectangle", "diamond", "delete"].forEach(name => {
      expect(getToolbarButtonInfo("flowchart", name)).toBeDefined();
    });
  });

  it("adds a rectangle and a diamond", () => {
    const { container } = renderButtons();
    fireEvent.click(button(container, "rectangle"));
    fireEvent.click(button(container, "diamond"));
    expect(content.nodes.map(n => n.shape)).toEqual(["rectangle", "diamond"]);
  });

  it("disables delete until a shape is selected, then deletes the selection", () => {
    const keep = content.addNode("rectangle").id;
    const remove = content.addNode("diamond").id;
    const { container } = renderButtons();
    // The toolbar marks disabled buttons with aria-disabled so they stay keyboard-focusable.
    const deleteButton = button(container, "delete");
    expect(deleteButton).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(deleteButton);
    expect(content.nodes.length).toBe(2);

    act(() => { content.setSelectedIds([remove]); });
    expect(deleteButton).not.toHaveAttribute("aria-disabled");

    fireEvent.click(deleteButton);
    expect(content.nodes.map(n => n.id)).toEqual([keep]);
    expect(deleteButton).toHaveAttribute("aria-disabled", "true");
  });
});
