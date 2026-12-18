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
import { observable } from "mobx";
import { Provider } from "mobx-react";
import React from "react";
import { ReadOnlyContext } from "../../../components/document/read-only-context";
import { TileModelContext } from "../../../components/tiles/tile-api";
import { SharedDataSet } from "../../../models/shared/shared-data-set";
import { specStores } from "../../../models/stores/spec-stores";
import { UserModel } from "../../../models/stores/user";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import { TileModel } from "../../../models/tiles/tile-model";
import { mockPointerEvents } from "../../../test/pointer-events";
import { SharedSeismogram } from "../../shared-seismogram/shared-seismogram";
import { TimelineContentModel } from "../models/timeline-content";
import { PendingEventOverlay } from "./pending-event-overlay";

// The timeline tile needs to be registered so TileModel.create
// knows it is a supported tile type
import "../timeline-registration";

jest.mock("../../../models/tiles/tile-environment", () => ({
  ...jest.requireActual("../../../models/tiles/tile-environment"),
  getSharedModelManager: jest.fn()
}));

const mockedGetSharedModelManager = getSharedModelManager as jest.MockedFunction<typeof getSharedModelManager>;

beforeAll(mockPointerEvents);

describe("PendingEventOverlay", () => {
  const dataStart = DateTime.fromISO("2026-02-01T00:00:00.000Z");
  const dataEnd = DateTime.fromISO("2026-02-02T00:00:00.000Z");
  const center = DateTime.fromISO("2026-02-01T12:00:00.000Z");
  const station = { network: "AK", station: "K204", location: "", channel: "HNZ" };

  beforeEach(() => {
    // Observable, as the real manager's shared model map is, so views see the added table.
    const linked = observable.array<any>([]);
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      addTileSharedModel: (_self: any, sm: any) => linked.push(sm),
      getTileSharedModelsByType: (_self: any, type: any) => type === SharedSeismogram
        ? [{ station, startTime: dataStart, endTime: dataEnd }]
        : type === SharedDataSet ? linked : [],
    } as any);
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  function renderOverlay({ pending = true, readOnly = false } = {}) {
    const content = TimelineContentModel.create();
    content.fitToData();
    if (pending) {
      content.startCreatingEvent();
      content.beginPendingEvent(center);
    }
    const model = TileModel.create({ content });
    const user = UserModel.create({ id: "student-7", type: "student" });
    const result = render(
      <Provider stores={specStores({ user })}>
        <ReadOnlyContext.Provider value={readOnly}>
          <TileModelContext.Provider value={model}>
            <PendingEventOverlay />
          </TileModelContext.Provider>
        </ReadOnlyContext.Provider>
      </Provider>
    );
    return { content, ...result };
  }

  function chooseType(type: string) {
    fireEvent.click(screen.getByTestId("pending-event-type-header"));
    fireEvent.click(screen.getByTestId(`list-item-${type.toLowerCase()}`));
  }

  it("draws nothing when no event is being created", () => {
    renderOverlay({ pending: false });
    expect(screen.queryByTestId("pending-event-window")).not.toBeInTheDocument();
  });

  it("draws the new event in gray, numbered #, with no type and Save Event disabled", () => {
    renderOverlay();
    expect(screen.getByTestId("pending-event-window")).toHaveClass("default-event");
    expect(screen.getByTestId("pending-event-bubble")).toHaveTextContent("#");
    expect(screen.getByTestId("pending-event-type-header")).toHaveTextContent("Choose event type");
    expect(screen.getByRole("button", { name: "Save Event" })).toBeDisabled();
  });

  it("offers the student event types and enables Save Event once one is chosen", () => {
    const { content } = renderOverlay();
    fireEvent.click(screen.getByTestId("pending-event-type-header"));
    expect(screen.getByTestId("list-item-earthquake")).toBeInTheDocument();
    expect(screen.getByTestId("list-item-manmade")).toBeInTheDocument();
    expect(screen.getByTestId("list-item-unknown")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("list-item-manmade"));

    expect(content.pendingEvent?.eventType).toBe("Manmade");
    expect(screen.getByTestId("pending-event-type-header")).toHaveTextContent("Manmade");
    expect(screen.getByRole("button", { name: "Save Event" })).toBeEnabled();
  });

  it("marks no type as chosen before the student picks one", () => {
    renderOverlay();
    fireEvent.click(screen.getByTestId("pending-event-type-header"));
    screen.getAllByRole("option").forEach(o => expect(o).not.toHaveAttribute("aria-selected"));
  });

  it("saves the event as the current user's and stops drawing it", () => {
    const { content } = renderOverlay();
    chooseType("Earthquake");

    fireEvent.click(screen.getByRole("button", { name: "Save Event" }));

    const ds = content.studentEventsDataSet!.dataSet;
    expect(ds.cases).toHaveLength(1);
    expect(ds.getStrValue(ds.cases[0].__id__, ds.attrFromName("createdBy")!.id)).toBe("student-7");
    expect(screen.queryByTestId("pending-event-window")).not.toBeInTheDocument();
  });

  describe("moving an edge from the keyboard", () => {
    it("moves the start earlier on ArrowLeft", () => {
      const { content } = renderOverlay();
      const before = content.pendingEvent!.startMs;
      fireEvent.keyDown(screen.getByRole("slider", { name: "Event start" }), { key: "ArrowLeft" });
      expect(content.pendingEvent!.startMs).toBeLessThan(before);
    });

    it("moves the end later on ArrowRight", () => {
      const { content } = renderOverlay();
      const before = content.pendingEvent!.endMs;
      fireEvent.keyDown(screen.getByRole("slider", { name: "Event end" }), { key: "ArrowRight" });
      expect(content.pendingEvent!.endMs).toBeGreaterThan(before);
    });

    // The tile treats ArrowUp from inside it as a way out, so the handle has to keep its keys.
    it("keeps the keys it uses from reaching the tile", () => {
      const content = TimelineContentModel.create();
      content.fitToData();
      content.startCreatingEvent();
      content.beginPendingEvent(center);
      const onTileKeyDown = jest.fn();
      render(
        <Provider stores={specStores()}>
          <TileModelContext.Provider value={TileModel.create({ content })}>
            <div onKeyDown={onTileKeyDown}><PendingEventOverlay /></div>
          </TileModelContext.Provider>
        </Provider>
      );
      fireEvent.keyDown(screen.getByRole("slider", { name: "Event end" }), { key: "ArrowUp" });
      expect(onTileKeyDown).not.toHaveBeenCalled();
    });
  });

  it("writes a dragged edge to the model only when the drag ends", () => {
    const { content, container } = renderOverlay();
    const overlay = container.querySelector<HTMLElement>(".pending-event-overlay")!;
    overlay.getBoundingClientRect = () => ({
      left: 0, right: 1000, width: 1000, top: 0, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({})
    });
    const before = content.pendingEvent!.endMs;
    const handle = screen.getByRole("slider", { name: "Event end" });

    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 750 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 900 });
    expect(content.pendingEvent!.endMs).toBe(before);
    expect(screen.getByTestId("pending-event-window").style.width).toBe("65%");

    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 900 });
    expect(content.pendingEvent!.endMs).toBeGreaterThan(before);
    expect(content.timeToViewPct(DateTime.fromMillis(content.pendingEvent!.endMs))).toBeCloseTo(90);
  });

  it("drops a drag whose pointer capture is lost", () => {
    const { content, container } = renderOverlay();
    const overlay = container.querySelector<HTMLElement>(".pending-event-overlay")!;
    overlay.getBoundingClientRect = () => ({
      left: 0, right: 1000, width: 1000, top: 0, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({})
    });
    const before = content.pendingEvent!.endMs;
    const handle = screen.getByRole("slider", { name: "Event end" });

    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 750 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 900 });
    fireEvent.lostPointerCapture(handle, { pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 900 });

    expect(content.pendingEvent!.endMs).toBe(before);
  });

  // A read-only pane shares the document model, so a live control there would edit the student's event.
  it("draws nothing in a read-only pane", () => {
    renderOverlay({ readOnly: true });
    expect(screen.queryByTestId("pending-event-window")).not.toBeInTheDocument();
  });

  it("follows the model when it starts creating while rendered", () => {
    const { content } = renderOverlay({ pending: false });
    act(() => {
      content.startCreatingEvent();
      content.beginPendingEvent(center);
    });
    expect(screen.getByTestId("pending-event-window")).toBeInTheDocument();
  });
});
