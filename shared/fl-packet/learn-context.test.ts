/**
 * @jest-environment node
 */
import { CapabilityContext } from "./capability-context";
import { dataflowRunValues, projectDataflowTile } from "./dataflow-tile";
import { learnContext, learnSetup } from "./learn-context";
import { parseQuestStream } from "./learn-response";
import { ContextPacket, kMaxPacketBytes, PacketTile } from "./packet";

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

// Sets the tile's title so the packet sits 20 bytes under the cap: fewer than even an empty
// clue_reference block (`,"clue_reference":{"measurements":[]}`, 37 bytes) adds.
const fillToNearCap = (source: ContextPacket, tile: PacketTile) => {
  tile.title = "";
  tile.title = "t".repeat(kMaxPacketBytes - 20 - JSON.stringify(source).length);
  expect(Buffer.byteLength(JSON.stringify(source))).toBe(kMaxPacketBytes - 20);
};

describe("learnContext", () => {
  it("sends only the servo measurements under clue_reference, not a device reference", () => {
    const reference = learnContext(packet("proportion")).clue_reference;
    expect(Object.keys(reference)).toEqual(["measurements"]);
  });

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

  it("drops trailing tiles to fit, with the run values, models and measurements only they used", () => {
    const source = packet("degrees");
    const second = JSON.parse(JSON.stringify(program).replace(/n-(demo|live|gripper)/g, "m-$1"));
    const content = { type: "Dataflow", program: second };
    const kept = source.workspace_state!.tiles[0];
    const dropped: PacketTile = projectDataflowTile(content, "tile-2");
    kept.shared_model_ids = ["model-kept"]; dropped.shared_model_ids = ["model-dropped"];
    source.workspace_state!.tiles.push(dropped);
    source.workspace_state!.shared_models = [{ model_id: "model-kept" }, { model_id: "model-dropped" },
      { model_id: "model-unattached" }] as NonNullable<ContextPacket["workspace_state"]>["shared_models"];
    source.workspace_state!.omitted = [{ kind: "tiles", count: 2 }];
    source.run_state!.values.push(...dataflowRunValues(content));
    expect(learnContext({ ...source, workspace_state: { ...source.workspace_state!,
      tiles: [source.workspace_state!.tiles[0], { ...dropped, title: "short" }] } })
      .clue_reference.measurements.map(m => m.node_id)).toEqual(["n-demo", "n-live", "m-demo", "m-live"]);

    // Under the cap as the legacy tutor sends it, and over it once the servo measurements are added.
    fillToNearCap(source, dropped);
    const result = learnContext(source);
    expect(result.workspace_state?.tiles.map(tile => tile.tile_id)).toEqual(["tile-1"]);
    expect(result.workspace_state?.omitted).toEqual([{ kind: "tiles", count: 3 }]);
    expect(result.workspace_state?.shared_models?.map(model => model.model_id))
      .toEqual(["model-kept", "model-unattached"]);
    expect(result.run_state?.values.map(value => value.node_id)).toEqual(["n-demo", "n-live", "n-gripper"]);
    expect(result.clue_reference.measurements.map(m => m.node_id)).toEqual(["n-demo", "n-live"]);
  });

  it("drops a run value whose node a dropped copy of a kept tile also has", () => {
    const source = packet("degrees");
    const ran = source.workspace_state!.tiles[0];
    const copy = projectDataflowTile({ type: "Dataflow", program: { ...program, recentTicks: [] } }, "tile-0");
    source.workspace_state!.tiles = [copy, ran];
    expect(source.run_state!.values.length).toBeGreaterThan(0);
    // The measurements block alone (empty here: a copied tile repeats the servo ids) takes it over the cap.
    fillToNearCap(source, ran);
    const result = learnContext(source);
    expect(result.workspace_state?.tiles.map(tile => tile.tile_id)).toEqual(["tile-0"]);
    expect(result.run_state).toBeUndefined();
  });

  it("takes a dropped tile out of its question's list", () => {
    const source = packet("degrees");
    const question: PacketTile = { tile_id: "tile-q", type: "Other",
      content: { kind: "Question", tile_ids: ["tile-1", "tile-notes"] } };
    const notes: PacketTile = { tile_id: "tile-notes", type: "Text", content: { text: "" } };
    source.workspace_state!.tiles = [question, ...source.workspace_state!.tiles, notes];
    fillToNearCap(source, notes);
    const result = learnContext(source);
    expect(result.workspace_state?.tiles.map(tile => tile.tile_id)).toEqual(["tile-q", "tile-1"]);
    expect(result.workspace_state?.tiles[0].content)
      .toEqual({ kind: "Question", tile_ids: ["tile-1"], tiles_omitted: 1 });
  });

  it("drops a text tile before a program that comes after it", () => {
    const source = packet("degrees");
    const notes: PacketTile = { tile_id: "tile-notes", type: "Text", content: { text: "" } };
    source.workspace_state!.tiles.unshift(notes);
    fillToNearCap(source, notes);
    const result = learnContext(source);
    expect(result.workspace_state?.tiles.map(tile => tile.tile_id)).toEqual(["tile-1"]);
    expect(result.workspace_state?.omitted).toEqual([{ kind: "tiles", count: 1 }]);
    expect(result.run_state?.values.map(value => value.node_id)).toEqual(["n-demo", "n-live", "n-gripper"]);
    expect(result.clue_reference.measurements.map(m => m.node_id)).toEqual(["n-demo", "n-live"]);
  });

  it("replaces an over-cap workspace with a declared omission and leaves its input alone", () => {
    const source = packet("proportion");
    source.activity_context = { task_prompt: "x".repeat(kMaxPacketBytes - 12000) } as ContextPacket["activity_context"];
    fillToNearCap(source, source.workspace_state!.tiles[0]);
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
  const metadata = { type: "metadata", request_id: "req", sessionId: "s1" };
  const safety = (level: string) => ({ type: "safety_status", schema_version: 1, evaluated: level !== "unknown",
    level, response_action: "none", source: "governed_turn" });
  const receipt = { type: "quest_receipt", receipt: { mode: "m", posture: "guided", composition_hash: "a".repeat(64),
    turn_index: 0, team_dialog: false, repairs: [], validation_failures: [] } };
  const commercial = { request_id: "req", listing: "l", band: "b", rate_version: "v", billable_units: 1,
    settlement: "settled", charge: { amount_micro_usd: 10000, currency: "USD" } };
  const done = (change: object = {}) =>
    ({ type: "done", sessionId: "s1", stopReason: "end_turn", commercial, ...change });
  // The events of a complete turn, with any extra events placed just before `done`.
  const events = (level = "clear", extra: object[] = [], final: object = done()) => [
    metadata, { type: "content", part: "display", text: "Hello" }, safety(level), receipt, ...extra, final,
  ];
  const stream = (level: string, update?: string) => events(level, update ? [{ type: "safety_update",
    schema_version: 1, evaluated: true, level: update, response_action: "support", source: "governed_turn" }] : [])
    .map(event).join("");
  const parse = (list: object[]) => parseQuestStream(list.map(event).join(""), false, "s1", true);

  it("raises the safety level on a higher safety_update", () => {
    expect(parseQuestStream(stream("clear", "warning"), false, "s1", true).safety_status.level).toBe("warning");
  });

  it("keeps the safety level on a lower safety_update", () => {
    expect(parseQuestStream(stream("warning", "watch"), false, "s1", true).safety_status.level).toBe("warning");
  });

  it("accepts the complete turn these cases vary", () => {
    expect(parse(events()).commercial).toMatchObject({ billable_units: 1, settlement: "settled" });
  });

  it.each([
    ["a second metadata event", [metadata], "Invalid stream identity"],
    ["a second safety_status", [safety("clear")], "Duplicate safety receipt"],
    ["a second quest_receipt", [receipt], "Duplicate Learn receipt"],
  ])("refuses %s", (_name, extra, message) => {
    expect(() => parse(events("clear", extra))).toThrow(message);
  });

  it("refuses any event after done, including a second done", () => {
    expect(() => parse([...events(), done()])).toThrow("Interrupted or invalid stream");
  });

  it("refuses a stream carrying an error event", () => {
    expect(() => parse(events("clear", [{ type: "error", code: "INTERNAL", message: "failed" }])))
      .toThrow("Interrupted or invalid stream");
  });

  it.each([
    ["names another session", { sessionId: "s2" }],
    ["bills another request", { commercial: { ...commercial, request_id: "other" } }],
    ["stops for another reason", { stopReason: "max_tokens" }],
  ])("refuses a done event that %s", (_name, change) => {
    expect(() => parse(events("clear", [], done(change)))).toThrow("Invalid final identity");
  });

  it.each([
    ["an empty listing", { listing: "" }],
    ["a band that is not a string", { band: 5 }],
    ["no rate version", { rate_version: undefined }],
    ["billable units other than 0 or 1", { billable_units: 2 }],
    ["a fractional amount", { charge: { amount_micro_usd: 1.5, currency: "USD" } }],
    ["an amount that is not a number", { charge: { amount_micro_usd: "10000", currency: "USD" } }],
    ["a negative amount", { charge: { amount_micro_usd: -1, currency: "USD" } }],
    ["a currency other than USD", { charge: { amount_micro_usd: 10000, currency: "EUR" } }],
    ["an unknown settlement", { settlement: "pending" }],
    ["a charge on a turn with no billable units", { billable_units: 0 }],
    ["a released settlement on a billable turn", { settlement: "released" }],
  ])("refuses a commercial receipt with %s", (_name, change) => {
    expect(() => parse(events("clear", [], done({ commercial: { ...commercial, ...change } }))))
      .toThrow("Incomplete or unverified Learn result");
  });

  it("accepts a released turn with no billable units and no charge", () => {
    const released = { ...commercial, billable_units: 0, settlement: "released",
      charge: { amount_micro_usd: 0, currency: "USD" } };
    expect(parse(events("clear", [], done({ commercial: released }))).commercial)
      .toMatchObject({ billable_units: 0, settlement: "released" });
  });
});
