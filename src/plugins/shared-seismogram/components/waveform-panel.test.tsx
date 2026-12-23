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
const mockDefaultQueryResult = {
  level: 1,
  data: [[1], [-1], [1]],
  amplitudeRange: 0.05,
  dataRange: { min: -1, max: 1 },
  average: 0,
  isLoading: false,
};
const mockQuery = jest.fn().mockReturnValue(mockDefaultQueryResult);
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

  describe("y range", () => {
    const OriginalResizeObserver = global.ResizeObserver;
    const mockUPlot = jest.requireMock("uplot") as jest.Mock;

    beforeEach(() => {
      // A ResizeObserver that reports a width immediately so pixelWidth > 0
      global.ResizeObserver = class {
        constructor(private cb: ResizeObserverCallback) {}
        observe() { this.cb([{ contentRect: { width: 500 } }] as any, this as any); }
        unobserve() { /* noop */ }
        disconnect() { /* noop */ }
      } as any;
      mockUPlot.mockClear();
    });

    afterEach(() => {
      global.ResizeObserver = OriginalResizeObserver;
      mockQuery.mockReturnValue(mockDefaultQueryResult);
    });

    // Renders the panel with the given query result and returns the y range uPlot would use
    function renderYRange(result: { average: number, amplitudeRange: number, min: number, max: number }) {
      const { average, amplitudeRange, min, max } = result;
      mockQuery.mockReturnValue({ ...mockDefaultQueryResult, average, amplitudeRange, dataRange: { min, max } });
      render(<WaveformPanel sharedSeismogram={sharedSeismogram} startTime={START} endTime={END} />);
      const opts = mockUPlot.mock.calls[0][0];
      return () => opts.scales.y.range() as [number, number];
    }

    function expectRange(actual: [number, number], expected: [number, number]) {
      expect(actual[0]).toBeCloseTo(expected[0]);
      expect(actual[1]).toBeCloseTo(expected[1]);
    }

    it("is centered on zero when the data averages zero", () => {
      const getRange = renderYRange({ average: 0, amplitudeRange: 2, min: -2, max: 2 });
      // The largest distance from the average is 2, scaled by 1.2
      expectRange(getRange(), [-2.4, 2.4]);
    });

    it("is centered on a positive average", () => {
      const getRange = renderYRange({ average: 10, amplitudeRange: 12, min: 8, max: 12 });
      expectRange(getRange(), [7.6, 12.4]);
    });

    it("is centered on a negative average", () => {
      const getRange = renderYRange({ average: -10, amplitudeRange: 12, min: -12, max: -8 });
      expectRange(getRange(), [-12.4, -7.6]);
    });

    it("is centered on the average rather than the midpoint of the data", () => {
      // The midpoint of the data is 11, but most of it sits near 10
      const getRange = renderYRange({ average: 10, amplitudeRange: 13, min: 9, max: 13 });
      // The largest distance from the average is 3 (to the max), scaled by 1.2
      const range = getRange();
      expectRange(range, [6.4, 13.6]);
      expect((range[0] + range[1]) / 2).toBeCloseTo(10);
    });

    it("uses the amplitude range around the average when the data is uniform", () => {
      const getRange = renderYRange({ average: 10, amplitudeRange: 10, min: 10, max: 10 });
      expectRange(getRange(), [-2, 22]);
    });

    it("recenters when new data arrives without recreating the chart", () => {
      const getRange = renderYRange({ average: 10, amplitudeRange: 12, min: 8, max: 12 });
      expectRange(getRange(), [7.6, 12.4]);

      mockQuery.mockReturnValue({
        ...mockDefaultQueryResult, average: -5, amplitudeRange: 6, dataRange: { min: -6, max: -4 }
      });
      act(() => { runInAction(() => { mockService.envelopeInvalidationCount++; }); });

      expect(mockUPlot).toHaveBeenCalledTimes(1);
      expectRange(getRange(), [-6.2, -3.8]);
    });
  });
});
