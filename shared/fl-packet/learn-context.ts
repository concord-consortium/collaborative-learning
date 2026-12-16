import {ContextPacket, kMaxPacketBytes} from "./packet";
import {ProjectedDataflowTile} from "./dataflow-tile";
import reference from "./learn-reference.json";

// The legacy tutor's clue.context_packet.v2 plus a clue_reference block (the Dataflow reference and
// servo measurements); facts only, no teaching classification.
export function learnContext(source: ContextPacket) {
  const context = structuredClone(source);
  if (Object.prototype.hasOwnProperty.call(context, "clue_reference")) {
    throw new Error("CLUE reference is adapter-owned");
  }
  const measurements = [];
  // A copied tile keeps its program's node ids, so a run value naming a node in two tiles belongs to
  // neither with certainty.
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
  const result = {...context, clue_reference: {...structuredClone(reference), measurements}};
  // Reference has to fit the same public context cap. Declare any workspace omission and remove its observations too.
  if (Buffer.byteLength(JSON.stringify(result)) > kMaxPacketBytes && result.workspace_state) {
    const workspace = result.workspace_state;
    result.workspace_state = {...workspace, tiles: [], shared_models: [], omitted: [
      ...(workspace.omitted ?? []), {kind: "workspace_over_cap", count: workspace.tiles.length || 1}
    ]};
    delete result.run_state;
    result.clue_reference.measurements = [];
  }
  if (Buffer.byteLength(JSON.stringify(result)) > kMaxPacketBytes) throw new Error("Learn context exceeds public cap");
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
