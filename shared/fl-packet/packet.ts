// Assembles a clue.context_packet.v2 from one CLUE document.
//
// The projections in this directory each describe one thing; assembly is where the packet becomes
// an account of a whole workspace, and so it is where three whole-packet concerns live that no
// single projection can own:
//
//   - Order. "The tile above the program" is a thing a student says, so the tiles go out in
//     reading order. normalize() already walks rowOrder, so the packet inherits it for free; the
//     tiles inside a Question tile are walked here, right after their question.
//   - Limits. The schema caps tiles at 100, shared models at 20 and run values at 100. Going over
//     does not make a big packet, it makes an invalid one.
//   - Omission. Anything dropped that the student would recognize as their own work — by a
//     projection or by those caps — is declared, or the packet reads as a complete account of a
//     workspace it only partly describes. Placeholder tiles are the deliberate exception: they are
//     the empty scaffolding of an auto-sectioned document, so declaring them would report a
//     workspace fuller than the one the student sees. See tiles.ts.
//
// An omitted[] entry carries a kind and a count and deliberately NO id. That is the schema's
// design, and its own note says why: these are declarations of absence, never addressable and
// never citable as evidence, and the absence of a ref grammar for them IS the enforcement. Naming
// what we dropped would hand the diagnostic something to cite.
//
// The byte-size check reports rather than enforces, with one exception: the tiles inside Question
// tiles are left out, and declared, before a packet is reported over the cap. A packet still over
// it is returned intact and flagged, and the caller decides what to do about it.

import { normalize } from "../ai-summarizer/ai-summarizer";
import { questionTileRows } from "../ai-summarizer/ai-tile-summarizer";
import { DocumentContentSnapshotType } from "../ai-summarizer/ai-summarizer-types";
import { utf8ByteLength } from "../utf8-byte-length";
import {
  dataflowRunValues, ProjectedDataflowTile, projectDataflowTile, RunValue
} from "./dataflow-tile";
import { buildEnvelope, BuildEnvelopeOptions, Envelope } from "./envelope";
import { ProjectedSharedModel, projectSharedModels } from "./shared-models";
import { ProjectedTile, projectTile } from "./tiles";
import { CapabilityContext } from "./capability-context";
import { ActivityContext } from "./activity-context";

// ForeverLearning's per-request context cap, raised from 12,288 after we put the firehose question
// to them. Bytes of UTF-8 JSON, not characters.
export const kMaxPacketBytes = 24576;

// Schema maxItems. These are validity limits, not preferences.
export const kMaxTiles = 100;
export const kMaxSharedModels = 20;
export const kMaxRunValues = 100;

export type PacketTile = (ProjectedTile | ProjectedDataflowTile) & {
  shared_model_ids?: string[];
};

/** Something this packet could not encode: a kind and a count, with nothing to cite. */
export interface Omission {
  kind: string;
  count: number;
}

export interface ContextPacket {
  schema_version: "clue.context_packet.v2";
  envelope: Envelope;
  activity_context?: ActivityContext;
  capability_context?: CapabilityContext;
  workspace_state?: {
    document_id: string;
    revision: string;
    tiles: PacketTile[];
    shared_models?: ProjectedSharedModel[];
    omitted?: Omission[];
  };
  run_state?: { values: RunValue[] };
}

export interface BuildContextPacketOptions {
  content: DocumentContentSnapshotType;
  /** The document this packet describes, and which version of it. Both are required by schema. */
  documentId: string;
  revision: string;
  envelope: BuildEnvelopeOptions;
  activityContext?: ActivityContext;
  capabilityContext?: CapabilityContext;
  caseSampleSize?: number;
}

export interface BuildContextPacketResult {
  packet: ContextPacket;
  /** Size of the packet as UTF-8 JSON, which is what the cap is measured in. */
  bytes: number;
  overLimit: boolean;
}

// Truncated rows are counted from the projected models rather than reported back by the
// projection: case_count is the true total and the rows sent are what survived, so the two
// together already say everything an omission needs, and shared-model projection stays a pure
// projection. Counts across models are summed — one kind, one number, no way to attribute it.
function droppedCases(sharedModels: ProjectedSharedModel[]): number {
  let dropped = 0;
  for (const model of sharedModels) {
    const content = model.content as { cases_truncated?: boolean; case_count?: number;
                                       cases?: unknown[] };
    if (!content.cases_truncated) continue;
    dropped += (content.case_count ?? 0) - (content.cases?.length ?? 0);
  }
  return dropped;
}

/** How many of the tiles inside Question tiles to carry. Each step leaves out more; see buildContextPacket. */
type EmbeddedTiles = "all" | "programs" | "none";

/**
 * The tiles inside Question tiles are carried as long as the packet stays within the cap. Past it, the
 * programs in them are kept and the rest is left out, then those too, so a document that fits without
 * them is never refused because of them. What is left out is declared.
 */
export function buildContextPacket(opts: BuildContextPacketOptions): BuildContextPacketResult {
  const all = assemblePacket(opts, "all");
  if (!all.overLimit) return all;
  const programs = assemblePacket(opts, "programs");
  return programs.overLimit ? assemblePacket(opts, "none") : programs;
}

