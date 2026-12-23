import { act, render } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import React from "react";
import { DateTime } from "luxon";
import { WaveformPanel } from "./waveform-panel";
import { SharedSeismogram, SharedSeismogramType } from "../shared-seismogram";

// Mock uPlot — canvas won't work in jsdom
jest.mock("uplot", () => {
  return jest.fn().mockImplementation(() => ({
    setData: jest.fn(),
    setSize: jest.fn(),
    destroy: jest.fn(),
  }));
});

// Mock useStores to provide a mock query service
const mockQuery = jest.fn().mockReturnValue({
  level: 1,
  data: [[], [], []],
  amplitudeRange: 0.05,
  isLoading: false,
});
const mockLoadViewport = jest.fn();
const mockReleaseViewport = jest.fn();

// Observable so envelopeInvalidationCount bumps re-render the observer component
const mockService = observable({
  envelopeInvalidationCount: 0,
  query: mockQuery,
  loadViewport: mockLoadViewport,
  releaseViewport: mockReleaseViewport,
});

jest.mock("../../../hooks/use-stores", () => ({
  useStores: () => ({ seismicQueryService: mockService }),
}));

const START = DateTime.fromISO("2026-02-01T00:00:00Z");
const END = DateTime.fromISO("2026-02-02T00:00:00Z");

