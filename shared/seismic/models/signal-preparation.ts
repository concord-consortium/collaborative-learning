import { filter } from "seisplotjs";
import { PreprocessingSettings } from "./seismic-model-types";

/**
 * Removes the least-squares line from the samples, which also leaves them with a mean of zero.
 * Returns floats whatever the input's type: station data arrives as integer counts, and a result
 * kept in an integer array would be truncated to whole counts.
 */
export function detrend(samples: ArrayLike<number>): Float32Array {
  const n = samples.length;
  const out = new Float32Array(n);
  if (n === 0) return out;

  // With x measured from the middle sample, the fitted line is mean + slope * x.
  const mid = (n - 1) / 2;
  let sumY = 0;
  let sumXY = 0;
  for (let i = 0; i < n; i++) {
    sumY += samples[i];
    sumXY += (i - mid) * samples[i];
  }
  const mean = sumY / n;
  const sumX2 = n * (n * n - 1) / 12;
  const slope = sumX2 > 0 ? sumXY / sumX2 : 0;

  for (let i = 0; i < n; i++) {
    out[i] = samples[i] - mean - slope * (i - mid);
  }
  return out;
}

/**
 * Applies half of a Hann window to each end of the samples, in place: zero at the first and last
 * sample, rising to one `seconds` in from each end. A taper longer than half the samples is
 * shortened to half.
 */
export function taperEnds(samples: Float32Array, rate: number, seconds: number): void {
  const length = Math.min(Math.round(seconds * rate), Math.floor(samples.length / 2));
  for (let i = 0; i < length; i++) {
    const factor = 0.5 - 0.5 * Math.cos(Math.PI * i / length);
    samples[i] *= factor;
    samples[samples.length - 1 - i] *= factor;
  }
}

/**
 * Butterworth low-pass, in place, run forward and then backward so that it doesn't shift the
 * signal in time. The two passes double the filter's attenuation.
 */
export function lowPassZeroPhase(samples: Float32Array, rate: number, order: number, cornerHz: number): void {
  const lowPass = () => filter.createButterworth(order, filter.LOW_PASS, 0, cornerHz, 1 / rate);
  lowPass().filterInPlace(samples);
  samples.reverse();
  lowPass().filterInPlace(samples);
  samples.reverse();
}

/**
 * Butterworth band-pass, in place. Unlike lowPassZeroPhase it runs forward only, so it delays the
 * signal slightly and nothing appears in the output before it appears in the input.
 */
export function bandPass(samples: Float32Array, rate: number, order: number, lowHz: number, highHz: number): void {
  filter.createButterworth(order, filter.BAND_PASS, lowHz, highHz, 1 / rate).filterInPlace(samples);
}

/**
 * The resampling SeismicModelRunner uses: keeps every nth sample when the source rate is a whole
 * multiple of the target (200 → 100 Hz), and interpolates linearly otherwise (50 → 100 Hz).
 * Returns the same array when the rates match.
 *
 * Going to a lower rate folds anything above half the target rate back into the signal, so
 * low-pass the samples first (lowPassZeroPhase).
 *
 * The interpolation spreads the output evenly from the first input sample to the last, so its
 * samples are slightly further apart than the target rate says: from 50 to 100 Hz the output runs
 * 10 ms late by the end. Where an output sample falls between two input samples therefore varies
 * along the data, and with it how much of the higher frequencies is lost. resampleToRate doesn't
 * have this; prepareSegment uses that one.
 */
export function resample(samples: Float32Array, sourceRate: number, targetRate: number): Float32Array {
  if (sourceRate === targetRate) return samples;

  const decimationRatio = sourceRate / targetRate;
  if (decimationRatio > 1 && Number.isInteger(decimationRatio)) {
    const decimated = new Float32Array(Math.floor(samples.length / decimationRatio));
    for (let i = 0; i < decimated.length; i++) {
      decimated[i] = samples[i * decimationRatio];
    }
    return decimated;
  }

  const targetLength = Math.round(samples.length * targetRate / sourceRate);
  if (targetLength <= 1) {
    return new Float32Array(targetLength > 0 ? [samples[0]] : []);
  }
  const out = new Float32Array(targetLength);
  const step = (samples.length - 1) / (targetLength - 1);
  for (let i = 0; i < targetLength; i++) {
    const srcIdx = i * step;
    const lo = Math.floor(srcIdx);
    const hi = Math.min(lo + 1, samples.length - 1);
    const frac = srcIdx - lo;
    out[i] = samples[lo] * (1 - frac) + samples[hi] * frac;
  }
  return out;
}

