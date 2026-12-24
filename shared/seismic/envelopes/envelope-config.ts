/**
 * Envelope tile cache level configuration.
 *
 * Level spacings must satisfy the integer multiple constraint:
 * each level's spacing must be an exact integer multiple of the next finer level.
 *
 * Starting configuration: L0 targets ~6 months, K = 100.
 * See docs/seismic/envelope-tile-cache-design.md for rationale.
 */

/** Layout version -- update this when other constants change */
export const ENVELOPE_LAYOUT_VERSION = 2;

/** ~6 months */
export const L0_SPACING = 15750;

/** Scale factor between adjacent levels. */
export const K_FACTOR = 100;

/** Point spacing in seconds for each level, coarsest (L0) to finest (L2). */
export const LEVEL_SPACINGS = [L0_SPACING, L0_SPACING / K_FACTOR, L0_SPACING / (K_FACTOR ** 2)];

/** Number of envelope points per tile for L0 and L1. */
export const BASE_POINTS_PER_TILE = 1000;

/** L2 uses more points per tile to reduce total tile count. */
export const L2_TILE_MULTIPLIER = 20;

/**
 * Number of envelope points per tile, indexed by level.
 * L0/L1: 1000 points, L2: 20000 points.
 */
export const POINTS_PER_TILE = [
  BASE_POINTS_PER_TILE, BASE_POINTS_PER_TILE, BASE_POINTS_PER_TILE * L2_TILE_MULTIPLIER
];

/** Number of stored envelope levels. */
export const NUM_LEVELS = LEVEL_SPACINGS.length;

/** The finest (highest-resolution) stored envelope level. */
export const FINEST_LEVEL = NUM_LEVELS - 1;

/**
 * Fixed amplitude range per instrument type (second char of SEED channel code).
 * Physical units: H/L = m/s (velocity), N = m/s² (acceleration).
 */
export const AMPLITUDE_RANGES: Record<string, number> = {
  H: 0.05,  // High-gain seismometer, ±0.05 m/s
  L: 0.05,  // Low-gain seismometer, ±0.05 m/s
  N: 40,    // Accelerometer, ±40 m/s²
};

/** Sentinel value for "no data" in Int16 envelope arrays. */
export const NO_DATA_SENTINEL = -32768;

function getUrlParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(name);
}

/** S3 bucket where envelope tiles are stored. */
export const S3_BUCKET = "models-resources";
export const S3_STAGING_BUCKET = "models-resources-qa";

/** Token-service environment for envelope uploads; ?tokenServiceEnv=staging for testing. */
export function getTokenServiceEnv(): "staging" | "production" {
  return getUrlParam("tokenServiceEnv") === "staging" ? "staging" : "production";
}

function getS3Bucket() {
  return getTokenServiceEnv() === "staging" ? S3_STAGING_BUCKET : S3_BUCKET;
}

/** AWS region of the envelope tile bucket. */
export const AWS_REGION = "us-east-1";

/** S3 key prefix for envelope tiles. */
export const S3_PREFIX = "collaborative-learning/envelopes/";

/** Base URL of the S3 bucket hosting envelope tiles. */
export function getTileBaseUrl() {
  return `https://${getS3Bucket()}.s3.amazonaws.com/`;
}

/**
 * Duration of each raw data fetch chunk in seconds. It must divide a day evenly, since each chunk
 * is read from a single day's file.
 */
export const RAW_CHUNK_DURATION = 7200; // 2 hours
