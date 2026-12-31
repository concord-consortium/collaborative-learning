// Mock uPlot — canvas won't work in jsdom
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
import { ReadOnlyContext } from "../../../components/document/read-only-context";
import { TileModelContext } from "../../../components/tiles/tile-api";
import { kAnnounceDelayMs } from "../../../hooks/use-live-announcer";
import { kTileClass, tileDomAttributes } from "../../../components/tiles/tile-dom";
import { TileModel } from "../../../models/tiles/tile-model";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import { mockPointerEvents } from "../../../test/pointer-events";
import { SharedSeismogram } from "../../shared-seismogram/shared-seismogram";
import { createEventsDataSet } from "../../shared-seismogram/events-table";
import { addCasesToDataSet } from "../../../models/data/data-set";
import { SharedDataSet } from "../../../models/shared/shared-data-set";
import {
  kMinViewRangeSeconds, kNewEventViewSeconds, TimelineContentModel, TimelineContentModelType
} from "../models/timeline-content";
import { TimelinePlot } from "./timeline-plot";

// The timeline tile needs to be registered so TileModel.create
// knows it is a supported tile type
import "../timeline-registration";

jest.mock("../../../models/tiles/tile-environment", () => ({
  ...jest.requireActual("../../../models/tiles/tile-environment"),
  getSharedModelManager: jest.fn()
}));

const mockedGetSharedModelManager = getSharedModelManager as jest.MockedFunction<typeof getSharedModelManager>;

beforeAll(mockPointerEvents);

// The zoom into a new event animates; the model tests cover that. Here the view lands at once, as it
// does for someone who asks for reduced motion.
const realMatchMedia = window.matchMedia;
beforeAll(() => { window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as any; });
afterAll(() => { window.matchMedia = realMatchMedia; });

