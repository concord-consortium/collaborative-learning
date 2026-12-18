// Mock uPlot — canvas won't work in jsdom
jest.mock("uplot", () => {
  return jest.fn().mockImplementation(() => ({
    setData: jest.fn(),
    setSize: jest.fn(),
    destroy: jest.fn(),
  }));
});

import { FocusTrapController } from "@concord-consortium/accessibility-tools/hooks";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { DateTime } from "luxon";
import { observable, runInAction } from "mobx";
import { Provider } from "mobx-react";
import React from "react";
import { ModalProvider } from "react-modal-hook";
import { TileModel } from "../../../models/tiles/tile-model";
import { ITileApi, TileModelContext } from "../../../components/tiles/tile-api";
import { ITileProps } from "../../../components/tiles/tile-component";
import { createClueTileStrategy } from "../../../hooks/create-clue-tile-strategy";
import { addAttributeToDataSet, addCasesToDataSet, DataSet } from "../../../models/data/data-set";
import { SharedDataSet } from "../../../models/shared/shared-data-set";
import { specStores } from "../../../models/stores/spec-stores";
import { specAppConfig } from "../../../models/stores/spec-app-config";
import { userSelectTile } from "../../../models/stores/ui";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import { mockPointerEvents } from "../../../test/pointer-events";
import "../../../models/tiles/table/table-registration";
import "../../bar-graph/bar-graph-registration";
import "../../data-card/data-card-registration";
import { SharedSeismogram, SharedSeismogramType } from "../../shared-seismogram/shared-seismogram";
import { useClassLabelContext } from "../../shared-seismogram/use-class-label-context";
import { defaultTimelineContent, TimelineContentModel, TimelineContentModelType } from "../models/timeline-content";
import { TimelineComponent } from "./timeline-tile";

// The timeline tile needs to be registered so the TileModel.create
// knows it is a supported tile type
import "../timeline-registration";

jest.mock("../../../models/tiles/tile-environment", () => ({
  ...jest.requireActual("../../../models/tiles/tile-environment"),
  getSharedModelManager: jest.fn()
}));

jest.mock("../../shared-seismogram/use-class-label-context", () => ({
  useClassLabelContext: jest.fn()
}));

const mockedGetSharedModelManager = getSharedModelManager as jest.MockedFunction<typeof getSharedModelManager>;
const mockedUseClassLabelContext = useClassLabelContext as jest.MockedFunction<typeof useClassLabelContext>;

