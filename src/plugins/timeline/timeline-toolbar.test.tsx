import React from "react";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Provider } from "mobx-react";
import Modal from "react-modal";
import { ModalProvider } from "react-modal-hook";
import { DateTime } from "luxon";

import { TileModelContext } from "../../components/tiles/tile-api";
import { TileModel } from "../../models/tiles/tile-model";
import { registerTileContentInfo } from "../../models/tiles/tile-content-info";
import { specStores } from "../../models/stores/spec-stores";
import { getToolbarButtonInfo } from "../../components/toolbar/toolbar-button-manager";
import { getSharedModelManager } from "../../models/tiles/tile-environment";
import { kAnnounceDelayMs } from "../../hooks/use-live-announcer";
import { kTileClass, tileDomAttributes } from "../../components/tiles/tile-dom";
import { kMarkerStemTestId } from "./components/time-marker-overlay";
import { TimelineContentModel, TimelineContentModelType, defaultTimelineContent } from "./models/timeline-content";
import { kTimelineTileType } from "./timeline-types";
import { SharedSeismogram } from "../shared-seismogram/shared-seismogram";
import { createEventsDataSet, isEventDeleted } from "../shared-seismogram/events-table";
import { addCasesToDataSet } from "../../models/data/data-set";
import { SharedDataSet } from "../../models/shared/shared-data-set";
import { LogEventName } from "../../lib/logger-types";
import { logTileChangeEvent } from "../../models/tiles/log/log-tile-change-event";
import { HiddenEventTypesContext } from "./components/hidden-event-types-context";
import "./timeline-toolbar";

jest.mock("../../models/tiles/log/log-tile-change-event", () => ({ logTileChangeEvent: jest.fn() }));

jest.mock("../../models/tiles/tile-environment", () => ({
  getSharedModelManager: jest.fn()
}));

// Registering only the content info (not the full timeline-registration, which pulls in
// the uPlot-based chart component and fails outside a browser matchMedia environment).
registerTileContentInfo({
  type: kTimelineTileType,
  displayName: "Timeline",
  modelClass: TimelineContentModel,
  defaultContent: defaultTimelineContent
});

const mockedGetSharedModelManager = getSharedModelManager as jest.MockedFunction<typeof getSharedModelManager>;

function withSharedSeismogram(dataStart: DateTime, dataEnd: DateTime) {
  mockedGetSharedModelManager.mockReturnValue({
    isReady: true,
    getTileSharedModelsByType: (_self: any, type: any) =>
      type === SharedSeismogram ? [{ station: {}, startTime: dataStart, endTime: dataEnd }] : [],
  } as any);
}

function withNoSharedModels() {
  mockedGetSharedModelManager.mockReturnValue({
    isReady: true,
    getTileSharedModelsByType: () => [],
  } as any);
}

function renderToolbarButton(content: TimelineContentModelType, buttonName = "add-marker", hiddenTypes: string[] = []) {
  const info = getToolbarButtonInfo("timeline", buttonName);
  if (!info) throw new Error(`Toolbar button '${buttonName}' is not registered for tileType 'timeline'`);
  const Component = info.component;
  const stores = specStores();
  const model = TileModel.create({ content });

  const result = render(
    <ModalProvider>
      <Provider stores={stores}>
        <TileModelContext.Provider value={model}>
          <HiddenEventTypesContext.Provider value={{ types: hiddenTypes, toggle: jest.fn() }}>
            <Component name={buttonName} />
          </HiddenEventTypesContext.Provider>
        </TileModelContext.Provider>
      </Provider>
    </ModalProvider>
  );
  return { ...result, model };
}

