/*
 * signal-preparation-reference.json holds scipy's output for the two Butterworth filters on a
 * short synthetic signal. It was made with scipy 1.18.1 by:
 *
 *   import json
 *   import numpy as np
 *   from scipy.signal import butter, sosfilt
 *
 *   def signal(n, fs):
 *       t = np.arange(n) / fs
 *       x = (np.sin(2 * np.pi * 1 * t) + 0.8 * np.sin(2 * np.pi * 5 * t + 0.3)
 *            + 0.6 * np.sin(2 * np.pi * 12 * t + 1.1) + 0.5 * np.sin(2 * np.pi * 30 * t + 2.0))
 *       return x.astype(np.float32).astype(np.float64)
 *
 *   def rounded(a):
 *       return [float(f"{v:.7g}") for v in a]
 *
 *   n = 300
 *   x100 = signal(n, 100)
 *   band = sosfilt(butter(4, [2, 20], "bandpass", fs=100, output="sos"), x100)
 *   x200 = signal(n, 200)
 *   sos = butter(4, 40, "lowpass", fs=200, output="sos")
 *   low = sosfilt(sos, sosfilt(sos, x200)[::-1])[::-1]
 *   json.dump({
 *       "bandPass": {"rate": 100, "order": 4, "lowHz": 2, "highHz": 20,
 *                    "input": rounded(x100), "output": rounded(band)},
 *       "lowPassZeroPhase": {"rate": 200, "order": 4, "cornerHz": 40,
 *                            "input": rounded(x200), "output": rounded(low)},
 *   }, open("signal-preparation-reference.json", "w"))
 */
import { PreprocessingSettings } from "./seismic-model-types";
import {
  bandPass, cutWindows, detrend, lowPassZeroPhase, prepareSegment, resample, taperEnds
} from "./signal-preparation";
import reference from "./signal-preparation-reference.json";

const settings: PreprocessingSettings = {
  taper_seconds: 2,
  anti_alias: { order: 4, corner_hz: 40 },
  bandpass: { order: 4, low_hz: 2, high_hz: 20 },
  min_segment_seconds: 70,
  edge_seconds: 2,
};

function tone(hz: number, rate: number, seconds: number, amplitude = 1): Float32Array {
  const samples = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < samples.length; i++) {
    samples[i] = amplitude * Math.sin(2 * Math.PI * hz * i / rate);
  }
  return samples;
}

function rms(samples: ArrayLike<number>, from = 0, to = samples.length): number {
  let sumSq = 0;
  for (let i = from; i < to; i++) sumSq += samples[i] * samples[i];
  return Math.sqrt(sumSq / (to - from));
}

/** RMS of the middle half, away from the taper and the filters' start-up. */
function middleRms(samples: ArrayLike<number>): number {
  return rms(samples, Math.floor(samples.length / 4), Math.floor(samples.length * 3 / 4));
}

/** The largest difference between two signals, relative to the expected signal's RMS. */
function maxRelativeError(actual: ArrayLike<number>, expected: number[]): number {
  let maxDiff = 0;
  for (let i = 0; i < expected.length; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(actual[i] - expected[i]));
  }
  return maxDiff / rms(expected);
}

describe("detrend", () => {
  it("removes a ramp and an offset, leaving the signal on top of them", () => {
    const signal = tone(10, 100, 10);
    const withTrend = signal.map((y, i) => y + 500 + 0.25 * i);
    const result = detrend(withTrend);
    // A tone has a slight trend of its own, so compare with the detrended tone.
    const expected = detrend(signal);
    for (let i = 0; i < signal.length; i += 37) {
      expect(result[i]).toBeCloseTo(expected[i], 2);
    }
  });

  it("removes a ramp exactly", () => {
    const result = detrend(Float32Array.from({ length: 500 }, (_, i) => 12 - 0.5 * i));
    expect(rms(result)).toBeCloseTo(0, 4);
  });

  it("leaves a mean of zero", () => {
    const result = detrend(Float32Array.from({ length: 1000 }, (_, i) => 40 + (i % 7)));
    const mean = result.reduce((sum, y) => sum + y, 0) / result.length;
    expect(mean).toBeCloseTo(0, 4);
  });

  it("keeps fractions of a count when given integer data", () => {
    const result = detrend(Int32Array.from([0, 1, 0, 1, 0, 1]));
    expect(result).toBeInstanceOf(Float32Array);
    expect(result.some(y => !Number.isInteger(y))).toBe(true);
  });

  it("handles empty and single-sample input", () => {
    expect(detrend([])).toHaveLength(0);
    expect(Array.from(detrend([7]))).toEqual([0]);
  });
});