describe("TimelineComponent", () => {
  const content = defaultTimelineContent();
  const model = TileModel.create({ content });

  const defaultProps = {
    tileElt: null,
    context: "",
    docId: "",
    documentContent: null,
    isUserResizable: true,
    onResizeRow: () => { throw new Error("Function not implemented."); },
    onSetCanAcceptDrop: () => { throw new Error("Function not implemented."); },
    onRequestRowHeight: () => { throw new Error("Function not implemented."); },
    onRegisterTileApi: jest.fn(),
    onUnregisterTileApi: jest.fn()
  };

  const stores = specStores({
    appConfig: specAppConfig({
      config: {
        settings: {
          "timeline": {
            tools: [
              ["data-set-view", "Table"],
              ["data-set-view", "DataCard"],
              ["data-set-view", "BarGraph"],
              "|", "zoom-in", "zoom-out", "view-all",
              "|", "pan-left", "pan-right"
            ]
          }
        }
      }
    })
  });

  function renderWithStores() {
    stores.ui.setSelectedTileId(model.id);
    return render(
      <ModalProvider>
        <Provider stores={stores}>
          <TileModelContext.Provider value={model}>
            <TimelineComponent {...defaultProps} {...{model}} />
          </TileModelContext.Provider>
        </Provider>
      </ModalProvider>
    );
  }

  it("renders successfully", () => {
    const { container } = renderWithStores();
    expect(container.querySelector(".timeline-tile")).toBeInTheDocument();
  });

  it("renders an editable tile title", () => {
    const { container } = renderWithStores();
    expect(container.querySelector(".title-area")).toBeInTheDocument();
  });

  it("renders the info button in the title area", () => {
    const { container } = renderWithStores();
    const infoButton = screen.getByRole("button", { name: "Using the Timeline" });
    expect(container.querySelector(".title-area")).toContainElement(infoButton);
  });

  it("zoom buttons are disabled when no seismogram data is available", () => {
    renderWithStores();
    const zoomInButton = screen.getByLabelText("Zoom In");
    const zoomOutButton = screen.getByLabelText("Zoom Out");
    const viewAllButton = screen.getByLabelText("View All");
    expect(zoomInButton).toHaveAttribute("aria-disabled", "true");
    expect(zoomOutButton).toHaveAttribute("aria-disabled", "true");
    expect(viewAllButton).toHaveAttribute("aria-disabled", "true");
  });

  it("pan buttons are disabled when no seismogram data is available", () => {
    renderWithStores();
    expect(screen.getByLabelText("Pan Left")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByLabelText("Pan Right")).toHaveAttribute("aria-disabled", "true");
  });

  describe("with seismogram data", () => {
    const dataStart = DateTime.fromISO("2026-02-01T00:00:00.000Z");
    const dataEnd = DateTime.fromISO("2026-02-05T00:00:00.000Z");

    beforeEach(() => {
      const mockSharedSeismogram = { startTime: dataStart, endTime: dataEnd };
      mockedGetSharedModelManager.mockReturnValue({
        isReady: true,
        getTileSharedModelsByType: (_self: any, type: any) => type === SharedSeismogram ? [mockSharedSeismogram] : []
      } as any);
    });

    afterEach(() => mockedGetSharedModelManager.mockReset());

    it("heads the tile with the station and the run's dates, zero-padded", () => {
      const { container } = renderWithStores();
      const lines = container.querySelectorAll(".metadata-display div");
      // Station, start, end: the three lines the design shows.
      expect(lines).toHaveLength(3);
      expect(lines[1]).toHaveTextContent("02/01/2026");
      expect(lines[2]).toHaveTextContent("02/05/2026");
    });

    it("enables each pan button only while the view can pan that way", () => {
      const timeline = model.content as TimelineContentModelType;
      timeline.setViewRange(dataStart, dataStart.plus({ days: 1 }));
      renderWithStores();
      const panLeft = screen.getByLabelText("Pan Left");
      const panRight = screen.getByLabelText("Pan Right");
      expect(panLeft).toHaveAttribute("aria-disabled", "true");
      expect(panRight).not.toHaveAttribute("aria-disabled", "true");

      act(() => timeline.setViewRange(dataEnd.minus({ days: 1 }), dataEnd));
      expect(panLeft).not.toHaveAttribute("aria-disabled", "true");
      expect(panRight).toHaveAttribute("aria-disabled", "true");
    });
  });

  it("displays the selected event label", () => {
    renderWithStores();
    expect(screen.getByText("Event")).toBeInTheDocument();
  });

  it("Prev and Next buttons are disabled when no events exist", () => {
    const { container } = renderWithStores();
    const prevButton = container.querySelector(".prev-button");
    const nextButton = container.querySelector(".next-button");
    expect(prevButton).toBeDisabled();
    expect(nextButton).toBeDisabled();
  });

  it("renders all toolbar buttons", () => {
    renderWithStores();
    const toolbar = screen.getByTestId("tile-toolbar");
    expect(toolbar).toContainHTML("Table It!");
    expect(toolbar).toContainHTML("Data Card It!");
    expect(toolbar).toContainHTML("Bar Graph It!");
    expect(toolbar).toContainHTML("Zoom In");
    expect(toolbar).toContainHTML("Zoom Out");
    expect(toolbar).toContainHTML("View All");
    expect(toolbar).toContainHTML("Pan Left");
    expect(toolbar).toContainHTML("Pan Right");
  });

  describe("keyboard focus slots", () => {
    const kDataStart = DateTime.fromISO("2026-02-01T00:00:00.000Z");
    const kDataEnd = DateTime.fromISO("2026-02-05T00:00:00.000Z");
    let tileElt: HTMLElement | undefined;

    afterEach(() => {
      tileElt?.remove();
      mockedGetSharedModelManager.mockReset();
      (model.content as TimelineContentModelType).clearMarkerTime();
    });

    function renderInTile(props: Partial<ITileProps> = {}) {
      tileElt = document.createElement("div");
      document.body.append(tileElt);
      const onRegisterTileApi = jest.fn();
      render(
        <ModalProvider>
          <Provider stores={stores}>
            <TileModelContext.Provider value={model}>
              <TimelineComponent {...defaultProps} {...{model, tileElt, onRegisterTileApi, ...props}} />
            </TileModelContext.Provider>
          </Provider>
        </ModalProvider>,
        { container: tileElt }
      );
      const api: ITileApi | undefined = onRegisterTileApi.mock.calls[0]?.[0];
      return { onRegisterTileApi, api, elements: api?.getFocusableElements?.() };
    }

    // Provides the tile with events, a seismogram, or both.
    function provideData({ eventCount = 0, seismogram = false }) {
      const dataSet = DataSet.create();
      ["windowStart", "windowEnd", "eventType"].forEach(name => addAttributeToDataSet(dataSet, { name }));
      addCasesToDataSet(dataSet, Array.from({ length: eventCount }, (_, i) => ({
        windowStart: `2026-02-0${i + 1}T00:00:00.000Z`, windowEnd: `2026-02-0${i + 1}T01:00:00.000Z`,
        eventType: "Earthquake"
      })));
      const sharedDataSet = SharedDataSet.create({ dataSet });
      const sharedSeismogram = { startTime: kDataStart, endTime: kDataEnd };
      mockedGetSharedModelManager.mockReturnValue({
        isReady: true,
        getTileSharedModelsByType: (_self: any, type: any) =>
          type === SharedDataSet ? [sharedDataSet] : type === SharedSeismogram && seismogram ? [sharedSeismogram] : []
      } as any);
    }

    // A focus trap wired to the tile's API as TileComponent wires these slots.
    function createFocusTrap(api: ITileApi) {
      const elements = () => api.getFocusableElements?.();
      const trap = new FocusTrapController(tileElt!, createClueTileStrategy({
        tileType: "Timeline",
        onRegisterTileApi: jest.fn(),
        onUnregisterTileApi: jest.fn(),
        getTitleElement: () => elements()?.titleElement ?? undefined,
        getTopbarElement: () => elements()?.topbarElement ?? undefined,
        getContentElement: () => elements()?.contentElement ?? undefined,
        focusContent: context => elements()?.focusContent?.(context) ?? false
      }));
      trap.setEnabled(true);
      return trap;
    }

    // Presses Tab (or Shift+Tab) `count` times and returns the elements focused along the way.
    function pressTab(count: number, shiftKey = false) {
      return Array.from({ length: count }, () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true }));
        return document.activeElement;
      });
    }

    it("puts the title, then the info button, in the focus cycle", () => {
      const { elements } = renderInTile();
      expect(elements?.titleElement).toHaveClass("editable-tile-title-text");
      expect(elements?.topbarElement).toBe(screen.getByRole("button", { name: "Using the Timeline" }));
    });

    it("leaves the tile's contents out of the focus cycle while nothing there is enabled", () => {
      const { elements } = renderInTile();
      expect(elements?.contentElement).toBeUndefined();
    });

    it("Tabs through the title, info button, Prev, Next, thumb and the Event Key, both ways", () => {
      provideData({ eventCount: 3, seismogram: true });
      (model.content as TimelineContentModelType).selectEvent(1);
      const { api, elements } = renderInTile();
      const title = elements!.titleElement;
      const info = screen.getByRole("button", { name: "Using the Timeline" });
      const prev = screen.getByRole("button", { name: "Prev" });
      const next = screen.getByRole("button", { name: "Next" });
      const thumb = screen.getByRole("slider");
      // provideData gives every event one type, so the Event Key holds a single checkbox, and it
      // renders after the Full Timeline — making it the last control in the tile's contents.
      const keyBox = screen.getByRole("checkbox");
      expect(prev).toBeEnabled();
      expect(next).toBeEnabled();

      const trap = createFocusTrap(api!);
      act(() => trap.enterTrap());
      expect(document.activeElement).toBe(title);
      expect(pressTab(6)).toEqual([info, prev, next, thumb, keyBox, title]);
      expect(pressTab(6, true)).toEqual([keyBox, thumb, next, prev, info, title]);
      trap.destroy();
    });

    it("reports the contents, holding the scrollbar thumb, when there's seismogram data but no events", () => {
      provideData({ seismogram: true });
      const { elements } = renderInTile();
      expect(screen.getByRole("button", { name: "Prev" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
      expect(elements?.contentElement).toHaveClass("timeline-container");
      expect(elements?.contentElement).toContainElement(screen.getByRole("slider"));
    });

    it("moves focus to Prev when Next selects the last event", () => {
      provideData({ eventCount: 2 });
      (model.content as TimelineContentModelType).selectEvent(0);
      renderInTile();
      const next = screen.getByRole("button", { name: "Next" });
      act(() => next.focus());
      fireEvent.click(next);
      expect(next).toBeDisabled();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Prev" }));
    });

    it("moves focus to Next when Prev selects the first event", () => {
      provideData({ eventCount: 2 });
      (model.content as TimelineContentModelType).selectEvent(1);
      renderInTile();
      const prev = screen.getByRole("button", { name: "Prev" });
      act(() => prev.focus());
      fireEvent.click(prev);
      expect(prev).toBeDisabled();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next" }));
    });

    it("leaves focus alone when an unfocused Next selects the last event", () => {
      // A jsdom click doesn't move focus, so Next is clicked without having focus.
      provideData({ eventCount: 2 });
      (model.content as TimelineContentModelType).selectEvent(0);
      renderInTile();
      const next = screen.getByRole("button", { name: "Next" });
      fireEvent.click(next);
      expect(next).toBeDisabled();
      expect(document.activeElement).toBe(document.body);
    });

    // The model is shared across these tests, and an earlier one may have left it zoomed in, so the
    // view is set alongside the marker rather than relying on the fit the tile does on mount.
    function placeAMarker() {
      const timeline = model.content as TimelineContentModelType;
      timeline.setViewRange(kDataStart, kDataEnd);
      timeline.setMarkerTime(kDataStart.plus({ days: 2 }));
    }

    it("puts a placed marker in the Tab order, between Next and the thumb", () => {
      provideData({ eventCount: 3, seismogram: true });
      (model.content as TimelineContentModelType).selectEvent(1);
      placeAMarker();
      const { api } = renderInTile();
      const info = screen.getByRole("button", { name: "Using the Timeline" });
      const prev = screen.getByRole("button", { name: "Prev" });
      const next = screen.getByRole("button", { name: "Next" });
      const marker = screen.getByRole("slider", { name: "Time marker" });
      const del = screen.getByRole("button", { name: "Delete marker" });
      const thumb = screen.getByRole("slider", { name: "Timeline scroll position" });

      const trap = createFocusTrap(api!);
      act(() => trap.enterTrap());
      expect(pressTab(6)).toEqual([info, prev, next, marker, del, thumb]);
      trap.destroy();
    });

    it("moves focus to Prev when the marker is deleted from the keyboard", () => {
      provideData({ eventCount: 3, seismogram: true });
      (model.content as TimelineContentModelType).selectEvent(1);
      placeAMarker();
      renderInTile();
      const marker = screen.getByRole("slider", { name: "Time marker" });
      act(() => marker.focus());

      fireEvent.keyDown(marker, { key: "Delete" });

      expect(screen.queryByRole("slider", { name: "Time marker" })).not.toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Prev" }));
    });

    it("doesn't join the focus cycle when read-only", () => {
      const { onRegisterTileApi } = renderInTile({ readOnly: true });
      expect(onRegisterTileApi).not.toHaveBeenCalled();
    });
  });

  describe("tile selection", () => {
    beforeAll(mockPointerEvents);

    // The tile element stays in the document while each test runs, as the toolbar's anchor.
    let tileElt: HTMLElement | undefined;

    afterEach(() => {
      // userSelectTile is debounced, so a call soon after the previous test's would run too late
      // for this test's checks, possibly during the next test.
      userSelectTile.cancel();
      tileElt?.remove();
      tileElt = undefined;
    });

    function renderInTile(selectedTileId = model.id) {
      tileElt = document.createElement("div");
      const plot = document.createElement("div");
      plot.className = "timeline-plot";
      const title = document.createElement("div");
      const dragHandle = document.createElement("div");
      dragHandle.className = "tool-tile-drag-handle-wrapper";
      const fullTimeline = document.createElement("div");
      fullTimeline.addEventListener("pointerdown", e => e.preventDefault());
      tileElt.append(plot, title, dragHandle, fullTimeline);
      document.body.append(tileElt);
      stores.ui.setSelectedTileId(selectedTileId);
      render(
        <ModalProvider>
          <Provider stores={stores}>
            <TileModelContext.Provider value={model}>
              <TimelineComponent {...defaultProps} {...{model, tileElt}} />
            </TileModelContext.Provider>
          </Provider>
        </ModalProvider>
      );
      return { plot, title, dragHandle, fullTimeline };
    }

    it("leaves a press on the drag handle to the handle's own selection", () => {
      const { dragHandle } = renderInTile();
      fireEvent.pointerDown(dragHandle, { shiftKey: true });
      expect([...stores.ui.selectedTileIds]).toEqual([model.id]);
    });

    it("becomes the only selected tile on a Shift-click on the graph", () => {
      const { plot } = renderInTile("other-tile");
      fireEvent.pointerDown(plot, { shiftKey: true });
      expect([...stores.ui.selectedTileIds]).toEqual([model.id]);
    });

    it("toggles out of the selection on a Shift-click elsewhere in the tile", () => {
      const { title } = renderInTile();
      fireEvent.pointerDown(title, { shiftKey: true });
      expect([...stores.ui.selectedTileIds]).toEqual([]);
    });

    // jsdom sends no mousedown after a pointerdown, so this can't check that canceling the pointerdown,
    // as the Full Timeline does, leaves selection working; it checks that selection uses the pointerdown.
    it("is selected by a pointerdown on a control within the tile", () => {
      const { fullTimeline } = renderInTile("other-tile");
      fireEvent.pointerDown(fullTimeline);
      expect([...stores.ui.selectedTileIds]).toEqual([model.id]);
    });
  });

  // One model in an editable and a read-only pane, as My Work shows a student's own document
  // beside the workspace.
  describe("Event Key in two panes", () => {
    beforeEach(() => {
      const dataSet = DataSet.create();
      ["windowStart", "windowEnd", "eventType"].forEach(name => addAttributeToDataSet(dataSet, { name }));
      addCasesToDataSet(dataSet, ["Earthquake", "Noise", "Earthquake"].map((eventType, i) => ({
        windowStart: `2026-02-0${i + 1}T00:00:00.000Z`, windowEnd: `2026-02-0${i + 1}T01:00:00.000Z`, eventType
      })));
      const sharedDataSet = SharedDataSet.create({ dataSet });
      const sharedSeismogram = {
        startTime: DateTime.fromISO("2026-02-01T00:00:00.000Z"), endTime: DateTime.fromISO("2026-02-05T00:00:00.000Z")
      };
      mockedGetSharedModelManager.mockReturnValue({
        isReady: true,
        getTileSharedModelsByType: (_self: any, type: any) =>
          type === SharedDataSet ? [sharedDataSet] : type === SharedSeismogram ? [sharedSeismogram] : []
      } as any);
    });

    afterEach(() => mockedGetSharedModelManager.mockReset());

    function renderTwoPanes() {
      const paneContent = TimelineContentModel.create();
      const paneModel = TileModel.create({ content: paneContent });
      render(
        <ModalProvider>
          <Provider stores={stores}>
            <TileModelContext.Provider value={paneModel}>
              <div data-testid="workspace"><TimelineComponent {...defaultProps} model={paneModel} /></div>
              <div data-testid="my-work"><TimelineComponent {...defaultProps} model={paneModel} readOnly /></div>
            </TileModelContext.Provider>
          </Provider>
        </ModalProvider>
      );
      const inPane = (pane: string) => within(screen.getByTestId(pane));
      return { paneContent, inPane };
    }

    it("keeps a reader's filtering out of the document and the editable pane", () => {
      const { paneContent, inPane } = renderTwoPanes();
      fireEvent.click(inPane("my-work").getByRole("checkbox", { name: "Noise" }));

      expect(inPane("my-work").getByRole("checkbox", { name: "Noise" })).not.toBeChecked();
      expect(inPane("workspace").getByRole("checkbox", { name: "Noise" })).toBeChecked();
      expect(paneContent.hiddenEventTypes.slice()).toEqual([]);
    });

    it("saves a type switched off in the editable pane", () => {
      const { paneContent, inPane } = renderTwoPanes();
      fireEvent.click(inPane("workspace").getByRole("checkbox", { name: "Noise" }));

      expect(inPane("workspace").getByRole("checkbox", { name: "Noise" })).not.toBeChecked();
      expect(paneContent.hiddenEventTypes.slice()).toEqual(["Noise"]);
    });

    it("follows the document in the reader's pane until the reader toggles a type", () => {
      const { paneContent, inPane } = renderTwoPanes();
      act(() => paneContent.toggleEventType("Noise"));
      expect(inPane("my-work").getByRole("checkbox", { name: "Noise" })).not.toBeChecked();

      fireEvent.click(inPane("my-work").getByRole("checkbox", { name: "Earthquake" }));
      act(() => paneContent.toggleEventType("Noise"));
      expect(inPane("my-work").getByRole("checkbox", { name: "Noise" })).not.toBeChecked();
      expect(inPane("my-work").getByRole("checkbox", { name: "Earthquake" })).not.toBeChecked();
      expect(inPane("workspace").getByRole("checkbox", { name: "Noise" })).toBeChecked();
    });

    it("steps Next over the types the reader's pane has switched off", () => {
      const { paneContent, inPane } = renderTwoPanes();
      fireEvent.click(inPane("my-work").getByRole("checkbox", { name: "Noise" }));
      fireEvent.click(inPane("my-work").getByRole("button", { name: "Next" }));

      expect(paneContent.selectedEventIndex).toBe(2);
    });
  });
  describe("class label refresh", () => {
    // Like the real hook, a new object on every render, and none for a read-only pane.
    const contextFor = (_tileId: string | undefined, readOnly: boolean | undefined) =>
      readOnly ? undefined : { firestoreRoot: "/authed/portal/", userId: "student-1", classHash: "class-hash" };
    let start: jest.SpyInstance;
    let stop: jest.SpyInstance;
    // The seismogram linked to the tile, if any; observable, so linking one re-renders the tile.
    const linkedSeismogram = observable.box<SharedSeismogramType | undefined>(undefined, { deep: false });

    const makeSeismogram = () => SharedSeismogram.create({
      station: { network: "AK", station: "K204", channel: "HNZ" },
      startTimeISO: "2026-02-01T00:00:00.000Z", endTimeISO: "2026-02-02T00:00:00.000Z"
    });

    beforeEach(() => {
      mockedUseClassLabelContext.mockImplementation(contextFor);
      start = jest.spyOn(content, "startClassLabelRefresh").mockImplementation(() => undefined);
      stop = jest.spyOn(content, "stopClassLabelRefresh").mockImplementation(() => undefined);
      runInAction(() => linkedSeismogram.set(makeSeismogram()));
      mockedGetSharedModelManager.mockReturnValue({
        isReady: true,
        getTileSharedModelsByType: (_self: any, type: any) => {
          const seismogram = linkedSeismogram.get();
          return type === SharedSeismogram && seismogram ? [seismogram] : [];
        }
      } as any);
    });

    afterEach(() => {
      mockedUseClassLabelContext.mockReset();
      mockedGetSharedModelManager.mockReset();
      start.mockRestore();
      stop.mockRestore();
    });

    function timeline(readOnly: boolean, docId = "") {
      return (
        <ModalProvider>
          <Provider stores={stores}>
            <TileModelContext.Provider value={model}>
              <TimelineComponent {...defaultProps} {...{model, readOnly, docId}} />
            </TileModelContext.Provider>
          </Provider>
        </ModalProvider>
      );
    }

    it("keeps the events up to date while an editable pane shows the tile", () => {
      const { rerender, unmount } = render(timeline(false));
      expect(mockedUseClassLabelContext).toHaveBeenCalledWith(model.id, false);
      expect(start).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledWith(
        { firestoreRoot: "/authed/portal/", userId: "student-1", classHash: "class-hash" });

      // A re-render brings a new context object with the same values, which mustn't restart it.
      const contextCalls = mockedUseClassLabelContext.mock.calls.length;
      rerender(timeline(false, "another-doc-id"));
      expect(mockedUseClassLabelContext.mock.calls.length).toBeGreaterThan(contextCalls);
      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();

      unmount();
      expect(stop).toHaveBeenCalledTimes(1);
    });

    it("starts once a seismogram is linked to a Timeline that mounted without one", () => {
      runInAction(() => linkedSeismogram.set(undefined));
      const { unmount } = render(timeline(false));
      expect(start).not.toHaveBeenCalled();

      act(() => runInAction(() => linkedSeismogram.set(makeSeismogram())));
      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      unmount();
      expect(stop).toHaveBeenCalledTimes(1);
    });

    it("restarts when the seismogram's range changes", () => {
      render(timeline(false));
      expect(start).toHaveBeenCalledTimes(1);

      act(() => linkedSeismogram.get()!.setTimeRange("2026-02-03T00:00:00.000Z", "2026-02-04T00:00:00.000Z"));
      expect(stop).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(2);
    });

    it("never starts the refresh in a read-only pane", () => {
      const { unmount } = render(timeline(true));
      expect(mockedUseClassLabelContext).toHaveBeenCalledWith(model.id, true);
      unmount();
      expect(start).not.toHaveBeenCalled();
      expect(stop).not.toHaveBeenCalled();
    });
  });
});