describe("Timeline toolbar — Add Time Marker button", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-06T00:00:00.000Z");

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  /** A real pointer click. A button activated from the keyboard reports detail 0, which the
   *  button treats as a request to place the marker rather than to arm placement mode. */
  const clickButton = () =>
    fireEvent.click(screen.getByRole("button", { name: "Add Time Marker" }), { detail: 1 });

  it("turns on placement mode when clicked", () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    renderToolbarButton(content);

    clickButton();
    expect(content.isPlacingMarker).toBe(true);
  });

  it("announces placement mode from a live region beside the button, not inside it", () => {
    jest.useFakeTimers();
    try {
      withSharedSeismogram(dataStart, dataEnd);
      const content = TimelineContentModel.create();
      const { container } = renderToolbarButton(content);

      clickButton();
      act(() => { jest.advanceTimersByTime(kAnnounceDelayMs); });

      const region = container.querySelector("[aria-live='polite']");
      expect(region).toHaveTextContent("Click the graph to place the time marker");
      expect(region!.closest("button")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  // aria-pressed says this is a toggle, so it has to behave like one.
  it("turns placement mode back off when clicked again", () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    renderToolbarButton(content);

    clickButton();
    clickButton();

    expect(content.isPlacingMarker).toBe(false);
  });

  // A click leaves focus on the button, so the second press may well come from the keyboard.
  it("turns placement mode off when pressed from the keyboard after a click", () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    content.setViewRange(dataStart, dataEnd);
    renderToolbarButton(content);

    clickButton();
    fireEvent.click(screen.getByRole("button", { name: "Add Time Marker" }), { detail: 0 });

    expect(content.isPlacingMarker).toBe(false);
    expect(content.markerTime).toBeUndefined();
  });

  it("reports whether placement mode is on", () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    renderToolbarButton(content);
    const button = screen.getByRole("button", { name: "Add Time Marker" });

    expect(button).toHaveAttribute("aria-pressed", "false");
    clickButton();
    expect(button).toHaveAttribute("aria-pressed", "true");
  });

  // Placement is a pointer gesture. Without this a keyboard user gets a button that reports itself
  // pressed and then does nothing they can reach, which fails WCAG 2.1.1.
  it("places the marker in the middle of the view when activated from the keyboard", () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    content.setViewRange(dataStart, dataEnd);
    renderToolbarButton(content);

    fireEvent.click(screen.getByRole("button", { name: "Add Time Marker" }), { detail: 0 });

    expect(content.isPlacingMarker).toBe(false);
    expect(content.timeToViewPct(content.markerTime!)).toBeCloseTo(50);
  });

  // The marker's own overlay isn't rendered here, so these stand in for two rendered copies of the
  // tile: a read-only one first, as a My Work copy of the open document is, then the editable one.
  it("hands focus to the editable copy's stem after placing from the keyboard", () => {
    jest.useFakeTimers();
    try {
      withSharedSeismogram(dataStart, dataEnd);
      const content = TimelineContentModel.create();
      content.setViewRange(dataStart, dataEnd);
      const { model } = renderToolbarButton(content);
      render(
        <>
          <div className={kTileClass} {...tileDomAttributes(model.id)}>
            <div data-testid={kMarkerStemTestId} />
          </div>
          <div className={kTileClass} {...tileDomAttributes(model.id)}>
            <div data-testid={kMarkerStemTestId} tabIndex={0} />
          </div>
        </>
      );

      fireEvent.click(screen.getByRole("button", { name: "Add Time Marker" }), { detail: 0 });
      act(() => { jest.runOnlyPendingTimers(); });

      expect(screen.getAllByTestId(kMarkerStemTestId)[1]).toHaveFocus();
    } finally {
      jest.useRealTimers();
    }
  });

  it("announces why it is disabled rather than the generic message", () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    content.setMarkerTime(dataStart.plus({ days: 1 }));
    renderToolbarButton(content);

    clickButton();

    expect(screen.getByText("Delete the existing marker first")).toBeInTheDocument();
  });

  // Only one marker at a time: the way to get another is to delete the first.
  it("is disabled while a marker within the data exists", () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    content.setMarkerTime(dataStart.plus({ days: 1 }));
    renderToolbarButton(content);

    expect(screen.getByRole("button", { name: "Add Time Marker" })).toHaveAttribute("aria-disabled", "true");
  });

  it("is enabled again once the marker is deleted", () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    content.setMarkerTime(dataStart.plus({ days: 1 }));
    renderToolbarButton(content);

    act(() => { content.clearMarkerTime(); });
    clickButton();

    expect(content.isPlacingMarker).toBe(true);
  });

  // Changing the Wave Runner's dates can leave a marker outside the data, where it can neither be
  // panned to nor deleted. Keeping the button off then would disable it for the life of the tile.
  it("is enabled when the marker has been left outside the data", () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    content.setMarkerTime(dataStart.minus({ days: 2 }));
    renderToolbarButton(content);

    expect(screen.getByRole("button", { name: "Add Time Marker" })).not.toHaveAttribute("aria-disabled");
  });

  // Nothing to place a marker against before data has loaded.
  it("is disabled when there is no data", () => {
    withNoSharedModels();
    const content = TimelineContentModel.create();
    renderToolbarButton(content);

    expect(screen.getByRole("button", { name: "Add Time Marker" })).toHaveAttribute("aria-disabled", "true");
  });
});

