// The tile registration loads uPlot, which needs browser APIs that jsdom lacks
jest.mock("uplot", () => {
  return jest.fn().mockImplementation(() => ({
    setData: jest.fn(),
    setSize: jest.fn(),
    destroy: jest.fn(),
  }));
});

import { act, fireEvent, render, screen } from "@testing-library/react";
import { DateTime } from "luxon";
import React from "react";
import Modal from "react-modal";
import { ModalProvider } from "react-modal-hook";
import { ReadOnlyContext } from "../../../components/document/read-only-context";
import { TileModelContext } from "../../../components/tiles/tile-api";
import { kAnnounceDelayMs } from "../../../hooks/use-live-announcer";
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
    const result = render(
      <ModalProvider>
        <ReadOnlyContext.Provider value={readOnly}>
          <TileModelContext.Provider value={model}>
            <HiddenEventTypesContext.Provider value={{ types: hiddenTypes, toggle: jest.fn() }}>
              <EventOverlay />
            </HiddenEventTypesContext.Provider>
          </TileModelContext.Provider>
        </ReadOnlyContext.Provider>
      </ModalProvider>
    );
    return { ...result, content };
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

  describe("stacks fanned labels", () => {
    // A short event just left of the middle of event 2, which starts before it.
    const renderEnclosed = () => {
      mockWidth = 1000;
      addCasesToDataSet(dataSet, [
        { windowStart: day(2.4).toISO()!, windowEnd: day(2.596).toISO()!, eventType: "Noise" }
      ]);
      const result = renderOverlay();
      const zOf = (number: string) => Number(Array.from(
        result.container.querySelectorAll<HTMLElement>(".event-label-button"))
        .find(el => el.textContent === number)!.style.zIndex);
      return { ...result, zOf };
    };

    it("by position, the one further right on top, whatever the events' order", () => {
      const { zOf } = renderEnclosed();
      expect(zOf("2")).toBeGreaterThan(zOf("3"));
    });

    it("with the selected label on top of them all", () => {
      const { content, zOf } = renderEnclosed();
      act(() => {
        content.selectEvent(2);
        content.setViewRange(dataStart, dataEnd);
      });
      expect(zOf("3")).toBeGreaterThan(zOf("2"));
    });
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

  // A read-only copy shares the editable pane's model.
  it("keeps the event labels off in a read-only pane while an event is being created", () => {
    const { container } = renderOverlay(true, [], true);
    container.querySelectorAll(".event-label-button").forEach(button => expect(button).toBeDisabled());
  });

  it("cancels an event being created when an event label is clicked", () => {
    const { container, content } = renderOverlay(false, [], true);
    fireEvent.click(container.querySelectorAll(".event-label-button")[1]);
    expect(content.isCreatingEvent).toBe(false);
    expect(content.selectedEventIndex).toBe(1);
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

  it("marks the selected event's band and number", () => {
    const { container, content } = renderOverlay();
    expect(container.querySelector(".selected")).toBeNull();
    act(() => content.selectEvent(1));
    expect(container.querySelector(".event-overlay.orange-event")).toHaveClass("selected");
    const label = container.querySelector(".event-label-button.orange-event");
    expect(label).toHaveClass("selected");
    expect(label).toHaveAttribute("aria-current", "true");
    act(() => content.zoom(2));
    expect(container.querySelector(".selected")).toBeNull();
  });

  describe("the selected event's delete button", () => {
    const deleteButtons = (container: HTMLElement) =>
      container.querySelectorAll<HTMLElement>(".event-delete-button");

    // The dialog portals into the body and hides the app element, which can't be the body itself.
    beforeEach(() => {
      const appElt = document.createElement("div");
      document.body.append(appElt);
      Modal.setAppElement(appElt);
    });

    const expectAtRightEdgeOf = (container: HTMLElement, bandSelector: string) => {
      const band = container.querySelector<HTMLElement>(bandSelector)!;
      expect(deleteButtons(container)).toHaveLength(1);
      expect(deleteButtons(container)[0].style.left)
        .toBe(`${parseFloat(band.style.left) + parseFloat(band.style.width)}%`);
    };

    it("sits at the selected event's right edge, and only once one is selected", () => {
      const { container, content } = renderOverlay();
      expect(deleteButtons(container)).toHaveLength(0);
      act(() => content.selectEvent(0));
      expectAtRightEdgeOf(container, ".event-overlay.blue-event");
      expect(deleteButtons(container)[0]).toHaveAccessibleName("Delete Event 1");
      act(() => content.selectEvent(1));
      expectAtRightEdgeOf(container, ".event-overlay.orange-event");
    });

    it("isn't there read-only, while an event is being created, or when its type is switched off", () => {
      const readOnly = renderOverlay(true);
      act(() => readOnly.content.selectEvent(0));
      expect(deleteButtons(readOnly.container)).toHaveLength(0);

      const creating = renderOverlay();
      act(() => { creating.content.selectEvent(0); creating.content.startCreatingEvent(); });
      expect(deleteButtons(creating.container)).toHaveLength(0);

      const { container, content } = renderOverlay(false, ["Earthquake"]);
      act(() => content.selectEvent(0));
      expect(deleteButtons(container)).toHaveLength(0);
      act(() => content.selectEvent(1));
      expect(deleteButtons(container)).toHaveLength(1);
    });

    it("asks first, then deletes the event, leaving nothing selected", async () => {
      const { container, content } = renderOverlay();
      act(() => content.selectEvent(0));
      fireEvent.click(deleteButtons(container)[0]);
      // react-modal finishes opening in a requestAnimationFrame, which jsdom backs with a timer.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      expect(screen.getByRole("dialog", { name: "Delete Event" }))
        .toHaveTextContent("You are about to delete Event 1. Are you sure?");
      fireEvent.click(screen.getByRole("button", { name: "Delete Event" }));
      expect(content.events).toHaveLength(1);
      expect(deleteButtons(container)).toHaveLength(0);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, kAnnounceDelayMs + 10)); });
      expect(container.querySelector("[aria-live='polite']")).toHaveTextContent("Event 1 deleted.");
    });
  });
});

