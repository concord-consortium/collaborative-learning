// The tile registration loads uPlot, which needs browser APIs that jsdom lacks
jest.mock("uplot", () => {
  return jest.fn().mockImplementation(() => ({
    setData: jest.fn(),
    setSize: jest.fn(),
    destroy: jest.fn(),
  }));
});

import { render } from "@testing-library/react";
import { DateTime } from "luxon";
import React from "react";
import { ReadOnlyContext } from "../../../components/document/read-only-context";
import { TileModelContext } from "../../../components/tiles/tile-api";
import { addAttributeToDataSet, addCasesToDataSet, DataSet } from "../../../models/data/data-set";
import { SharedDataSet } from "../../../models/shared/shared-data-set";
import { TileModel } from "../../../models/tiles/tile-model";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import { SharedSeismogram } from "../../shared-seismogram/shared-seismogram";
import { TimelineContentModel } from "../models/timeline-content";
import { EventOverlay, fanLabelCenters } from "./event-overlay";
import { HiddenEventTypesContext } from "./hidden-event-types-context";

// The timeline tile needs to be registered so TileModel.create
// knows it is a supported tile type
import "../timeline-registration";

// jsdom has no layout, so the overlay's width comes from here.
let mockWidth: number | undefined;
jest.mock("react-resize-detector", () => ({ useResizeDetector: () => ({ width: mockWidth }) }));

jest.mock("../../../models/tiles/tile-environment", () => ({
  ...jest.requireActual("../../../models/tiles/tile-environment"),
  getSharedModelManager: jest.fn()
}));

const mockedGetSharedModelManager = getSharedModelManager as jest.MockedFunction<typeof getSharedModelManager>;

