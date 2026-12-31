/**
 * Per-tile-type capability registry plus document classification.
 *
 * The type-level flags say what a tile *can* hold. Classifying a real document also applies
 * instance-level checks (does this Text tile actually have text?), so `computedModality` describes
 * the document in front of us rather than the tile types it happens to use.
 */
import { tileTypes } from "./tile-types";
import { slateToMarkdown } from "./slate-to-markdown";

/**
 * What a document needs to be shown to the model: its student text, a picture of it, both, or
 * neither. The harness re-exports this from `src/schemas.ts`, where the matching list of strings
 * validates the values it reads from disk.
 */
export type Modality = "mixed" | "text-only" | "visual-only" | "empty";

export interface TileRepresentationCapability {
  /** Can students author text content in this tile type? */
  containsStudentText: boolean;
  /** How well the current text summarizer carries this tile type. */
  summaryFidelity: "full" | "partial" | "stub" | "fallback";
  /** Does an image add information that text cannot carry? */
  requiresVisualRepresentation: boolean;
}

function capability(
  containsStudentText: boolean,
  summaryFidelity: TileRepresentationCapability["summaryFidelity"],
  requiresVisualRepresentation: boolean
): TileRepresentationCapability {
  return { containsStudentText, summaryFidelity, requiresVisualRepresentation };
}

/**
 * Unlisted tile types are conservatively treated as visual so nothing silently drops out of an
 * image-based representation.
 */
export const unknownTileCapability: TileRepresentationCapability = capability(false, "fallback", true);

/**
 * Several `fallback` types can in fact hold typed text (DataCard field values, for one). This
 * records that as a known simplification rather than guessing per type; an instance-level check
 * could upgrade them later, and anything noticed while authoring fixtures is recorded in the
 * synthetic corpus's expectations.json.
 */
export const tileCapabilities: Record<string, TileRepresentationCapability> = {
  Text: capability(true, "full", false),
  Table: capability(true, "full", false),
  Dataflow: capability(true, "full", true),
  Graph: capability(false, "full", true),
  Simulator: capability(false, "partial", true),
  // A Question tile is a container: its children classify individually (see classifyDocument).
  Question: capability(false, "partial", false),
  // The summarizer emits a table of the drawing's objects — geometry, colors, labels and any
  // text — so the summary carries what the tile holds. A table is still not a picture, which
  // is why an image is required all the same.
  Drawing: capability(true, "full", true),
  Image: capability(false, "stub", true),
  Geometry: capability(false, "fallback", true),
  // The names and expressions a student types are stored in the shared variables, not in the tile.
  Diagram: capability(false, "full", true),
  BarGraph: capability(false, "fallback", true),
  DataCard: capability(false, "fallback", true),
  Numberline: capability(false, "fallback", true),
  Expression: capability(false, "fallback", true),
  Flowchart: capability(true, "full", true),
  Timeline: capability(false, "fallback", true),
  WaveRunner: capability(false, "fallback", true),
  AI: capability(false, "fallback", true),
  ErrorTest: capability(false, "fallback", true),
  Starter: capability(false, "fallback", true),
  IframeInteractive: capability(false, "fallback", true),
  Placeholder: capability(false, "full", false),
  Unknown: unknownTileCapability
};

export function getTileCapability(tileType: string): TileRepresentationCapability {
  return tileCapabilities[tileType] ?? unknownTileCapability;
}

/** Every registered tile type must have a record; a missing one is a bug, not a default. */
export function missingCapabilityTypes(): string[] {
  return tileTypes.filter((type) => !(type in tileCapabilities));
}

// ---------------------------------------------------------------------------
// Instance-level checks
// ---------------------------------------------------------------------------

/** A Text tile counts as student text only when its content is non-empty after trimming. */
export function textTileHasContent(content: any): boolean {
  const text = content?.text;
  if (typeof text !== "string") return false;
  if (content.format === "slate") {
    try {
      // A variable chip holds no text, but the summary shows it.
      return slateToMarkdown(text, { variableChip: id => id }).trim().length > 0;
    } catch {
      return text.trim().length > 0;
    }
  }
  return text.trim().length > 0;
}

/** A Drawing tile counts as student text only when it has text objects that actually say something. */
export function drawingTileHasText(content: any): boolean {
  const objects = content?.objects;
  if (!Array.isArray(objects)) return false;
  return objects.some((object: any) =>
    object?.type === "text" && typeof object.text === "string" && object.text.trim().length > 0);
}