describe("WaveformPanel", () => {
  let sharedSeismogram: SharedSeismogramType;

  beforeEach(() => {
    sharedSeismogram = SharedSeismogram.create();
    sharedSeismogram.setStation({ network: "AK", station: "K204", location: "", channel: "HNZ" });
    mockQuery.mockClear();
    mockLoadViewport.mockClear();
    mockReleaseViewport.mockClear();
  });

  it("renders the container div", () => {
    const { container } = render(
      <WaveformPanel
        sharedSeismogram={sharedSeismogram}
        startTime={START}
        endTime={END}
      />
    );
    expect(container.querySelector(".waveform-panel")).toBeInTheDocument();
    expect(container.querySelector(".waveform-panel-display")).toBeInTheDocument();
  });

  it("does not call query when pixelWidth is 0 (no container size yet)", () => {
    render(
      <WaveformPanel
        sharedSeismogram={sharedSeismogram}
        startTime={START}
        endTime={END}
      />
    );
    // ResizeObserver doesn't fire in jsdom, so pixelWidth stays 0
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("draws the overview mode in black", () => {
    const OriginalResizeObserver = global.ResizeObserver;
    global.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe() { this.cb([{ contentRect: { width: 500 } }] as any, this as any); }
      unobserve() { /* noop */ }
      disconnect() { /* noop */ }
    } as any;
    const mockUPlot = jest.requireMock("uplot") as jest.Mock;
    mockUPlot.mockClear();
    try {
      const { container } = render(
        <WaveformPanel mode="overview" sharedSeismogram={sharedSeismogram} startTime={START} endTime={END} />
      );
      expect(container.querySelector(".waveform-panel")).toHaveClass("mode-overview");
      const opts = mockUPlot.mock.calls[0][0];
      expect(opts.series[1].stroke).toBe("rgb(0, 0, 0)");
      expect(opts.bands[0].fill).toBe("rgba(0, 0, 0, 0.6)");
    } finally {
      global.ResizeObserver = OriginalResizeObserver;
    }
  });

  it("re-runs loadViewport when the envelope invalidation count is bumped", () => {
    jest.useFakeTimers();
    const OriginalResizeObserver = global.ResizeObserver;
    // A ResizeObserver that reports a width immediately so pixelWidth > 0
    global.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe() { this.cb([{ contentRect: { width: 500 } }] as any, this as any); }
      unobserve() { /* noop */ }
      disconnect() { /* noop */ }
    } as any;
    try {
      render(
        <WaveformPanel sharedSeismogram={sharedSeismogram} startTime={START} endTime={END} />
      );
      act(() => { jest.advanceTimersByTime(200); });  // past the 150ms debounce
      expect(mockLoadViewport).toHaveBeenCalledTimes(1);

      act(() => { runInAction(() => { mockService.envelopeInvalidationCount++; }); });
      act(() => { jest.advanceTimersByTime(200); });
      expect(mockLoadViewport).toHaveBeenCalledTimes(2);
    } finally {
      global.ResizeObserver = OriginalResizeObserver;
      jest.useRealTimers();
    }
  });

  it("releases its view when it unmounts", () => {
    jest.useFakeTimers();
    const OriginalResizeObserver = global.ResizeObserver;
    // A ResizeObserver that reports a width immediately so pixelWidth > 0
    global.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe() { this.cb([{ contentRect: { width: 500 } }] as any, this as any); }
      unobserve() { /* noop */ }
      disconnect() { /* noop */ }
    } as any;
    try {
      const { unmount } = render(
        <WaveformPanel sharedSeismogram={sharedSeismogram} startTime={START} endTime={END} />
      );
      act(() => { jest.advanceTimersByTime(200); });  // past the 150ms debounce
      const callerId = mockLoadViewport.mock.calls[0][0];
      expect(mockReleaseViewport).not.toHaveBeenCalled();

      unmount();
      expect(mockReleaseViewport).toHaveBeenCalledTimes(1);
      expect(mockReleaseViewport).toHaveBeenCalledWith(callerId);
    } finally {
      global.ResizeObserver = OriginalResizeObserver;
      jest.useRealTimers();
    }
  });

  it("releases its view while it is hidden, and loads again when it is shown", () => {
    jest.useFakeTimers();
    const OriginalResizeObserver = global.ResizeObserver;
    let reportWidth: (width: number) => void = () => undefined;
    global.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe() {
        reportWidth = width => this.cb([{ contentRect: { width } }] as any, this as any);
        reportWidth(500);
      }
      unobserve() { /* noop */ }
      disconnect() { /* noop */ }
    } as any;
    try {
      render(
        <WaveformPanel sharedSeismogram={sharedSeismogram} startTime={START} endTime={END} />
      );
      act(() => { jest.advanceTimersByTime(200); });  // past the 150ms debounce
      const callerId = mockLoadViewport.mock.calls[0][0];

      act(() => { reportWidth(400); });
      expect(mockReleaseViewport).not.toHaveBeenCalled();

      act(() => { reportWidth(0); });
      expect(mockReleaseViewport).toHaveBeenCalledTimes(1);
      expect(mockReleaseViewport).toHaveBeenCalledWith(callerId);

      mockLoadViewport.mockClear();
      act(() => { reportWidth(500); });
      act(() => { jest.advanceTimersByTime(200); });
      expect(mockLoadViewport).toHaveBeenCalledTimes(1);
    } finally {
      global.ResizeObserver = OriginalResizeObserver;
      jest.useRealTimers();
    }
  });

  it("releases its view of one station when it changes to another", () => {
    jest.useFakeTimers();
    const OriginalResizeObserver = global.ResizeObserver;
    // A ResizeObserver that reports a width immediately so pixelWidth > 0
    global.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe() { this.cb([{ contentRect: { width: 500 } }] as any, this as any); }
      unobserve() { /* noop */ }
      disconnect() { /* noop */ }
    } as any;
    try {
      render(
        <WaveformPanel sharedSeismogram={sharedSeismogram} startTime={START} endTime={END} />
      );
      act(() => { jest.advanceTimersByTime(200); });  // past the 150ms debounce
      const callerId = mockLoadViewport.mock.calls[0][0];

      act(() => {
        sharedSeismogram.setStation({ network: "AK", station: "K205", location: "", channel: "HNZ" });
      });
      expect(mockReleaseViewport).toHaveBeenCalledTimes(1);
      expect(mockReleaseViewport).toHaveBeenCalledWith(callerId);

      act(() => { jest.advanceTimersByTime(200); });
      expect(mockLoadViewport).toHaveBeenCalledTimes(2);
      expect(mockLoadViewport.mock.calls[1][1].stationData).toMatchObject({ station: "K205" });
    } finally {
      global.ResizeObserver = OriginalResizeObserver;
      jest.useRealTimers();
    }
  });

  it("releases its view when it unmounts after getting a station", () => {
    const OriginalResizeObserver = global.ResizeObserver;
    // A ResizeObserver that reports a width immediately so pixelWidth > 0
    global.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe() { this.cb([{ contentRect: { width: 500 } }] as any, this as any); }
      unobserve() { /* noop */ }
      disconnect() { /* noop */ }
    } as any;
    try {
      const noStation = SharedSeismogram.create();
      const { unmount } = render(
        <WaveformPanel sharedSeismogram={noStation} startTime={START} endTime={END} />
      );
      act(() => { noStation.setStation({ network: "AK", station: "K204", location: "", channel: "HNZ" }); });
      unmount();
      expect(mockReleaseViewport).toHaveBeenCalledTimes(1);
    } finally {
      global.ResizeObserver = OriginalResizeObserver;
    }
  });
});