describe("EventOverlay", () => {
  const dataStart = DateTime.fromISO("2026-02-01T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-05T00:00:00.000Z");
  const day = (n: number) => dataStart.plus({ hours: n * 24 });

  let dataSet: ReturnType<typeof DataSet.create>;

  beforeEach(() => {
    dataSet = DataSet.create();
    addAttributeToDataSet(dataSet, { name: "windowStart" });
    addAttributeToDataSet(dataSet, { name: "windowEnd" });
    addAttributeToDataSet(dataSet, { name: "eventType" });
    addCasesToDataSet(dataSet, [
      { windowStart: day(1).toISO()!, windowEnd: day(1.5).toISO()!, eventType: "Earthquake" },
      { windowStart: day(2).toISO()!, windowEnd: day(3).toISO()!, eventType: "Noise" }
    ]);
    const sharedDataSet = SharedDataSet.create({ dataSet });
    const sharedSeismogram = {
      station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
      startTime: dataStart,
      endTime: dataEnd,
    };
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => {
        if (type === SharedSeismogram) return [sharedSeismogram];
        if (type === SharedDataSet) return [sharedDataSet];
        return [];
      },
    } as any);
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
    mockWidth = undefined;
  });

  function renderOverlay(readOnly = false, hiddenTypes: string[] = [], creating = false) {
    const content = TimelineContentModel.create();
    content.setViewRange(dataStart, dataEnd);
    if (creating) content.startCreatingEvent();
    const model = TileModel.create({ content });
    return render(
      <ReadOnlyContext.Provider value={readOnly}>
        <TileModelContext.Provider value={model}>
          <HiddenEventTypesContext.Provider value={{ types: hiddenTypes, toggle: jest.fn() }}>
            <EventOverlay />
          </HiddenEventTypesContext.Provider>
        </TileModelContext.Provider>
      </ReadOnlyContext.Provider>
    );
  }

  it("leaves out the events whose type its pane has switched off, keeping the others' numbers", () => {
    const { container } = renderOverlay(false, ["Earthquake"]);
    expect(container.querySelectorAll(".event-overlay")).toHaveLength(1);
    expect(container.querySelector(".event-overlay")).toHaveClass("orange-event");
    const buttons = container.querySelectorAll(".event-label-button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent("2");
  });

  it("fans labels that would be drawn on one spot, keeping their shapes under them", () => {
    mockWidth = 1000;
    addCasesToDataSet(dataSet, [
      { windowStart: day(1).toISO()!, windowEnd: day(1.5).toISO()!, eventType: "Noise" }
    ]);
    const { container } = renderOverlay();
    const lefts = (selector: string) =>
      Array.from(container.querySelectorAll<HTMLElement>(selector)).map(el => el.style.left);
    expect(lefts(".event-label-button").sort())
      .toEqual(["62.5%", "calc(31.25% + 2.5px)", "calc(31.25% - 2.5px)"].sort());
    expect(lefts(".event-label-shape")).toEqual(lefts(".event-label-button"));
    // The right one of the pair is on top, so the left one keeps its sliver.
    const zOf = (left: string) => Number(Array.from(container.querySelectorAll<HTMLElement>(".event-label-button"))
      .find(el => el.style.left === left)!.style.zIndex);
    expect(zOf("calc(31.25% + 2.5px)")).toBeGreaterThan(zOf("calc(31.25% - 2.5px)"));
  });

  it("labels each event with its number and its type's shape, centered on the event", () => {
    const { container } = renderOverlay();
    const buttons = container.querySelectorAll<HTMLElement>(".event-label-button");
    const shapes = container.querySelectorAll<HTMLElement>(".event-label-shape");
    expect(buttons).toHaveLength(2);
    expect(shapes).toHaveLength(2);
    expect(buttons[1]).toHaveTextContent("2");
    expect(shapes[1].style.left).toBe("62.5%");
    expect(shapes[0].querySelector(".event-shape")).toHaveClass("blue-event");
    expect(shapes[1].querySelector(".event-shape")).toHaveClass("orange-event");
  });

  // As Prev and Next are: selecting another event would move the view away from the one being made.
  it("turns the event labels off while an event is being created", () => {
    const { container } = renderOverlay(false, [], true);
    container.querySelectorAll(".event-label-button").forEach(button => expect(button).toBeDisabled());
  });

  it("keeps the event labels out of the Tab order", () => {
    const { container } = renderOverlay();
    const buttons = container.querySelectorAll(".event-label-button");
    expect(buttons).toHaveLength(2);
    buttons.forEach(button => expect(button).toHaveAttribute("tabindex", "-1"));
  });

  it("leaves the event labels in the Tab order when read-only", () => {
    const { container } = renderOverlay(true);
    const buttons = container.querySelectorAll(".event-label-button");
    expect(buttons).toHaveLength(2);
    buttons.forEach(button => expect(button).not.toHaveAttribute("tabindex"));
  });
});

describe("fanLabelCenters", () => {
  const fan = (centers: number[]) => fanLabelCenters(centers, 1000);

  it("leaves labels 5px or more apart where they are", () => {
    expect(fan([10, 50, 100])).toEqual([10, 50, 100]);
  });

  it("spreads labels on one spot 5px apart, centered on it", () => {
    expect(fan([100, 100, 100])).toEqual([95, 100, 105]);
  });

  it("spreads by position, returning centers in the order given", () => {
    expect(fan([102, 100])).toEqual([103.5, 98.5]);
  });

  it("centers each cluster on its own", () => {
    expect(fan([50, 50, 70, 70])).toEqual([47.5, 52.5, 67.5, 72.5]);
  });

  it("doesn't slide a cluster closer than 5px to the one before", () => {
    expect(fan([50, 55, 55])).toEqual([50, 55, 60]);
  });

  // However many events share a spot, as they can across a long recording.
  it("shows five labels of a crowd and stacks the rest, none more than 10px from its spot", () => {
    const placed = fan(Array(100).fill(500));
    expect(new Set(placed).size).toBe(5);
    expect(Math.min(...placed)).toBe(490);
    expect(Math.max(...placed)).toBe(510);
  });

  it("keeps a cluster at either side of the plot inside it", () => {
    expect(fan([0, 0, 0])).toEqual([0, 5, 10]);
    expect(fan([1000, 1000, 1000])).toEqual([990, 995, 1000]);
  });
});