/** A Flowchart tile counts as student text only when a shape or wire label actually says something. */
export function flowchartTileHasText(content: any): boolean {
  const nodes: any[] = Object.values(content?.nodes ?? {});
  const nodeIds = new Set(nodes.map(node => node?.id));
  // The summary leaves out wires to a deleted shape, so their labels don't count either.
  const wires = Object.values(content?.wires ?? {})
    .filter((wire: any) => nodeIds.has(wire?.fromNode) && nodeIds.has(wire?.toNode));
  return [...nodes, ...wires].some((item: any) => typeof item?.text === "string" && item.text.trim().length > 0);
}

/**
 * Whether a tile of a detailed-summary type actually holds the thing its summarizer describes.
 *
 * Fidelity is a fact about the tile *type*. This asks about the instance, because a Drawing with
 * no objects or a Dataflow with no program has a full-fidelity handler and a summary that says
 * only that the tile is there. Each answer below is a judgment about that type's handler in
 * shared/ai-summarizer, and is recorded rather than inferred.
 */
function tileHoldsSummarizableContent(tileType: string, content: any): boolean {
  switch (tileType) {
    // The student typed it, and the handler passes it through.
    case "Text": return textTileHasContent(content);
    // The handler emits a row per object, so one object is one row of student work.
    case "Drawing": return Array.isArray(content?.objects) && content.objects.length > 0;
    // The handler emits a node per shape, so one shape is one node of student work.
    case "Flowchart": return Object.keys(content?.nodes ?? {}).length > 0;
    // The handler emits a node per variable the diagram shows, with its expression and inputs.
    case "Diagram": return Object.keys(content?.root?.nodes ?? {}).length > 0;
    // A table's cases live in a shared data set, not in the tile, so there is nothing here to
    // count. It does not matter: a Table is `containsStudentText`, so `hasStudentText` already
    // carries it through the first half of the rule.
    case "Table": return true;
    // The handler renders the wired program. An absent or empty program is an empty canvas.
    // Note this never decides anything today: Dataflow is `containsStudentText`, which is not
    // narrowed per instance, so the first half of the rule has already answered true. Narrowing it
    // would change `computedModality` for an empty canvas, so it waits for the thin-summary work.
    case "Dataflow": return Object.keys(content?.program?.nodes ?? {}).length > 0;
    // The handler describes axes, plot type and one entry per layer. `layers.length` alone can't
    // tell an untouched graph from one the student configured — every Graph gets a default empty
    // layer — so this shares graphTileHasContent with tileCountsAsStudentWork below.
    case "Graph": return graphTileHasContent(content);
    // The handler emits the simulation's own description and variable table, which the unit
    // authored. A Simulator tile holds no student input, so its summary is never student work.
    case "Simulator": return false;
    // A container: its prompt and its response rows are classified as tiles in their own right.
    case "Question": return false;
    // An empty slot. Its handler returns an empty string.
    case "Placeholder": return false;
    // Stub and fallback types never reach here, and an unlisted type is not one we can vouch for.
    default: return false;
  }
}

// ---------------------------------------------------------------------------
// Document classification
// ---------------------------------------------------------------------------

/** How deep nested Question tiles may recurse before we assume a cycle. */
export const kMaxQuestionDepth = 8;

export interface ClassifiedTile {
  tileId: string;
  tileType: string;
  /** "student" for ordinary tiles and Question responses; "prompt" for a Question's authored prompt. */
  role: "student" | "prompt";
  capability: TileRepresentationCapability;
  /** Type capability narrowed by the instance-level checks above. */
  hasStudentText: boolean;
  /**
   * Whether this tile puts student work into the summary — by carrying text the student typed, or
   * by being a type the summarizer describes in detail and actually holding something to describe.
   * A drawing of two shapes and no labels has no student text and still carries student work.
   */
  carriesStudentWork: boolean;
  requiresVisualRepresentation: boolean;
}