describe("taperEnds", () => {
  it("is zero at both ends, one in the middle, and symmetric", () => {
    const samples = new Float32Array(1000).fill(1);
    taperEnds(samples, 100, 2);
    expect(samples[0]).toBe(0);
    expect(samples[999]).toBe(0);
    expect(samples[100]).toBeCloseTo(0.5, 5);
    expect(samples[899]).toBeCloseTo(0.5, 5);
    expect(samples[199]).toBeLessThan(1);
    expect(samples[200]).toBe(1);
    expect(samples[799]).toBe(1);
    expect(samples[500]).toBe(1);
  });

  it("shortens a taper that is longer than half the samples", () => {
    const samples = new Float32Array(10).fill(1);
    taperEnds(samples, 100, 2);
    expect(samples[0]).toBe(0);
    expect(samples[9]).toBe(0);
    expect(samples[4]).toBeGreaterThan(0);
    expect(samples[4]).toBeLessThan(1);
  });
});

describe("lowPassZeroPhase", () => {
  it("matches scipy's forward-backward Butterworth low-pass", () => {
    const { rate, order, cornerHz, input, output } = reference.lowPassZeroPhase;
    const samples = Float32Array.from(input);
    lowPassZeroPhase(samples, rate, order, cornerHz);
    expect(maxRelativeError(samples, output)).toBeLessThan(1e-4);
  });

  it("doesn't shift a pulse in time", () => {
    const samples = new Float32Array(401);
    samples[200] = 1;
    lowPassZeroPhase(samples, 200, 4, 40);
    const peak = samples.indexOf(Math.max(...samples));
    expect(peak).toBe(200);
    expect(samples[190]).toBeCloseTo(samples[210], 5);
  });
});

describe("bandPass", () => {
  it("matches scipy's Butterworth band-pass", () => {
    const { rate, order, lowHz, highHz, input, output } = reference.bandPass;
    const samples = Float32Array.from(input);
    bandPass(samples, rate, order, lowHz, highHz);
    expect(maxRelativeError(samples, output)).toBeLessThan(1e-4);
  });

  it("is causal: nothing comes out before the pulse goes in", () => {
    const samples = new Float32Array(400);
    samples[200] = 1;
    bandPass(samples, 100, 4, 2, 20);
    expect(samples.slice(0, 200).every(y => y === 0)).toBe(true);
    expect(samples[200]).not.toBe(0);
  });
});

describe("resample", () => {
  it("returns the same samples when the rates match", () => {
    const samples = tone(10, 100, 1);
    expect(resample(samples, 100, 100)).toBe(samples);
  });

  it("keeps every other sample from 200 to 100 Hz", () => {
    const result = resample(Float32Array.from([0, 1, 2, 3, 4, 5]), 200, 100);
    expect(Array.from(result)).toEqual([0, 2, 4]);
  });

  it("interpolates from 50 to 100 Hz", () => {
    const result = resample(Float32Array.from([0, 2, 4]), 50, 100);
    expect(result).toHaveLength(6);
    expect(result[0]).toBe(0);
    expect(result[5]).toBe(4);
  });
});

describe("prepareSegment", () => {
  it("passes a 10 Hz tone", () => {
    const prepared = prepareSegment(tone(10, 100, 120), 100, 100, settings)!;
    expect(middleRms(prepared) / Math.SQRT1_2).toBeGreaterThan(0.95);
  });

  it("strongly reduces a 30 Hz tone", () => {
    const prepared = prepareSegment(tone(30, 100, 120), 100, 100, settings)!;
    expect(middleRms(prepared) / Math.SQRT1_2).toBeLessThan(0.1);
  });

  it("strongly reduces a 0.5 Hz tone", () => {
    const prepared = prepareSegment(tone(0.5, 100, 120), 100, 100, settings)!;
    expect(middleRms(prepared) / Math.SQRT1_2).toBeLessThan(0.1);
  });

  it("removes a 70 Hz tone at 200 Hz before it can fold down to 30 Hz", () => {
    const input = tone(70, 200, 120);
    // Without the low-pass, keeping every other sample turns 70 Hz into a full-strength 30 Hz tone.
    expect(middleRms(resample(input, 200, 100)) / Math.SQRT1_2).toBeGreaterThan(0.95);

    // The band-pass alone would leave a 30 Hz tone at several percent (see the 30 Hz test).
    const prepared = prepareSegment(input, 200, 100, settings)!;
    expect(middleRms(prepared) / Math.SQRT1_2).toBeLessThan(0.001);
  });

  it.each([50, 100, 200])("gives 100 Hz output from a %i Hz station", rate => {
    const prepared = prepareSegment(tone(10, rate, 120), rate, 100, settings)!;
    expect(prepared).toHaveLength(12000);
    // Linear interpolation from 50 Hz weakens a 10 Hz tone by about 14%.
    expect(middleRms(prepared) / Math.SQRT1_2).toBeGreaterThan(rate === 50 ? 0.8 : 0.95);
  });

  it("removes a large offset and drift from integer counts", () => {
    const counts = Int32Array.from({ length: 12000 }, (_, i) =>
      Math.round(250000 + 3 * i + 100 * Math.sin(2 * Math.PI * 10 * i / 100)));
    const prepared = prepareSegment(counts, 100, 100, settings)!;
    expect(middleRms(prepared) / (100 * Math.SQRT1_2)).toBeGreaterThan(0.95);
    expect(middleRms(prepared) / (100 * Math.SQRT1_2)).toBeLessThan(1.05);
  });

  it("tapers the ends", () => {
    const prepared = prepareSegment(tone(10, 100, 120), 100, 100, settings)!;
    expect(rms(prepared, 0, 50)).toBeLessThan(0.1);
    expect(rms(prepared, 11950, 12000)).toBeLessThan(0.1);
  });

  it("skips a segment shorter than the minimum", () => {
    expect(prepareSegment(tone(10, 100, 69.99), 100, 100, settings)).toBeNull();
    expect(prepareSegment(tone(10, 100, 70), 100, 100, settings)).not.toBeNull();
  });

  it("doesn't change its input", () => {
    const input = tone(10, 200, 120);
    const copy = input.slice();
    prepareSegment(input, 200, 100, settings);
    expect(input).toEqual(copy);
  });
});