describe("fanLabelCenters", () => {
  const fan = (centers: number[]) => fanLabelCenters(centers, 1000);

  it("leaves labels 5px or more apart where they are", () => {
    expect(fan([10, 50, 100])).toEqual([10, 50, 100]);
  });

  it("fans labels on one spot 5px apart, centered on it", () => {
    expect(fan([100, 100, 100])).toEqual([95, 100, 105]);
  });

  it("fans by position, returning centers in the order given", () => {
    expect(fan([102, 100])).toEqual([103.5, 98.5]);
  });

  // Two events with one midpoint differ by rounding that changes sign as the view moves.
  it("keeps event order for centers that differ only by rounding", () => {
    expect(fan([100 + 1e-12, 100])[0]).toBeLessThan(fan([100 + 1e-12, 100])[1]);
    expect(fan([100, 100 + 1e-12])[0]).toBeLessThan(fan([100, 100 + 1e-12])[1]);
  });

  it("centers each cluster on its own", () => {
    expect(fan([50, 50, 70, 70])).toEqual([47.5, 52.5, 67.5, 72.5]);
  });

  it("fans a cluster to one side rather than slide it closer than 5px to the one before", () => {
    expect(fan([50, 55, 55])).toEqual([50, 55, 60]);
    expect(fan([500, 505, 505, 505, 505, 505])).toEqual([500, 505, 510, 515, 520, 525]);
  });

  // However many events share a spot, as they can across a long recording.
  it("shows five labels of a crowd and stacks the rest", () => {
    const placed = fan(Array(100).fill(500));
    expect(new Set(placed).size).toBe(5);
    expect(Math.min(...placed)).toBe(490);
    expect(Math.max(...placed)).toBe(510);
  });

  it("stacks a label on the one before rather than fan it by less than 5px", () => {
    expect(fan([500, 500, 500, 500, 500, 501])).toEqual([490, 495, 500, 505, 510, 510]);
  });

  it("keeps a cluster at either side of the plot inside it", () => {
    expect(fan([0, 0, 0])).toEqual([0, 5, 10]);
    expect(fan([1000, 1000, 1000])).toEqual([990, 995, 1000]);
    expect(Math.max(...fan(Array(100).fill(0)))).toBe(20);
    expect(Math.min(...fan(Array(100).fill(1000)))).toBe(980);
  });

  it("moves the labels before a cluster at the right side along with it, keeping them 5px apart", () => {
    expect(fan([995, 1000, 1000])).toEqual([990, 995, 1000]);
    expect(fan([994, 1000, 1000, 1000])).toEqual([985, 990, 995, 1000]);
    expect(fan([990, 995, 999, 999])).toEqual([985, 990, 995, 1000]);
  });

  it("stacks at the left side of a plot too narrow to fan in", () => {
    expect(fanLabelCenters([0, 5, 10, 10], 10)).toEqual([0, 0, 5, 10]);
  });
});
