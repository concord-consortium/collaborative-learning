import {ContextPacket, kMaxPacketBytes} from "./packet";
import {ProjectedDataflowTile} from "./dataflow-tile";

// The clue.context_packet.v2 both tutors are built from, plus a clue_reference block carrying the servo
// measurements (each servo's stored angle and the value its field shows); facts only, no teaching
// classification. The Dataflow device reference is not sent: ForeverLearning's CLUE release supplies it
// (see "Deploying" in docs/fl-integration.md for the releases that do).
export function learnContext(source: ContextPacket) {
  const context = structuredClone(source);
  if (Object.prototype.hasOwnProperty.call(context, "clue_reference")) {
    throw new Error("CLUE reference is adapter-owned");
  }
  const measurements = [];
  // A copied tile keeps its node ids, so a run value naming a node in two tiles cannot be attributed.
  const nodeTiles = new Map<string, number>();
  for (const item of context.workspace_state?.tiles ?? []) {
    if (item.type !== "Dataflow") continue;
    for (const node of (item as ProjectedDataflowTile).content.nodes ?? []) {
      nodeTiles.set(node.id, (nodeTiles.get(node.id) ?? 0) + 1);
    }
  }
  const capabilityMode = context.capability_context?.dataflow.outputConfig?.servoInputMode;
  for (const item of context.workspace_state?.tiles ?? []) {
    if (item.type !== "Dataflow") continue;
    const tile = item as ProjectedDataflowTile;
    const tileMode = tile.content.outputConfig?.servoInputMode;
    // A tile saved under another unit setting is described as unknown rather than guessed.
    const mode = tileMode && capabilityMode && tileMode !== capabilityMode ? undefined : tileMode ?? capabilityMode;
    for (const node of tile.content.nodes ?? []) {
      const isServo = (node.type === "Demo Output" && node.options?.outputType === "Servo") ||
        (node.type === "Live Output" && node.options?.liveOutputType === "Servo");
      if (!isServo || nodeTiles.get(node.id) !== 1) continue;
      const values = (context.run_state?.values ?? []).filter(value => value.node_id === node.id);
      if (values.length !== 1) continue;
      const raw = values[0].value;
      if ((typeof raw !== "number" && typeof raw !== "string") || (typeof raw === "string" && !raw.trim())) continue;
      const angle = Number(raw);
      if (!Number.isFinite(angle) || angle < 0 || angle > 180) continue;
      const display = mode === "proportion" ? `${Math.round(angle / 180 * 100)}% rotation`
        : mode === "degrees" ? `${Math.round(angle)}°` : null;
      measurements.push({tile_id: tile.tile_id, node_id: node.id,
        source: "run_state.values, interpreted using CLUE source semantics",
        stored_angle_degrees: angle, displayed_value: display,
        display_status: display === null ? "unknown_mode" : "derived_from_stored_value"});
    }
  }
  const result = {...context, clue_reference: {measurements}};
  const fits = () => Buffer.byteLength(JSON.stringify(result)) <= kMaxPacketBytes;
  // The measurements have to fit the same public context cap. Tiles are dropped one at a time, each with
  // the run values, shared models and measurements only it gave meaning to, and the drop is declared.
  // Programs are what a student asks Ada about, so they go last: other tiles from the end, then programs.
  const workspace = context.workspace_state;
  const all = workspace?.tiles ?? [];
  const fromEnd = all.map((_, index) => index).reverse();
  const dropOrder = [...fromEnd.filter(index => all[index].type !== "Dataflow"),
    ...fromEnd.filter(index => all[index].type === "Dataflow")];
  const out = new Set<number>();
  for (const index of dropOrder) {
    if (fits() || out.size >= all.length - 1) break;
    out.add(index);
    const remaining = all.filter((_, i) => !out.has(i));
    const tileIds = new Set(remaining.map(tile => tile.tile_id));
    // A Question tile lists the tiles inside it. A dropped tile comes out of that list and is counted there.
    const tiles = remaining.map(tile => {
      const {tile_ids: inside, tiles_omitted: earlierOut = 0} =
        tile.content as {tile_ids?: string[]; tiles_omitted?: number};
      const left = inside?.filter(id => tileIds.has(id));
      if (!inside || !left || left.length === inside.length) return tile;
      return {...tile, content: {...tile.content, tile_ids: left,
        tiles_omitted: earlierOut + inside.length - left.length}} as typeof tile;
    });
    const nodesOf = (from: typeof tiles) => new Set(from.flatMap(tile =>
      tile.type === "Dataflow" ? ((tile as ProjectedDataflowTile).content.nodes ?? []).map(node => node.id) : []));
    // A copied tile keeps its node ids, so a value naming a node also in a dropped tile may be the dropped one's.
    const droppedNodes = nodesOf(all.filter((_, i) => out.has(i)));
    const nodeIds = new Set([...nodesOf(tiles)].filter(id => !droppedNodes.has(id)));
    const used = new Set(tiles.flatMap(tile => tile.shared_model_ids ?? []));
    const attached = new Set(all.flatMap(tile => tile.shared_model_ids ?? []));
    const sharedModels = workspace!.shared_models?.filter(model =>
      used.has(model.model_id) || !attached.has(model.model_id));
    const earlier = workspace!.omitted?.find(item => item.kind === "tiles")?.count ?? 0;
    const omitted = [...(workspace!.omitted ?? []).filter(item => item.kind !== "tiles"),
      {kind: "tiles", count: earlier + out.size}];
    const trimmed = {...workspace!, tiles, omitted};
    if (sharedModels?.length) trimmed.shared_models = sharedModels;
    else delete trimmed.shared_models;
    result.workspace_state = trimmed;
    const values = context.run_state?.values.filter(value => nodeIds.has(value.node_id)) ?? [];
    if (values.length) result.run_state = {values};
    else delete result.run_state;
    result.clue_reference.measurements = measurements.filter(item => tileIds.has(item.tile_id));
  }
  // Declare any workspace omission and remove its observations too.
  if (!fits() && result.workspace_state && workspace) {
    result.workspace_state = {...workspace, tiles: [], shared_models: [], omitted: [
      ...(workspace.omitted ?? []), {kind: "workspace_over_cap", count: workspace.tiles.length || 1}
    ]};
    delete result.run_state;
    result.clue_reference.measurements = [];
  }
  if (!fits()) throw new Error("Learn context exceeds public cap");
  return result;
}

export function learnSetup(context: ContextPacket) {
  const assignment = context.activity_context?.task_prompt;
  if (assignment !== undefined && typeof assignment !== "string") {
    throw new Error("Invalid CLUE assignment");
  }
  // Setup is optional introductory metadata; the complete current task remains in context.
  return {task: {kind: "practice", subject: "Computing and robotics",
    ...(assignment?.trim() && assignment.length <= 2000 ? {assignment} : {})},
    learner: null, display_name: "Ada", team_dialog: false, posture: "guided"};
}
