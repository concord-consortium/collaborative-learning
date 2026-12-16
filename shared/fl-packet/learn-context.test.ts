/**
 * @jest-environment node
 */
import { CapabilityContext } from "./capability-context";
import { dataflowRunValues, projectDataflowTile } from "./dataflow-tile";
import { learnContext, learnSetup } from "./learn-context";
import { parseQuestStream } from "./learn-response";
import { ContextPacket, kMaxPacketBytes } from "./packet";

// A Servo Demo Output and a Servo Live Output, each stored at 90 degrees on the last run, and a gripper.
const program = {
  id: "dataflow@1",
  nodes: {
    "n-demo": {
      id: "n-demo", name: "Demo Output", x: 0, y: 0,
      data: { type: "Demo Output", orderedDisplayName: "Demo Device 1", outputType: "Servo",
        tickEntries: { t1: { nodeValue: "90" } } },
    },
    "n-live": {
      id: "n-live", name: "Live Output", x: 0, y: 0,
      data: { type: "Live Output", orderedDisplayName: "Live Device 1", liveOutputType: "Servo",
        tickEntries: { t1: { nodeValue: 90 } } },
    },
    "n-gripper": {
      id: "n-gripper", name: "Live Output", x: 0, y: 0,
      data: { type: "Live Output", orderedDisplayName: "Live Device 2", liveOutputType: "Gripper 2.0",
        tickEntries: { t1: { nodeValue: 50 } } },
    },
  },
  connections: {},
  groups: {},
  recentTicks: ["t1"],
};

function capability(servoInputMode: "degrees" | "proportion"): CapabilityContext {
  return { schema_version: "clue.capability_context.v1", dataflow: { creation_tool_configured: true,
    node_palette: [], demo_device_options: [], outputConfig: { servoInputMode, allowedOutputTypes: [] } } };
}

function packet(unitMode: "degrees" | "proportion", tileMode?: "degrees" | "proportion"): ContextPacket {
  const content = { type: "Dataflow", program, ...(tileMode ? { outputConfig: { servoInputMode: tileMode } } : {}) };
  return {
    schema_version: "clue.context_packet.v2",
    envelope: { trace: { trace_id: "t", request_id: "r", turn: 1 } } as ContextPacket["envelope"],
    capability_context: capability(unitMode),
    workspace_state: { document_id: "doc", revision: "rev", tiles: [projectDataflowTile(content, "tile-1")] },
    run_state: { values: dataflowRunValues(content) },
  };
}

const displayed = (context: ContextPacket) =>
  learnContext(context).clue_reference.measurements.map(m => [m.node_id, m.displayed_value, m.display_status]);

describe("learnContext", () => {
  it("describes both servo outputs as a percent rotation in proportion mode", () => {
    expect(displayed(packet("proportion"))).toEqual([
      ["n-demo", "50% rotation", "derived_from_stored_value"],
      ["n-live", "50% rotation", "derived_from_stored_value"],
    ]);
  });

  it("describes both servo outputs in degrees in degrees mode", () => {
    expect(displayed(packet("degrees"))).toEqual([
      ["n-demo", "90°", "derived_from_stored_value"],
      ["n-live", "90°", "derived_from_stored_value"],
    ]);
  });

  it("uses the tile's stored mode when it agrees with the unit's", () => {
    expect(displayed(packet("proportion", "proportion"))).toEqual([
      ["n-demo", "50% rotation", "derived_from_stored_value"],
      ["n-live", "50% rotation", "derived_from_stored_value"],
    ]);
  });

  it("marks the mode unknown when the tile's stored mode disagrees with the unit's", () => {
    expect(displayed(packet("degrees", "proportion"))).toEqual([
      ["n-demo", null, "unknown_mode"],
      ["n-live", null, "unknown_mode"],
    ]);
  });

  it("leaves out a servo whose node id appears in two tiles, as in a copied tile", () => {
    const source = packet("degrees");
    const copied = { type: "Dataflow", program: { ...program, recentTicks: [] } };
    source.workspace_state!.tiles.push(projectDataflowTile(copied, "tile-2"));
    expect(dataflowRunValues(copied)).toEqual([]);
    expect(displayed(source)).toEqual([]);
  });

  it("replaces an over-cap workspace with a declared omission and leaves its input alone", () => {
    const source = packet("proportion");
    source.workspace_state!.tiles[0].title = "t".repeat(8000);
    source.activity_context = { task_prompt: "x".repeat(kMaxPacketBytes - 12000) } as ContextPacket["activity_context"];
    const before = JSON.stringify(source);
    const result = learnContext(source);
    expect(result.workspace_state?.tiles).toEqual([]);
    expect(result.workspace_state?.omitted).toEqual([{ kind: "workspace_over_cap", count: 1 }]);
    expect(result.run_state).toBeUndefined();
    expect(result.clue_reference.measurements).toEqual([]);
    expect(JSON.stringify(source)).toBe(before);
  });
});

describe("learnSetup", () => {
  it("names the tutor Ada", () => {
    expect(learnSetup(packet("proportion")).display_name).toBe("Ada");
  });
});

describe("parseQuestStream", () => {
  const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  const stream = (level: string, update?: string) =>
    event({ type: "metadata", request_id: "req", sessionId: "s1" }) +
    event({ type: "content", part: "display", text: "Hello" }) +
    event({ type: "safety_status", schema_version: 1, evaluated: level !== "unknown", level,
      response_action: "none", source: "governed_turn" }) +
    (update ? event({ type: "safety_update", schema_version: 1, evaluated: true, level: update,
      response_action: "support", source: "governed_turn" }) : "") +
    event({ type: "quest_receipt", receipt: { mode: "m", posture: "guided", composition_hash: "a".repeat(64),
      turn_index: 0, team_dialog: false, repairs: [], validation_failures: [] } }) +
    event({ type: "done", sessionId: "s1", stopReason: "end_turn", commercial: { request_id: "req",
      listing: "l", band: "b", rate_version: "v", billable_units: 1, settlement: "settled",
      charge: { amount_micro_usd: 10000, currency: "USD" } } });

  it("raises the safety level on a higher safety_update", () => {
    expect(parseQuestStream(stream("clear", "warning"), false, "s1", true).safety_status.level).toBe("warning");
  });

  it("keeps the safety level on a lower safety_update", () => {
    expect(parseQuestStream(stream("warning", "watch"), false, "s1", true).safety_status.level).toBe("warning");
  });
});