export interface DocumentClassification {
  computedModality: Modality;
  /**
   * Whether a picture is needed to make sense of the *question*, rather than of the answer.
   *
   * A question's authored prompt is not student work, so every per-tile flag is zeroed for it and
   * stays zeroed. That is the right answer to "is this student work?" and the wrong one to "does
   * this request need a picture?": an Image tile used as a prompt contributes nothing a summary can
   * carry, so an answer sent without it is judged without the question it answers. Read from the
   * tile *type*, since the instance flag is deliberately zeroed for prompts.
   */
  promptNeedsImage: boolean;
  /**
   * Whether sending the summary would put any student work in front of the model. This is what
   * decides whether the summary is sent; `computedModality` groups documents for reporting and is
   * deliberately left alone.
   */
  summaryCarriesStudentWork: boolean;
  tiles: ClassifiedTile[];
  warnings: string[];
}

interface TileRef { tileId?: string }
interface RowLike { tiles?: TileRef[]; isSectionHeader?: boolean }

function rowsOf(container: any): RowLike[] {
  const { rowOrder, rowMap } = container ?? {};
  if (!Array.isArray(rowOrder) || !rowMap) return [];
  return rowOrder.map((rowId: string) => rowMap[rowId]).filter(Boolean);
}

interface WalkedTile {
  tileId: string;
  tileType: string;
  role: "student" | "prompt";
  content: any;
}

interface DocumentWalk {
  tiles: WalkedTile[];
  warnings: string[];
}

/**
 * Walks every tile a document holds, following Question tiles into their nested rows and
 * assigning each a role, without judging its content. Shared by `classifyDocument` and
 * `documentHasStudentWork` so both see the same tiles and roles.
 *
 * Question traversal: the first row is the authored prompt; the rest is the student response,
 * classified individually. A Question nested inside a prompt stays "prompt" throughout, even in
 * its own rows. A missing tile reference is skipped with a warning; a tile referenced twice counts
 * once; nested Questions recurse up to kMaxQuestionDepth.
 */
function walkDocumentTiles(content: any): DocumentWalk {
  const tileMap = content?.tileMap ?? {};
  const tiles: WalkedTile[] = [];
  const warnings: string[] = [];
  const visited = new Set<string>();

  const visit = (tileId: string, role: WalkedTile["role"], depth: number): void => {
    if (visited.has(tileId)) return;
    visited.add(tileId);

    const tile = tileMap[tileId];
    if (!tile || !tile.content) {
      warnings.push(`tile reference "${tileId}" is not present in the document's tileMap`);
      return;
    }

    const tileType = typeof tile.content.type === "string" ? tile.content.type : "Unknown";
    tiles.push({ tileId, tileType, role, content: tile.content });

    if (tileType === "Question") {
      if (depth >= kMaxQuestionDepth) {
        warnings.push(`question tile "${tileId}" exceeds the nesting depth cap of ${kMaxQuestionDepth}`);
        return;
      }
      const questionRows = rowsOf(tile.content);
      questionRows.forEach((row, rowIndex) => {
        for (const ref of row.tiles ?? []) {
          if (!ref?.tileId) continue;
          // Role is inherited, not recomputed from row position: once we are inside an authored
          // prompt, everything below it is authored too. Recomputing would let a Question nested in
          // a prompt hand "student" back to its own later rows.
          visit(ref.tileId, role === "prompt" || rowIndex === 0 ? "prompt" : "student", depth + 1);
        }
      });
    }
  };

  for (const row of rowsOf(content)) {
    if (row.isSectionHeader) continue;
    for (const ref of row.tiles ?? []) {
      if (!ref?.tileId) continue;
      visit(ref.tileId, "student", 0);
    }
  }

  return { tiles, warnings };
}