function assemblePacket(opts: BuildContextPacketOptions, embedded: EmbeddedTiles): BuildContextPacketResult {
  const { normalizedModel } = normalize(opts.content);
  const projection = projectSharedModels(
    normalizedModel, opts.content?.sharedModelMap,
    opts.caseSampleSize !== undefined ? { caseSampleSize: opts.caseSampleSize } : {});

  const omitted: Omission[] = [];

  const allSharedModels = projection.shared_models;
  const sharedModels = allSharedModels.slice(0, kMaxSharedModels);
  if (allSharedModels.length > sharedModels.length) {
    omitted.push({ kind: "shared_models", count: allSharedModels.length - sharedModels.length });
  }
  // A shared_model_ids entry naming a model we dropped is a dangling reference, and an id that
  // resolves to nothing is the fail-open case — the reader cannot tell a model we dropped from one
  // it failed to look up.
  const carried = new Set(sharedModels.map(m => m.model_id));

  // Run values are collected per tile rather than into one list, because they only mean anything
  // beside the tile they came from: a value carries node_id and nothing else, so the reader can
  // only resolve it by finding that node in a tile the packet carries. Collected flat, the values
  // of a tile the cap later drops would stay behind as evidence that resolves to nothing — the
  // same dangling reference shared_model_ids is filtered above to prevent.
  const allTiles: Array<{ tile: PacketTile; runValues: RunValue[] }> = [];
  const rows = normalizedModel.sections.flatMap(section => section.rows);
  // A tile that also sits in one of the document's own rows is not only a question's to leave out.
  const topLevel = new Set(rows.flatMap(row => row.tiles.map(({ model }) => model?.id)));
  const insideQuestion = new Map<string, string[]>();
  const added = new Set<string>();
  let embeddedOut = 0;
  const addTile = (model: any, isEmbedded = false) => {
    const content = model?.content;
    // A tile id names one tile, so a second row pointing at the same tile adds nothing.
    if (!content || added.has(model.id)) return;
    let tile: PacketTile | undefined;
    let tileRunValues: RunValue[] = [];
    if (content.type === "Dataflow") {
      tile = projectDataflowTile(content, model.id, model.title);
      tileRunValues = dataflowRunValues(content);
    } else {
      // projectTile returns undefined for tiles that do not belong in the packet at all.
      tile = projectTile(content, model.id, model.title);
    }
    if (!tile) return;
    added.add(model.id);
    if (isEmbedded && !topLevel.has(model.id) &&
        (embedded === "none" || (embedded === "programs" && content.type !== "Dataflow"))) {
      embeddedOut++;
      return;
    }
    const modelIds = (projection.tileModelIds[model.id] ?? []).filter(id => carried.has(id));
    if (modelIds.length) tile.shared_model_ids = modelIds;
    allTiles.push({ tile, runValues: tileRunValues });
  };
  for (const row of rows) {
    for (const { model } of row.tiles) {
      addTile(model);
      // The program or the answers a student works on inside a Question tile follow the question
      // they belong to. Questions cannot nest.
      const inside = questionTileRows(model?.content, opts.content?.tileMap).flat()
        .filter(inner => inner.content?.type !== "Question");
      inside.forEach(inner => addTile(inner, true));
      if (model?.content?.type === "Question") insideQuestion.set(model.id, inside.map(inner => inner.id));
    }
  }

  const kept = allTiles.slice(0, kMaxTiles);
  const tiles = kept.map(k => k.tile);
  // The tiles follow their question with nothing to mark where it ends, so the question lists the
  // ones it holds. Only those the packet carries: an id that resolves to nothing reads as a tile
  // the reader failed to find. The rest are counted, so a question whose tiles were left out does
  // not read as an empty one.
  const keptIds = new Set(tiles.map(tile => tile.tile_id));
  for (const tile of tiles) {
    // `added` holds every tile that belongs in a packet, so placeholders are not counted as left out.
    const inside = insideQuestion.get(tile.tile_id)?.filter(id => added.has(id));
    if (!inside) continue;
    const content = tile.content as Record<string, unknown>;
    content.tile_ids = inside.filter(id => keptIds.has(id));
    const out = inside.length - (content.tile_ids as string[]).length;
    if (out > 0) content.tiles_omitted = out;
  }
  const tilesOut = allTiles.length - kept.length + embeddedOut;
  if (tilesOut > 0) {
    omitted.push({ kind: "tiles", count: tilesOut });
  }
  // Only from the tiles that survived, so no value outlives the tile that gave it meaning.
  const allRunValues = kept.flatMap(k => k.runValues);
  const runValues = allRunValues.slice(0, kMaxRunValues);
  if (allRunValues.length > runValues.length) {
    omitted.push({ kind: "run_values", count: allRunValues.length - runValues.length });
  }
  const cases = droppedCases(sharedModels);
  if (cases > 0) omitted.push({ kind: "dataset_cases", count: cases });

  const packet: ContextPacket = {
    schema_version: "clue.context_packet.v2",
    envelope: buildEnvelope(opts.envelope),
    ...(opts.capabilityContext ? { capability_context: opts.capabilityContext } : {}),
    ...(opts.activityContext ? { activity_context: opts.activityContext } : {}),
    workspace_state: {
      document_id: opts.documentId,
      revision: opts.revision,
      tiles,
      ...(sharedModels.length ? { shared_models: sharedModels } : {}),
      // Absent rather than empty, so a packet that dropped nothing makes no claim either way.
      ...(omitted.length ? { omitted } : {}),
    },
  };
  // Absent rather than empty: a document with no program has no run to report, which is a
  // different claim from a program that ran and produced nothing.
  if (runValues.length) {
    packet.run_state = { values: runValues };
  }

  const bytes = utf8ByteLength(JSON.stringify(packet));
  return { packet, bytes, overLimit: bytes > kMaxPacketBytes };
}