/**
 * Resamples so that output sample i is the signal at exactly i / targetRate seconds: by keeping
 * every nth sample when the source rate is a whole multiple of the target, and by linear
 * interpolation otherwise. The output covers the same time as the input, so past the last input
 * sample it repeats that sample. Returns the same array when the rates match.
 *
 * Linear interpolation weakens higher frequencies: from 50 to 100 Hz it passes about 91% of a
 * 10 Hz tone and 77% of an 18 Hz one. Resampling in the frequency domain with a Hann window, as
 * ObsPy does by default, loses far more there (it passes about 65% and 18%).
 */
export function resampleToRate(samples: Float32Array, sourceRate: number, targetRate: number): Float32Array {
  if (sourceRate === targetRate) return samples;

  const ratio = sourceRate / targetRate;
  if (Number.isInteger(ratio)) {
    // Every nth sample, including a last one that an input of uneven length leaves on its own.
    const kept = new Float32Array(Math.ceil(samples.length / ratio));
    for (let i = 0; i < kept.length; i++) kept[i] = samples[i * ratio];
    return kept;
  }

  const out = new Float32Array(Math.round(samples.length / ratio));
  const last = samples.length - 1;
  for (let i = 0; i < out.length; i++) {
    const srcIdx = i * ratio;
    const lo = Math.min(Math.floor(srcIdx), last);
    const hi = Math.min(lo + 1, last);
    const frac = srcIdx - lo;
    out[i] = samples[lo] * (1 - frac) + samples[hi] * frac;
  }
  return out;
}

/**
 * Prepares one segment (a continuous stretch of station data, with no gaps) for a model: detrend,
 * taper, low-pass when the data is recorded faster than the model's rate, resample to the model's
 * rate, then band-pass. Returns the prepared samples at `targetRate`, or null when the segment is
 * shorter than the settings' minimum and should be skipped.
 *
 * Call it once per segment. Data on either side of a gap must not be prepared together.
 */
export function prepareSegment(
  samples: ArrayLike<number>, rate: number, targetRate: number, settings: PreprocessingSettings
): Float32Array | null {
  if (samples.length / rate < settings.min_segment_seconds) return null;

  const prepared = detrend(samples);
  taperEnds(prepared, rate, settings.taper_seconds);
  if (rate > targetRate) {
    lowPassZeroPhase(prepared, rate, settings.anti_alias.order, settings.anti_alias.corner_hz);
  }
  const resampled = resampleToRate(prepared, rate, targetRate);
  bandPass(resampled, targetRate, settings.bandpass.order, settings.bandpass.low_hz, settings.bandpass.high_hz);
  return resampled;
}

/** A window of a prepared segment: when it starts, and where its first sample is. */
export interface SegmentWindow {
  startMs: number;   // epoch ms
  offset: number;    // index of the window's first sample in the segment
}

/**
 * Finds the windows to cut from a prepared segment. `sampleCount` and `rate` describe the
 * prepared samples, so `rate` is the model's rate, not the station's. Windows start on whole
 * multiples of the window length since the epoch (minute boundaries for 60-second windows), so a
 * given moment always falls in the same window however the data around it was divided into
 * segments. A window is left out when it starts less than `edgeSeconds` after the segment's start
 * or ends less than `edgeSeconds` before its end, where the taper and the filters' start-up
 * distort the data.
 */
export function cutWindows(
  startMs: number, sampleCount: number, rate: number, windowSeconds: number, edgeSeconds: number
): SegmentWindow[] {
  const windowMs = windowSeconds * 1000;
  const edgeMs = edgeSeconds * 1000;
  const samplesPerWindow = Math.round(windowSeconds * rate);
  const endMs = startMs + sampleCount / rate * 1000;

  const windows: SegmentWindow[] = [];
  for (let t = Math.ceil(startMs / windowMs) * windowMs; t + windowMs + edgeMs <= endMs; t += windowMs) {
    if (t - startMs < edgeMs) continue;
    const offset = Math.round((t - startMs) / 1000 * rate);
    // When a window isn't a whole number of samples and the edge is under a sample, rounding
    // can push the last window past the end.
    if (offset + samplesPerWindow > sampleCount) break;
    windows.push({ startMs: t, offset });
  }
  return windows;
}