/** Classifies every tile a document holds, following Question tiles into their nested rows. */
export function classifyDocument(content: any): DocumentClassification {
  const { tiles: walked, warnings } = walkDocumentTiles(content);

  const tiles: ClassifiedTile[] = walked.map(({ tileId, tileType, role, content: tileContent }) => {
    const tileCapability = getTileCapability(tileType);

    if (tileType === "Question") {
      return {
        tileId,
        tileType,
        role,
        capability: tileCapability,
        hasStudentText: false,
        carriesStudentWork: false,
        requiresVisualRepresentation: false
      };
    }

    let hasStudentText = tileCapability.containsStudentText;
    if (tileType === "Text") hasStudentText = textTileHasContent(tileContent);
    if (tileType === "Drawing") hasStudentText = drawingTileHasText(tileContent);
    if (tileType === "Flowchart") hasStudentText = flowchartTileHasText(tileContent);
    // An authored question prompt is not student work, whatever it happens to contain.
    if (role === "prompt") hasStudentText = false;

    // Typed text, or a detailed summary of something the student made. The second half is what a
    // drawing-only document needs: CLUE-646 turned a Drawing's summary into a table of its
    // objects, so the summary carries the student's work even with no text anywhere in it.
    const detailedSummary =
      tileCapability.summaryFidelity === "full" || tileCapability.summaryFidelity === "partial";
    const carriesStudentWork = role === "prompt" ? false
      : hasStudentText || (detailedSummary && tileHoldsSummarizableContent(tileType, tileContent));

    return {
      tileId,
      tileType,
      role,
      capability: tileCapability,
      hasStudentText,
      carriesStudentWork,
      requiresVisualRepresentation: role === "prompt" ? false : tileCapability.requiresVisualRepresentation
    };
  });

  const hasText = tiles.some((tile) => tile.hasStudentText);
  const hasVisual = tiles.some((tile) => tile.requiresVisualRepresentation);
  const computedModality: Modality = hasText && hasVisual ? "mixed"
    : hasText ? "text-only"
    : hasVisual ? "visual-only"
    : "empty";

  const summaryCarriesStudentWork = tiles.some((tile) => tile.carriesStudentWork);
  const promptNeedsImage = tiles.some((tile) =>
    tile.role === "prompt" && tile.capability.requiresVisualRepresentation);

  return { computedModality, summaryCarriesStudentWork, promptNeedsImage, tiles, warnings };
}

/**
 * Tile types that are never student work: AI output, an authored simulation, an empty slot, a
 * Question container (its rows classify individually), and the dev-only ErrorTest and Starter
 * types.
 */
const kNeverStudentWorkTypes = new Set(["AI", "Simulator", "Placeholder", "Question", "ErrorTest", "Starter"]);

/** Whether a Graph layer's data configuration has any attribute assigned to it. Every Graph tile
 * gets a default "unlinked" layer with an empty configuration, so a layer merely existing is not
 * evidence of anything — this checks whether the student (or a shared dataset link) actually put
 * an attribute on an axis. */
function graphLayerHasAttributes(layer: any): boolean {
  const config = layer?.config;
  const xyCount = Object.keys(config?._attributeDescriptions ?? {}).length;
  const yCount = Array.isArray(config?._yAttributeDescriptions) ? config._yAttributeDescriptions.length : 0;
  return xyCount + yCount > 0;
}

/** A Graph tile counts as student work when it has an adornment, or any layer has an assigned
 * attribute. `layers.length` alone never distinguishes this — see graphLayerHasAttributes. Shared
 * by tileHoldsSummarizableContent and tileCountsAsStudentWork, so the two can't drift again. */
export function graphTileHasContent(content: any): boolean {
  const hasAdornments = Array.isArray(content?.adornments) && content.adornments.length > 0;
  const layers = Array.isArray(content?.layers) ? content.layers : [];
  return hasAdornments || layers.some(graphLayerHasAttributes);
}

/**
 * Table and Dataflow always count — neither has a per-instance check. An unrecognized type also
 * always counts, since the classifier can't inspect it and the safe assumption is that the
 * student put something there.
 */
function tileCountsAsStudentWork(tileType: string, content: any): boolean {
  switch (tileType) {
    case "Text": return textTileHasContent(content);
    case "Drawing": return Array.isArray(content?.objects) && content.objects.length > 0;
    case "Flowchart": return Object.keys(content?.nodes ?? {}).length > 0;
    case "Diagram": return Object.keys(content?.root?.nodes ?? {}).length > 0;
    case "Graph": return graphTileHasContent(content);
    default: return !kNeverStudentWorkTypes.has(tileType);
  }
}

/**
 * Whether any tile in the document counts as student work — "empty" means this is false. Shares
 * classifyDocument's walk, so both agree on tiles and roles; only the per-tile rule differs.
 *
 * Requires a plain snapshot, not a live mobx-state-tree model: the walk indexes `rowMap`/`tileMap`
 * as plain objects, so a live model (whose maps need `.get()`) would classify every document as
 * empty. On the client, call with `getSnapshot(document.content)`.
 */
export function documentHasStudentWork(content: unknown): boolean {
  const { tiles } = walkDocumentTiles(content);
  return tiles.some((tile) => tile.role === "student" && tileCountsAsStudentWork(tile.tileType, tile.content));
}
