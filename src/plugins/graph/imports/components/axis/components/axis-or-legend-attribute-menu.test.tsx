import React from "react";
import { render, screen } from "@testing-library/react";
import { AxisOrLegendAttributeMenu } from "./axis-or-legend-attribute-menu";
import { DataConfigurationContext } from "../../../../hooks/use-data-configuration-context";
import { GraphSettingsContext, kDefaultGraphSettings } from "../../../../hooks/use-graph-settings-context";
import { ReadOnlyContext } from "../../../../../../components/document/read-only-context";

describe("AxisOrLegendAttributeMenu", () => {
  it("offers the dataset's other attributes but not its hidden ones", () => {
    const attributes = [
      { id: "att1", name: "Height" }, { id: "att2", name: "Weight" }, { id: "att3", name: "recordId", hidden: true }
    ];
    const dataConfig = {
      dataset: {
        attrFromID: (id: string) => attributes.find(attr => attr.id === id),
        attributes,
        isAttributeSelected: () => false,
      },
      attributeID: () => "att1",
      yAttributeDescriptions: [],
      attributeTypeForID: () => "numeric",
      onAction: () => undefined,
    } as any;
    // The menu list is portaled into the graph's canvas area.
    const portal = document.createElement("div");
    document.body.appendChild(portal);
    render(
      <GraphSettingsContext.Provider value={kDefaultGraphSettings}>
        <DataConfigurationContext.Provider value={dataConfig}>
          <ReadOnlyContext.Provider value={false}>
            <AxisOrLegendAttributeMenu
              place="bottom" attributeId="att1" target={null} parent={portal} portal={portal}
              onChangeAttribute={jest.fn()} onRemoveAttribute={jest.fn()} onTreatAttributeAs={jest.fn()}
            />
          </ReadOnlyContext.Provider>
        </DataConfigurationContext.Provider>
      </GraphSettingsContext.Provider>
    );
    // The menu list is rendered while closed, just not shown.
    const items = screen.getAllByRole("menuitem", { hidden: true }).map(item => item.textContent);
    expect(items).toContain("Weight");
    expect(items).not.toContain("recordId");
  });
});