describe("cutWindows", () => {
  const minute = 60000;
  const t0 = Date.UTC(2025, 9, 20, 12, 0, 0);

  it("starts windows on minute boundaries, the first at or after the segment's start", () => {
    // 12:00:30 to 12:05:30
    const windows = cutWindows(t0 + 30000, 300 * 100, 100, 60, 2);
    expect(windows.map(w => w.startMs)).toEqual([t0 + minute, t0 + 2 * minute, t0 + 3 * minute, t0 + 4 * minute]);
    expect(windows.map(w => w.offset)).toEqual([3000, 9000, 15000, 21000]);
  });

  it("skips a window that starts within the edge of the segment's start", () => {
    // Starts 1 s before the minute: the window at 12:01 is too close to the start.
    const windows = cutWindows(t0 + 59000, 300 * 100, 100, 60, 2);
    expect(windows[0].startMs).toBe(t0 + 2 * minute);
  });

  it("keeps a window that starts exactly the edge after the segment's start", () => {
    const windows = cutWindows(t0 + 58000, 300 * 100, 100, 60, 2);
    expect(windows[0]).toEqual({ startMs: t0 + minute, offset: 200 });
  });

  it("skips a window that ends within the edge of the segment's end", () => {
    // 12:00:30 to 12:03:01: the window ending at 12:03 is too close to the end.
    const windows = cutWindows(t0 + 30000, 151 * 100, 100, 60, 2);
    expect(windows.map(w => w.startMs)).toEqual([t0 + minute]);
    // One more second of data, and it fits.
    expect(cutWindows(t0 + 30000, 152 * 100, 100, 60, 2)).toHaveLength(2);
  });

  it("skips the first and last minutes of a whole day", () => {
    const dayStart = Date.UTC(2025, 9, 20);
    const windows = cutWindows(dayStart, 86400 * 100, 100, 60, 2);
    expect(windows).toHaveLength(1438);
    expect(windows[0].startMs).toBe(dayStart + minute);
    expect(windows[1437].startMs).toBe(dayStart + 1438 * minute);
  });

  it("returns nothing for a segment with no whole window clear of its edges", () => {
    // 80 s of data, from 12:00:30 to 12:01:50, but no whole minute lies inside it.
    expect(cutWindows(t0 + 30000, 80 * 100, 100, 60, 2)).toEqual([]);
    expect(cutWindows(t0, 0, 100, 60, 2)).toEqual([]);
  });

  it("gives the same windows for the same moment however the segment starts", () => {
    const a = cutWindows(t0 + 10000, 600 * 100, 100, 60, 2);
    const b = cutWindows(t0 + 4 * minute + 12340, 600 * 100, 100, 60, 2);
    const shared = a.filter(w => b.some(other => other.startMs === w.startMs));
    expect(shared.length).toBeGreaterThan(0);
    for (const w of [...a, ...b]) expect(w.startMs % minute).toBe(0);
  });

  it("places a window's first sample at the nearest sample when the start falls between two", () => {
    // The segment starts 4 ms after a sample would fall on the minute.
    const windows = cutWindows(t0 + 30004, 300 * 100, 100, 60, 2);
    expect(windows[0]).toEqual({ startMs: t0 + minute, offset: 3000 });
  });
});