describe("Timeline toolbar — Add Event button", () => {
  const dataStart = DateTime.fromISO("2026-01-30T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-06T00:00:00.000Z");

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  const renderButton = () => {
    withSharedSeismogram(dataStart, dataEnd);
    const content = TimelineContentModel.create();
    content.setViewRange(dataStart, dataEnd);
    renderToolbarButton(content, "add-event");
    return content;
  };
  const button = () => screen.getByRole("button", { name: "Add Event" });

  it("is disabled when there is no data", () => {
    withNoSharedModels();
    renderToolbarButton(TimelineContentModel.create(), "add-event");

    expect(button()).toHaveAttribute("aria-disabled", "true");
  });

  it("arms event creation when clicked and cancels it when clicked again", () => {
    const content = renderButton();

    fireEvent.click(button(), { detail: 1 });
    expect(content.isCreatingEvent).toBe(true);
    expect(button()).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(button(), { detail: 1 });
    expect(content.isCreatingEvent).toBe(false);
    expect(button()).toHaveAttribute("aria-pressed", "false");
  });

  it("starts an event in the middle of the view when activated from the keyboard", () => {
    const content = renderButton();

    fireEvent.click(button(), { detail: 0 });

    const { startMs, endMs } = content.pendingEvent!;
    expect((startMs + endMs) / 2).toBe(content.viewPctToTime(50)!.toMillis());
  });

  it("starts from the keyboard in the middle of where a moving view is going", () => {
    const content = renderButton();
    const to = { start: dataStart.plus({ hours: 2 }), end: dataStart.plus({ hours: 4 }) };
    act(() => content.animateViewRange(to.start, to.end));

    fireEvent.click(button(), { detail: 0 });

    const { startMs, endMs } = content.pendingEvent!;
    expect((startMs + endMs) / 2).toBe(dataStart.plus({ hours: 3 }).toMillis());
  });

  it("turns marker placement off when armed", () => {
    const content = renderButton();
    content.startPlacingMarker();

    fireEvent.click(button(), { detail: 1 });

    expect(content.isPlacingMarker).toBe(false);
  });
});