describe("TimelinePlot", () => {
  const dataStart = DateTime.fromISO("2026-02-01T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-05T00:00:00.000Z");
  const day = (n: number) => dataStart.plus({ days: n });
  const kPlotWidth = 1000;
  let eventsTable: ReturnType<typeof SharedDataSet.create> | undefined;

  beforeEach(() => {
    eventsTable = undefined;
    const mockSharedSeismogram = {
      station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
      startTime: dataStart,
      endTime: dataEnd,
    };
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => {
        if (type === SharedSeismogram) return [mockSharedSeismogram];
        if (type === SharedDataSet) return eventsTable ? [eventsTable] : [];
        return [];
      },
    } as any);
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  function renderPlot(viewStart: DateTime, viewEnd: DateTime, { left = 0, readOnly = false } = {}) {
    const content = TimelineContentModel.create();
    content.setViewRange(viewStart, viewEnd);
    const model = TileModel.create({ content });
    const tree = (isReadOnly: boolean) => (
      <ReadOnlyContext.Provider value={isReadOnly}>
        <TileModelContext.Provider value={model}>
          {/* The plot scopes its Escape handling to the tile it is in, which TileComponent marks
              with this class and attribute (see tile-dom.ts), and to the tile's toolbar, which
              TileToolbar portals outside the tile and tags with data-tile-id. */}
          <div className={kTileClass} {...tileDomAttributes(model.id)}>
            <button type="button" data-testid="tile-control">Prev</button>
            <TimelinePlot><div className="plot-content" /></TimelinePlot>
          </div>
          <div role="toolbar" data-tile-id={model.id}>
            <button type="button" data-testid="toolbar-button">Add Time Marker</button>
          </div>
        </TileModelContext.Provider>
      </ReadOnlyContext.Provider>
    );
    const result = render(tree(readOnly));
    const getPlot = () => {
      const plot = result.container.querySelector<HTMLElement>(".timeline-plot")!;
      plot.getBoundingClientRect = () => ({
        left, right: left + kPlotWidth, width: kPlotWidth, top: 0, bottom: 100, height: 100, x: left, y: 0,
        toJSON: () => ({})
      });
      return plot;
    };
    const setReadOnly = (isReadOnly: boolean) => {
      result.rerender(tree(isReadOnly));
      return getPlot();
    };
    return { content: content as TimelineContentModelType, plot: getPlot(), setReadOnly, ...result };
  }

  function click(plot: HTMLElement, clientX: number, shiftKey = false) {
    fireEvent.pointerDown(plot, { button: 0, clientX, shiftKey });
    fireEvent.pointerUp(plot, { button: 0, clientX, shiftKey });
  }

  function drag(plot: HTMLElement, fromX: number, toX: number) {
    fireEvent.pointerDown(plot, { button: 0, clientX: fromX });
    fireEvent.pointerMove(plot, { button: 0, clientX: (fromX + toX) / 2 });
    fireEvent.pointerMove(plot, { button: 0, clientX: toX });
    fireEvent.pointerUp(plot, { button: 0, clientX: toX });
  }

  it("renders its children", () => {
    const { container } = renderPlot(dataStart, dataEnd);
    expect(container.querySelector(".timeline-plot .plot-content")).toBeInTheDocument();
  });

  describe("on an event's band", () => {
    // The view is one day over 1000px: the band from 09:00 to 12:00 spans 375px to 500px.
    beforeEach(() => {
      eventsTable = SharedDataSet.create({ dataSet: createEventsDataSet() });
      addCasesToDataSet(eventsTable.dataSet, [
        { eventType: "Earthquake", windowStart: day(0).plus({ hours: 2 }).toISO()!,
          windowEnd: day(0).plus({ hours: 3 }).toISO()! },
        { eventType: "Noise", windowStart: day(1).plus({ hours: 9 }).toISO()!,
          windowEnd: day(1).plus({ hours: 12 }).toISO()! }
      ]);
    });

    it("selects the event instead of zooming", () => {
      const { content, plot } = renderPlot(day(1), day(2));
      expect(content.selectedEventIndex).toBe(0);
      click(plot, 450);
      expect(content.selectedEventIndex).toBe(1);
      // Framed with a quarter of its 3 hours on each side, not zoomed in on the click.
      expect(content.viewRangeSeconds).toBeCloseTo(4.5 * 3600);
    });

    it("zooms out on a shift-click, even on a band", () => {
      const { content, plot } = renderPlot(day(1), day(2));
      click(plot, 450, true);
      expect(content.pickedEvent).toBeUndefined();
      expect(content.viewRangeSeconds).toBeCloseTo(48 * 3600);
    });

    // A band draws rightward from its start, so the slop is only past its end.
    it("doesn't reach a brief event from a click just before it", () => {
      addCasesToDataSet(eventsTable!.dataSet, [
        { eventType: "Earthquake", windowStart: day(1).plus({ hours: 15 }).toISO()!,
          windowEnd: day(1).plus({ hours: 15, seconds: 1 }).toISO()! }
      ]);
      const { content, plot } = renderPlot(day(1), day(2));
      click(plot, 623.5);
      expect(content.pickedEvent).toBeUndefined();
    });

    it("doesn't reach an event that ends just before the view", () => {
      addCasesToDataSet(eventsTable!.dataSet, [
        { eventType: "Earthquake", windowStart: day(1).minus({ hours: 1 }).toISO()!,
          windowEnd: day(1).minus({ seconds: 1 }).toISO()! }
      ]);
      const { content, plot } = renderPlot(day(1), day(2));
      click(plot, 0.5);
      expect(content.pickedEvent).toBeUndefined();
    });

    it("selects a brief event anywhere on the 2px its band is drawn", () => {
      addCasesToDataSet(eventsTable!.dataSet, [
        { eventType: "Earthquake", windowStart: day(1).plus({ hours: 15 }).toISO()!,
          windowEnd: day(1).plus({ hours: 15, seconds: 1 }).toISO()! }
      ]);
      const { content, plot } = renderPlot(day(1), day(2));
      click(plot, 626.5);
      expect(content.pickedEvent?.windowStart.toMillis()).toBe(day(1).plus({ hours: 15 }).toMillis());
    });

    it("zooms inside the event already selected", () => {
      const { content, plot } = renderPlot(day(1), day(2));
      click(plot, 450);
      const range = content.viewRangeSeconds!;
      click(plot, 450);
      expect(content.viewRangeSeconds).toBeCloseTo(range / 2);
      expect(content.selectedEventIndex).toBe(1);
    });

    it("zooms on a click off any band", () => {
      const { content, plot } = renderPlot(day(1), day(2));
      click(plot, 800);
      expect(content.selectedEventIndex).toBe(0);
      expect(content.viewRangeSeconds).toBeCloseTo(12 * 3600);
    });

    it("keeps the click for the new event while one is being created", () => {
      const { content, plot } = renderPlot(day(1), day(2));
      act(() => { content.startCreatingEvent(); });
      click(plot, 450);
      expect(content.selectedEventIndex).toBe(0);
      expect(content.pendingEvent).toBeDefined();
    });

    it("keeps the click for the marker while one is being placed", () => {
      const { content, plot } = renderPlot(day(1), day(2));
      act(() => { content.startPlacingMarker(); });
      click(plot, 450);
      expect(content.selectedEventIndex).toBe(0);
      expect(content.markerTime).toBeDefined();
    });
  });

  it("zooms in on a click, centered on the clicked time", () => {
    const { content, plot } = renderPlot(dataStart, dataEnd);
    click(plot, 500);
    expect(content.viewStartTime?.toISO()).toBe(day(1).toISO());
    expect(content.viewEndTime?.toISO()).toBe(day(3).toISO());
  });

  it("zooms out on a shift-click, centered on the clicked time", () => {
    const { content, plot } = renderPlot(day(2), day(3));
    click(plot, 0, true);
    expect(content.viewStartTime?.toISO()).toBe(day(1).toISO());
    expect(content.viewEndTime?.toISO()).toBe(day(3).toISO());
  });

  it("measures the clicked time from the plot's left edge", () => {
    const { content, plot } = renderPlot(dataStart, dataEnd, { left: 100 });
    click(plot, 600);
    expect(content.viewStartTime?.toISO()).toBe(day(1).toISO());
    expect(content.viewEndTime?.toISO()).toBe(day(3).toISO());
  });

  it("ignores buttons other than the primary button", () => {
    const { content, plot } = renderPlot(dataStart, dataEnd);
    fireEvent.pointerDown(plot, { button: 2, clientX: 500 });
    fireEvent.pointerUp(plot, { button: 2, clientX: 500 });
    expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    expect(content.viewEndTime?.toISO()).toBe(dataEnd.toISO());
  });

  it("pans on a drag, moving the view opposite to the pointer", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    drag(plot, 500, 250);
    expect(content.viewStartTime?.toISO()).toBe(day(1).plus({ hours: 6 }).toISO());
    expect(content.viewEndTime?.toISO()).toBe(day(2).plus({ hours: 6 }).toISO());
  });

  it("pans by the horizontal part of a diagonal drag", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    fireEvent.pointerDown(plot, { button: 0, clientX: 500, clientY: 10 });
    fireEvent.pointerMove(plot, { button: 0, clientX: 250, clientY: 90 });
    fireEvent.pointerUp(plot, { button: 0, clientX: 250, clientY: 90 });
    expect(content.viewStartTime?.toISO()).toBe(day(1).plus({ hours: 6 }).toISO());
  });

  it("saves a drag only when it ends", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    fireEvent.pointerDown(plot, { button: 0, clientX: 500 });
    fireEvent.pointerMove(plot, { button: 0, clientX: 250 });
    expect(content.viewStartTime?.toISO()).toBe(day(1).plus({ hours: 6 }).toISO());
    expect(content.viewStartTimeISO).toBe(day(1).toISO());
    fireEvent.pointerUp(plot, { button: 0, clientX: 250 });
    expect(content.viewStartTimeISO).toBe(day(1).plus({ hours: 6 }).toISO());
  });

  it("ends a drag when pointer capture is lost", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    fireEvent.pointerDown(plot, { button: 0, clientX: 500 });
    fireEvent.pointerMove(plot, { button: 0, clientX: 250 });
    fireEvent(plot, new PointerEvent("lostpointercapture", { bubbles: true }));
    expect(plot).not.toHaveClass("grabbing");
    expect(content.viewStartTimeISO).toBe(day(1).plus({ hours: 6 }).toISO());
    fireEvent.pointerMove(plot, { button: 0, clientX: 0 });
    expect(content.viewStartTime?.toISO()).toBe(day(1).plus({ hours: 6 }).toISO());
  });

  it("does not zoom when a drag is released", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    drag(plot, 500, 750);
    expect(content.viewRangeSeconds).toBeCloseTo(24 * 3600, 3);
  });

  it("treats a press that moves up to 5 pixels as a click", () => {
    const { content, plot } = renderPlot(dataStart, dataEnd);
    fireEvent.pointerDown(plot, { button: 0, clientX: 500, clientY: 50 });
    fireEvent.pointerMove(plot, { button: 0, clientX: 503, clientY: 54 });
    fireEvent.pointerUp(plot, { button: 0, clientX: 503, clientY: 54 });
    expect(content.viewRangeSeconds).toBeCloseTo(2 * 24 * 3600, 0);
  });

  it("treats a press that moves more than 5 pixels as a drag", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    fireEvent.pointerDown(plot, { button: 0, clientX: 500 });
    fireEvent.pointerMove(plot, { button: 0, clientX: 506 });
    fireEvent.pointerUp(plot, { button: 0, clientX: 506 });
    expect(content.viewRangeSeconds).toBeCloseTo(24 * 3600, 3);
    expect(content.viewStartTime! < day(1)).toBe(true);
  });

  it("treats a mostly vertical drag as a drag rather than a click", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    fireEvent.pointerDown(plot, { button: 0, clientX: 500, clientY: 20 });
    fireEvent.pointerMove(plot, { button: 0, clientX: 502, clientY: 60 });
    fireEvent.pointerUp(plot, { button: 0, clientX: 502, clientY: 60 });
    expect(content.viewRangeSeconds).toBeCloseTo(24 * 3600, 3);
  });

  it("ignores a second pointer while dragging", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    fireEvent.pointerDown(plot, { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerDown(plot, { button: 0, clientX: 100, pointerId: 2 });
    fireEvent.pointerMove(plot, { button: 0, clientX: 150, pointerId: 2 });
    expect(content.viewStartTime?.toISO()).toBe(day(1).toISO());
    fireEvent.pointerCancel(plot, { pointerId: 2 });
    fireEvent.pointerMove(plot, { button: 0, clientX: 250, pointerId: 1 });
    expect(content.viewStartTime?.toISO()).toBe(day(1).plus({ hours: 6 }).toISO());
  });

  it("ignores the release of a second pointer", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    fireEvent.pointerDown(plot, { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerDown(plot, { button: 0, clientX: 100, pointerId: 2 });
    fireEvent.pointerUp(plot, { button: 0, clientX: 100, pointerId: 2 });
    expect(content.viewRangeSeconds).toBeCloseTo(24 * 3600, 3);
    fireEvent.pointerUp(plot, { button: 0, clientX: 500, pointerId: 1 });
    expect(content.viewRangeSeconds).toBeCloseTo(12 * 3600, 3);
  });

  it("neither zooms nor pans when read-only", () => {
    const { container, content, plot } = renderPlot(day(1), day(2), { readOnly: true });
    click(plot, 500);
    drag(plot, 500, 250);
    expect(content.viewStartTime?.toISO()).toBe(day(1).toISO());
    expect(content.viewEndTime?.toISO()).toBe(day(2).toISO());
    expect(plot).not.toHaveClass("interactive");
    expect(plot).not.toHaveClass("zoom-in");
    expect(container.querySelector("[aria-live]")).toBeNull();
  });

  it("saves and ends a drag when the plot becomes read-only", () => {
    const { content, plot, setReadOnly } = renderPlot(day(1), day(2));
    fireEvent.pointerDown(plot, { button: 0, clientX: 500 });
    fireEvent.pointerMove(plot, { button: 0, clientX: 250 });
    setReadOnly(true);
    expect(content.viewStartTimeISO).toBe(day(1).plus({ hours: 6 }).toISO());

    const editablePlot = setReadOnly(false);
    expect(editablePlot).not.toHaveClass("grabbing");
    // No preview is left active, so later view changes are saved.
    content.panBy(3600);
    expect(content.viewStartTimeISO).toBe(day(1).plus({ hours: 7 }).toISO());
  });

  it("shows the zoom-in cursor, switching to zoom-out while Shift is held", () => {
    const { plot } = renderPlot(dataStart, dataEnd);
    expect(plot).toHaveClass("zoom-in");
    act(() => { fireEvent.keyDown(window, { key: "Shift", shiftKey: true }); });
    expect(plot).toHaveClass("zoom-out");
    act(() => { fireEvent.keyUp(window, { key: "Shift" }); });
    expect(plot).toHaveClass("zoom-in");
  });

  it("follows the Shift state reported by pointer moves", () => {
    const { plot } = renderPlot(dataStart, dataEnd);
    fireEvent.pointerMove(plot, { clientX: 100, shiftKey: true });
    expect(plot).toHaveClass("zoom-out");
    fireEvent.pointerMove(plot, { clientX: 100, shiftKey: false });
    expect(plot).toHaveClass("zoom-in");
  });

  it("shows the grabbing cursor while dragging", () => {
    const { plot } = renderPlot(day(1), day(2));
    fireEvent.pointerDown(plot, { button: 0, clientX: 500 });
    expect(plot).not.toHaveClass("grabbing");
    fireEvent.pointerMove(plot, { button: 0, clientX: 400 });
    expect(plot).toHaveClass("grabbing");
    fireEvent.pointerUp(plot, { button: 0, clientX: 400 });
    expect(plot).not.toHaveClass("grabbing");
  });

  it("leaves the model's hover time unset on a pointer move", () => {
    const { content, plot } = renderPlot(day(1), day(2));
    fireEvent.pointerMove(plot, { clientX: 250 });
    expect(content.hoverTime).toBeUndefined();
  });

  it("leaves the model's marker time unset on a click", () => {
    const { content, plot } = renderPlot(dataStart, dataEnd);
    click(plot, 500);
    expect(content.markerTime).toBeUndefined();
  });

  describe("announcements", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    function announced(container: HTMLElement) {
      act(() => { jest.advanceTimersByTime(kAnnounceDelayMs); });
      return container.querySelector("[aria-live]")!.textContent;
    }

    const format = (time: DateTime) => time.toUTC().toLocaleString(DateTime.DATETIME_MED_WITH_SECONDS);

    it("announces zooms and pans to screen readers", () => {
      const { container, plot } = renderPlot(day(1), day(2));
      const noon = day(1).plus({ hours: 12 });
      click(plot, 500);
      expect(announced(container)).toBe(
        `Zoomed in, centered on ${format(noon)}. ` +
        `Showing ${format(day(1).plus({ hours: 6 }))} to ${format(day(1).plus({ hours: 18 }))}.`);
      click(plot, 500, true);
      expect(announced(container)).toBe(
        `Zoomed out, centered on ${format(noon)}. Showing ${format(day(1))} to ${format(day(2))}.`);
      drag(plot, 500, 250);
      expect(announced(container)).toBe(
        `Panned. Showing ${format(day(1).plus({ hours: 6 }))} to ${format(day(2).plus({ hours: 6 }))}.`);
    });

    // The window's start, which is what the "Event start" handle then reads, not the click.
    it("announces where a new event's window starts", () => {
      const { container, content, plot } = renderPlot(day(1), day(2));
      act(() => { content.startCreatingEvent(); });

      click(plot, 500);

      expect(announced(container)).toBe(`Event started at ${format(day(1).plus({ hours: 12, seconds: -45 }))}. ` +
        "Choose its type, adjust its edges, then Save Event.");
    });

    it("announces where a marker was placed", () => {
      const { container, content, plot } = renderPlot(day(1), day(2));
      act(() => { content.startPlacingMarker(); });

      click(plot, 500);

      expect(announced(container)).toBe(`Marker placed at ${format(day(1).plus({ hours: 12 }))}.`);
    });

    it("announces a cancelled placement", () => {
      const { container, content } = renderPlot(day(1), day(2));
      act(() => { content.startPlacingMarker(); });
      screen.getByTestId("tile-control").focus();

      fireEvent.keyDown(window, { key: "Escape" });

      expect(announced(container)).toBe("Marker placement cancelled.");
    });

    it("doesn't claim a zoom is centered when the data edge shifted it", () => {
      const { container, plot } = renderPlot(dataStart, dataEnd);
      click(plot, 0);
      expect(announced(container)).toBe(`Zoomed in. Showing ${format(dataStart)} to ${format(day(2))}.`);
    });

    it("announces when a drag can't pan any further", () => {
      const { container, content, plot } = renderPlot(dataStart, day(1));
      drag(plot, 250, 500);
      expect(announced(container)).toBe(
        `Already at the edge of the data. Showing ${format(dataStart)} to ${format(day(1))}.`);
      expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
    });

    it("announces a drag that doesn't pan without blaming an edge", () => {
      const { container, plot } = renderPlot(day(1), day(2));
      fireEvent.pointerDown(plot, { button: 0, clientX: 500, clientY: 10 });
      fireEvent.pointerMove(plot, { button: 0, clientX: 500, clientY: 90 });
      fireEvent.pointerUp(plot, { button: 0, clientX: 500, clientY: 90 });
      expect(announced(container)).toBe(`View unchanged. Showing ${format(day(1))} to ${format(day(2))}.`);
    });

    it("announces when a shift-click can't zoom out any further", () => {
      const { container, content, plot } = renderPlot(dataStart, dataEnd);
      click(plot, 500, true);
      expect(announced(container)).toBe(
        `Already showing the full time range. Showing ${format(dataStart)} to ${format(dataEnd)}.`);
      expect(content.viewStartTime?.toISO()).toBe(dataStart.toISO());
      expect(content.viewEndTime?.toISO()).toBe(dataEnd.toISO());
    });

    it("announces when a click at the closest zoom only re-centers", () => {
      const { container, content, plot } = renderPlot(day(1), day(1).plus({ seconds: kMinViewRangeSeconds }));
      const clicked = day(1).plus({ seconds: kMinViewRangeSeconds * 0.75 });
      const newStart = clicked.minus({ seconds: kMinViewRangeSeconds / 2 });
      const newEnd = clicked.plus({ seconds: kMinViewRangeSeconds / 2 });
      click(plot, 750);
      expect(content.viewStartTime?.toISO()).toBe(newStart.toISO());
      expect(content.viewEndTime?.toISO()).toBe(newEnd.toISO());
      expect(announced(container)).toBe(
        `Already at the closest zoom, centered on ${format(clicked)}. ` +
        `Showing ${format(newStart)} to ${format(newEnd)}.`);
    });

    it("clears the announcement before repeating an identical one", () => {
      const { container, plot } = renderPlot(dataStart, dataEnd);
      const status = container.querySelector("[aria-live]")!;
      click(plot, 500, true);
      const first = announced(container);
      click(plot, 500, true);
      expect(status.textContent).toBe("");
      expect(announced(container)).toBe(first);
    });
  });

  describe("placing a marker", () => {
    it("places the marker instead of zooming", () => {
      const { content, plot } = renderPlot(dataStart, dataEnd);
      const viewStartBefore = content.viewStartTime?.toISO();
      const viewEndBefore = content.viewEndTime?.toISO();
      content.startPlacingMarker();

      click(plot, 500);

      expect(content.markerTime).toBeDefined();
      expect(content.isPlacingMarker).toBe(false);
      expect(content.viewStartTime?.toISO()).toBe(viewStartBefore);
      expect(content.viewEndTime?.toISO()).toBe(viewEndBefore);
    });

    it("zooms as usual when not placing", () => {
      const { content, plot } = renderPlot(dataStart, dataEnd);
      click(plot, 500);
      expect(content.markerTime).toBeUndefined();
      expect(content.viewStartTime?.toISO()).toBe(day(1).toISO());
      expect(content.viewEndTime?.toISO()).toBe(day(3).toISO());
    });

    it("leaves the mode on Escape without placing", () => {
      const { content } = renderPlot(dataStart, dataEnd);
      act(() => { content.startPlacingMarker(); });
      screen.getByTestId("tile-control").focus();
      fireEvent.keyDown(window, { key: "Escape" });

      expect(content.isPlacingMarker).toBe(false);
      expect(content.markerTime).toBeUndefined();
    });

    // A click on Add Time Marker leaves focus on it, outside the tile. The toolbar's own Escape
    // handler exits the tile, so the key must not reach it.
    it("leaves the mode on Escape from the tile's toolbar, consuming the key", () => {
      const { content } = renderPlot(dataStart, dataEnd);
      act(() => { content.startPlacingMarker(); });
      const toolbarButton = screen.getByTestId("toolbar-button");
      const onToolbarEscape = jest.fn();
      toolbarButton.addEventListener("keydown", onToolbarEscape);
      toolbarButton.focus();

      fireEvent.keyDown(toolbarButton, { key: "Escape" });

      expect(content.isPlacingMarker).toBe(false);
      expect(onToolbarEscape).not.toHaveBeenCalled();
    });

    // The listener is only registered while placing, so it has to come off when placement ends:
    // a stray one would keep swallowing Escape from the tile long after the marker was placed.
    it("stops listening for Escape once placement has ended", () => {
      const { content, plot } = renderPlot(dataStart, dataEnd);
      act(() => { content.startPlacingMarker(); });
      click(plot, 500);

      const tileControl = screen.getByTestId("tile-control");
      const onTileEscape = jest.fn();
      tileControl.addEventListener("keydown", onTileEscape);
      tileControl.focus();
      fireEvent.keyDown(tileControl, { key: "Escape" });

      expect(onTileEscape).toHaveBeenCalled();
      expect(content.markerTime).toBeDefined();
    });

    // The flag lives on the shared content model, so every pane showing the document sees it.
    // An unscoped listener made Escape anywhere in CLUE cancel a placement in some other tile.
    it("ignores Escape pressed outside the tile", () => {
      const { content } = renderPlot(dataStart, dataEnd);
      act(() => { content.startPlacingMarker(); });

      (document.activeElement as HTMLElement | null)?.blur();
      fireEvent.keyDown(window, { key: "Escape" });

      expect(content.isPlacingMarker).toBe(true);
    });

    it("tracks the pointer with a preview while placing", () => {
      const { content, plot } = renderPlot(dataStart, dataEnd);
      act(() => { content.startPlacingMarker(); });
      fireEvent.pointerMove(plot, { clientX: 500 });
      expect(content.hoverTime).toBeDefined();
    });

    // Outside the mode the preview stays dormant: the plot has no follow line of its own.
    it("sets no preview when not placing", () => {
      const { content, plot } = renderPlot(dataStart, dataEnd);
      fireEvent.pointerMove(plot, { clientX: 500 });
      expect(content.hoverTime).toBeUndefined();
    });
  });

  describe("creating an event", () => {
    it("opens the pending event on a click instead of zooming", () => {
      const { content, plot } = renderPlot(dataStart, dataEnd);
      act(() => { content.startCreatingEvent(); });

      click(plot, 500);

      expect(content.pendingEvent).toBeDefined();
      expect(content.viewRangeSeconds).toBeCloseTo(kNewEventViewSeconds, 3);
    });

    it("ignores clicks once the event is pending", () => {
      const { content, plot } = renderPlot(dataStart, dataEnd);
      act(() => { content.startCreatingEvent(); });
      click(plot, 500);
      const pending = { ...content.pendingEvent };
      const viewStartISO = content.viewStartTimeISO;

      click(plot, 800);
      click(plot, 200, true);

      expect(content.pendingEvent).toEqual(pending);
      expect(content.viewStartTimeISO).toBe(viewStartISO);
    });

    it("cancels on Escape from inside the tile", () => {
      const { content } = renderPlot(dataStart, dataEnd);
      act(() => { content.startCreatingEvent(); });
      screen.getByTestId("tile-control").focus();

      fireEvent.keyDown(window, { key: "Escape" });

      expect(content.isCreatingEvent).toBe(false);
      expect(content.pendingEvent).toBeUndefined();
    });

    // Clicks are ignored while the event is pending, so no cursor should promise a zoom.
    it("shows the placing cursor until the event is pending, then a neutral one", () => {
      const { content, plot } = renderPlot(dataStart, dataEnd);
      act(() => { content.startCreatingEvent(); });
      expect(plot).toHaveClass("placing");

      click(plot, 500);

      expect(plot).not.toHaveClass("placing");
      expect(plot).not.toHaveClass("zoom-in");
      expect(plot).toHaveClass("pending");
    });
  });
});
