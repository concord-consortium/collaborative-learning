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
import { kTileClass, tileDomAttributes } from "../../../components/tiles/tile-dom";
import { kAnnounceDelayMs } from "../../../hooks/use-live-announcer";
import { SharedDataSet } from "../../../models/shared/shared-data-set";
import { specStores } from "../../../models/stores/spec-stores";
import { UserModel } from "../../../models/stores/user";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import { TileModel } from "../../../models/tiles/tile-model";
import { mockPointerEvents } from "../../../test/pointer-events";
import { SharedSeismogram } from "../../shared-seismogram/shared-seismogram";
import { TimelineContentModel } from "../models/timeline-content";
import { PendingEventOverlay } from "./pending-event-overlay";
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

  function stubOverlayRect(container: HTMLElement) {
    const overlay = container.querySelector<HTMLElement>(".pending-event-overlay")!;
    overlay.getBoundingClientRect = () => ({
      left: 0, right: 1000, width: 1000, top: 0, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({})
    });
  }

  function dragTo(testName: string, fromX: number, toX: number) {
    const handle = screen.getByRole("slider", { name: testName });
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: fromX });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: toX });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: toX });
  }

  const viewPctOf = (content: ReturnType<typeof renderOverlay>["content"], ms: number) =>
    content.timeToViewPct(DateTime.fromMillis(ms));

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
    ["earthquake", "noise", "traffic", "train", "aircraft", "unknown"].forEach(id =>
      expect(screen.getByTestId(`list-item-${id}`)).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("list-item-noise"));

    expect(content.pendingEvent?.eventType).toBe("Noise");
    expect(screen.getByTestId("pending-event-type-header")).toHaveTextContent("Noise");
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

    // The view is 6 minutes, so a step is 7.2s and a large step 72s.
    it("moves an edge by a large step on PageUp and PageDown", () => {
      const { content } = renderOverlay();
      const { startMs, endMs } = content.pendingEvent!;
      fireEvent.keyDown(screen.getByRole("slider", { name: "Event end" }), { key: "PageUp" });
      fireEvent.keyDown(screen.getByRole("slider", { name: "Event start" }), { key: "PageDown" });
      expect(content.pendingEvent!.endMs).toBe(endMs + 72000);
      expect(content.pendingEvent!.startMs).toBe(startMs - 72000);
    });

    it("moves an edge to the edge of the view on Home and End", () => {
      const { content } = renderOverlay();
      fireEvent.keyDown(screen.getByRole("slider", { name: "Event start" }), { key: "Home" });
      fireEvent.keyDown(screen.getByRole("slider", { name: "Event end" }), { key: "End" });
      expect(viewPctOf(content, content.pendingEvent!.startMs)).toBeCloseTo(0);
      expect(viewPctOf(content, content.pendingEvent!.endMs)).toBeCloseTo(100);
    });

    // After a pan the start can be outside the view. Stepping from where its handle is drawn,
    // clamped to the view's edge, would jump it forward.
    it("steps an edge outside the view from its own time", () => {
      const { content } = renderOverlay();
      act(() => { content.zoom(0.2); });
      const before = content.pendingEvent!.startMs;
      expect(viewPctOf(content, before)).toBeLessThan(0);

      fireEvent.keyDown(screen.getByRole("slider", { name: "Event start" }), { key: "ArrowRight" });

      expect(content.pendingEvent!.startMs).toBeCloseTo(before + 0.02 * content.viewRangeMs!, 6);
    });

    it("never closes the window below the minimum", () => {
      const { content } = renderOverlay();
      fireEvent.keyDown(screen.getByRole("slider", { name: "Event end" }), { key: "Home" });
      const { startMs, endMs } = content.pendingEvent!;
      expect(endMs - startMs).toBe(1000);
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
    expect(screen.getByTestId("pending-event-window").style.width).toBe("52.5%");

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

  it("drops a drag on pointer cancel", () => {
    const { content, container } = renderOverlay();
    stubOverlayRect(container);
    const before = content.pendingEvent!.endMs;
    const handle = screen.getByRole("slider", { name: "Event end" });

    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 750 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 900 });
    fireEvent.pointerCancel(handle, { pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 900 });

    expect(content.pendingEvent!.endMs).toBe(before);
  });

  it("keeps a dragged start from crossing the end", () => {
    const { content, container } = renderOverlay();
    stubOverlayRect(container);
    dragTo("Event start", 250, 950);
    const { startMs, endMs } = content.pendingEvent!;
    expect(endMs - startMs).toBeGreaterThanOrEqual(1000);
  });

  it("leaves no drag behind when the event goes away mid-drag", () => {
    const { content, container } = renderOverlay();
    stubOverlayRect(container);
    const handle = screen.getByRole("slider", { name: "Event end" });
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 750 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 900 });

    act(() => { content.cancelEventCreation(); });
    act(() => {
      content.startCreatingEvent();
      content.beginPendingEvent(center);
    });

    expect(screen.getByTestId("pending-event-window").style.width).toBe("25%");
    stubOverlayRect(container);
    dragTo("Event end", 750, 900);
    expect(viewPctOf(content, content.pendingEvent!.endMs)).toBeCloseTo(90);
  });

  it("announces nothing and keeps the event when the save does not happen", () => {
    jest.useFakeTimers();
    try {
      mockedGetSharedModelManager.mockReturnValue({
        isReady: false,
        getTileSharedModelsByType: (_self: any, type: any) => type === SharedSeismogram
          ? [{ station, startTime: dataStart, endTime: dataEnd }] : [],
      } as any);
      const { container } = renderOverlay();
      chooseType("Noise");

      fireEvent.click(screen.getByRole("button", { name: "Save Event" }));
      act(() => { jest.advanceTimersByTime(kAnnounceDelayMs); });

      expect(container.querySelector("[aria-live]")!.textContent).toBe("");
      expect(screen.getByTestId("pending-event-window")).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  function renderInTile() {
    const content = TimelineContentModel.create();
    content.fitToData();
    content.startCreatingEvent();
    content.beginPendingEvent(center);
    const model = TileModel.create({ content });
    render(
      <Provider stores={specStores()}>
        <ReadOnlyContext.Provider value={false}>
          <TileModelContext.Provider value={model}>
            <div className={kTileClass} {...tileDomAttributes(model.id)}>
              <div className="timeline-container">
                <div className="event-row">
                  <button type="button" className="timeline-button">Prev</button>
                </div>
                <TimelinePlot><div /></TimelinePlot>
                <PendingEventOverlay />
              </div>
            </div>
          </TileModelContext.Provider>
        </ReadOnlyContext.Provider>
      </Provider>
    );
    return { content };
  }

  // Escape removes the control that has focus, which would otherwise drop it to the page.
  it("keeps focus in the tile when Escape cancels from a pending control", () => {
    const { content } = renderInTile();
    const handle = screen.getByRole("slider", { name: "Event start" });
    handle.focus();

    fireEvent.keyDown(handle, { key: "Escape" });

    expect(content.pendingEvent).toBeUndefined();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Prev" }));
  });

  it("closes the open type list on Escape, keeping the event, and cancels on a second Escape", async () => {
    const { content } = renderInTile();
    fireEvent.click(screen.getByTestId("pending-event-type-header"));
    // The list takes focus once it has opened.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    const list = screen.getByTestId("pending-event-type-list");
    expect(list).toHaveClass("show");
    expect(list).toContainElement(document.activeElement as HTMLElement);

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });

    expect(content.pendingEvent).toBeDefined();
    expect(list).not.toHaveClass("show");

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(content.pendingEvent).toBeUndefined();
  });

  it("keeps the event on Escape while the list is open with focus still on its header", async () => {
    const { content } = renderInTile();
    const header = screen.getByTestId("pending-event-type-header");
    fireEvent.click(header);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    header.focus();

    fireEvent.keyDown(header, { key: "Escape" });

    expect(content.pendingEvent).toBeDefined();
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