describe("Timeline toolbar — Delete and View All buttons", () => {
  const dataStart = DateTime.fromISO("2026-02-01T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-02T00:00:00.000Z");

  // The dialog portals into the body and hides the app element, which can't be the body itself.
  beforeEach(() => {
    const appElt = document.createElement("div");
    document.body.append(appElt);
    Modal.setAppElement(appElt);
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
    (logTileChangeEvent as jest.Mock).mockReset();
  });

  function withEvents(select = true) {
    const eventsTable = SharedDataSet.create({ dataSet: createEventsDataSet() });
    addCasesToDataSet(eventsTable.dataSet, [
      { eventType: "Earthquake", windowStart: "2026-02-01T01:00:00.000Z", windowEnd: "2026-02-01T01:01:00.000Z",
        modelLabel: "SeismicML" },
      { eventType: "Noise", windowStart: "2026-02-01T02:00:00.000Z", windowEnd: "2026-02-01T02:01:00.000Z",
        modelLabel: "SeismicML" }
    ]);
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) =>
        type === SharedSeismogram ? [{ station: {}, startTime: dataStart, endTime: dataEnd }]
        : type === SharedDataSet ? [eventsTable] : [],
    } as any);
    const content = defaultTimelineContent();
    content.fitToData();
    if (select) content.selectEvent(0);
    return { content, dataSet: eventsTable.dataSet };
  }

  const deleteButton = () => screen.getByRole("button", { name: "Delete" });
  // react-modal finishes opening in a requestAnimationFrame, which jsdom backs with a timer.
  const openDialog = async () => {
    fireEvent.click(deleteButton());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    return screen.getByRole("dialog", { name: "Delete Event" });
  };

  it("is off with no events, or none picked, and on once an event is selected", () => {
    withNoSharedModels();
    const { unmount } = renderToolbarButton(defaultTimelineContent(), "delete");
    expect(deleteButton()).toHaveAttribute("aria-disabled", "true");
    unmount();
    const { content } = withEvents(false);
    renderToolbarButton(content, "delete");
    expect(deleteButton()).toHaveAttribute("aria-disabled", "true");
    act(() => content.selectEvent(0));
    expect(deleteButton()).not.toHaveAttribute("aria-disabled");
  });

  it("is off when the selected event's type is switched off in this pane", () => {
    const { content } = withEvents();
    content.selectEvent(1);
    renderToolbarButton(content, "delete", ["Noise"]);
    expect(deleteButton()).toHaveAttribute("aria-disabled", "true");
  });

  it("cancels an event being created, with no dialog", () => {
    const { content } = withEvents();
    content.startCreatingEvent();
    renderToolbarButton(content, "delete");
    expect(deleteButton()).toHaveAttribute("aria-disabled", "true");
    act(() => { content.beginPendingEvent(DateTime.fromISO("2026-02-01T12:00:00.000Z")); });
    fireEvent.click(deleteButton());
    expect(content.pendingEvent).toBeUndefined();
    expect(content.isCreatingEvent).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("View All stays on at the full range to let go of a selection", () => {
    const { content } = withEvents(false);
    renderToolbarButton(content, "view-all");
    const viewAll = screen.getByRole("button", { name: "View All" });
    expect(viewAll).toHaveAttribute("aria-disabled", "true");
    // As when an event padded for view covers the whole recording.
    act(() => { content.selectEvent(0); content.setViewRange(dataStart, dataEnd); });
    expect(content.pickedEvent).toBeDefined();
    expect(viewAll).not.toHaveAttribute("aria-disabled");
    fireEvent.click(viewAll);
    expect(content.pickedEvent).toBeUndefined();
  });

  it("View All cancels an event being created, and says so", () => {
    jest.useFakeTimers();
    try {
      const { content } = withEvents(false);
      content.startCreatingEvent();
      const { container } = renderToolbarButton(content, "view-all");
      act(() => { content.beginPendingEvent(DateTime.fromISO("2026-02-01T12:00:00.000Z")); });
      fireEvent.click(screen.getByRole("button", { name: "View All" }));
      act(() => { jest.advanceTimersByTime(kAnnounceDelayMs); });
      expect(content.pendingEvent).toBeUndefined();
      expect(content.isCreatingEvent).toBe(false);
      expect(container.querySelector("[aria-live='polite']")).toHaveTextContent("Event creation cancelled.");
    } finally {
      jest.useRealTimers();
    }
  });

  it("asks before deleting, and Cancel keeps the event", async () => {
    const { content } = withEvents();
    renderToolbarButton(content, "delete");
    const dialog = await openDialog();
    expect(dialog).toHaveTextContent("You are about to delete Event 1. Are you sure?");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(content.events).toHaveLength(2);
  });

  it("keeps the event when the dialog is closed with Escape", async () => {
    const { content } = withEvents();
    renderToolbarButton(content, "delete");
    const dialog = await openDialog();
    fireEvent.keyDown(dialog, { key: "Escape", keyCode: 27 });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(content.events).toHaveLength(2);
  });

  it("deletes the selected event on Delete Event, and logs it", async () => {
    const { content, dataSet } = withEvents();
    content.selectEvent(1);
    const noiseId = content.selectedEvent!.caseId;
    renderToolbarButton(content, "delete");
    await openDialog();
    fireEvent.click(screen.getByRole("button", { name: "Delete Event" }));
    expect(isEventDeleted(dataSet, noiseId)).toBe(true);
    expect(logTileChangeEvent).toHaveBeenCalledWith(LogEventName.TIMELINE_TOOL_CHANGE, expect.objectContaining({
      operation: "deleteEvent",
      change: {
        source: "model", caseId: noiseId, eventType: "Noise",
        windowStart: "2026-02-01T02:00:00.000Z", windowEnd: "2026-02-01T02:01:00.000Z"
      }
    }));
  });
});
