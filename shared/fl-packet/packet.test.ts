import { buildContextPacket, kMaxPacketBytes, kMaxSharedModels, kMaxTiles } from "./packet";
import { documentSummarizer } from "../ai-summarizer/ai-summarizer";

const kCommit = "a".repeat(40);

const docOpts = { documentId: "doc-abc", revision: "r22" };

const envelopeOpts = {
  traceId: "trace-1", requestId: "req-1", turn: 1, catalogCommit: kCommit,
  protection: { classes: ["protected_threshold_value" as const], patternRefs: ["pat-1"] },
};

const program = {
  id: "dataflow@1",
  nodes: {
    "n-sensor": {
      id: "n-sensor", name: "Sensor", x: 31.26, y: 93.92,
      data: {
        type: "Sensor", plot: false, orderedDisplayName: "Sensor 1",
        tickEntries: { t1: { nodeValue: "37" }, t2: { nodeValue: "39" } },
        sensorType: "emg-reading",
      },
    },
    "n-out": {
      id: "n-out", name: "Demo Output", x: 674.09, y: 84.55,
      data: {
        type: "Demo Output", plot: false, orderedDisplayName: "Demo Device 1",
        tickEntries: { t1: { nodeValue: "0" }, t2: { nodeValue: "1" } },
        outputType: "Grabber",
      },
    },
  },
  connections: {
    c1: { id: "c1", source: "n-sensor", sourceOutput: "value",
          target: "n-out", targetInput: "nodeValue" },
  },
  recentTicks: ["t1", "t2"],
};

// A document in the shape CLUE holds one: rows in order, tiles keyed by id, shared models to the
// side. The first row is a section header, which carries no tiles.
function aDocument() {
  return {
    rowOrder: ["row-h", "row-1", "row-2"],
    rowMap: {
      "row-h": { id: "row-h", isSectionHeader: true, sectionId: "problem", tiles: [] },
      "row-1": { id: "row-1", tiles: [{ tileId: "tile-tx-1" }, { tileId: "tile-ph-1" }] },
      "row-2": { id: "row-2", tiles: [{ tileId: "tile-df-1" }, { tileId: "tile-tbl-1" }] },
    },
    tileMap: {
      "tile-tx-1": { id: "tile-tx-1", title: "Notes", content: {
        type: "Text", format: "html", text: ["<p>Flex to close it.</p>"] } },
      "tile-ph-1": { id: "tile-ph-1", content: { type: "Placeholder", sectionId: "problem" } },
      "tile-df-1": { id: "tile-df-1", title: "Gripper Program", content: {
        type: "Dataflow", program } },
      "tile-tbl-1": { id: "tile-tbl-1", content: { type: "Table", columnWidths: { ATTRx: 120 } } },
    },
    sharedModelMap: {
      "sm-data": {
        sharedModel: {
          type: "SharedDataSet", id: "sm-data", providerId: "tile-df-1",
          dataSet: {
            id: "ds-1", name: "Program 1",
            attributes: [
              { id: "ATTRx", name: "time", units: "s", values: ["0", "1", "2", "3"] },
              { id: "ATTRy", name: "emg", units: "mV", values: ["37", "39", "250", "248"] },
            ],
            cases: [{ __id__: "c1" }, { __id__: "c2" }, { __id__: "c3" }, { __id__: "c4" }],
          },
        },
        tiles: ["tile-df-1", "tile-tbl-1"],
      },
    },
  };
}

describe("buildContextPacket", () => {
  it("names the schema it conforms to and carries the envelope", () => {
    const { packet } = buildContextPacket({ content: aDocument(), ...docOpts, envelope: envelopeOpts });
    expect(packet.schema_version).toBe("clue.context_packet.v2");
    expect(packet.envelope.trace.trace_id).toBe("trace-1");
    expect(packet.envelope.catalog_version.commit).toBe(kCommit);
  });

  // Reading order is the only order a diagnostic can reason about — "the tile above the program"
  // is a thing a student says. normalize() walks rowOrder, so the packet inherits it.
  it("carries the tiles in document order", () => {
    const { packet } = buildContextPacket({ content: aDocument(), ...docOpts, envelope: envelopeOpts });
    expect(packet.workspace_state!.tiles.map(t => t.tile_id))
      .toEqual(["tile-tx-1", "tile-df-1", "tile-tbl-1"]);
  });

  it("routes a Dataflow tile to the dataflow projection and the rest to theirs", () => {
    const { packet } = buildContextPacket({ content: aDocument(), ...docOpts, envelope: envelopeOpts });
    const byId = Object.fromEntries(packet.workspace_state!.tiles.map(t => [t.tile_id, t]));
    expect(byId["tile-df-1"].type).toBe("Dataflow");
    expect((byId["tile-df-1"].content as any).nodes).toHaveLength(2);
    expect((byId["tile-df-1"].content as any).rendering).toEqual(expect.any(String));
    expect(byId["tile-tx-1"].type).toBe("Text");
    expect(byId["tile-tbl-1"].type).toBe("Table");
  });

  it("tells each tile which shared models it references", () => {
    const { packet } = buildContextPacket({ content: aDocument(), ...docOpts, envelope: envelopeOpts });
    const byId = Object.fromEntries(packet.workspace_state!.tiles.map(t => [t.tile_id, t]));
    expect(byId["tile-tbl-1"].shared_model_ids).toEqual(["sm-data"]);
    expect(byId["tile-tx-1"].shared_model_ids).toBeUndefined();
    expect(packet.workspace_state!.shared_models!.map(m => m.model_id)).toEqual(["sm-data"]);
  });

  // A tick record per node per run is most of a raw Dataflow tile and near-identical tick to tick.
  // Only the latest value is evidence, and it describes the run rather than the program.
  it("puts the latest run values in run_state rather than on the nodes", () => {
    const { packet } = buildContextPacket({ content: aDocument(), ...docOpts, envelope: envelopeOpts });
    expect(packet.run_state!.values).toEqual([
      { node_id: "n-sensor", value: "39" }, { node_id: "n-out", value: "1" },
    ]);
    expect(JSON.stringify(packet.workspace_state)).not.toContain("tickEntries");
  });

  // Absent rather than empty: a document with no program has no run to report, which is not the
  // same claim as a program that ran and produced nothing.
  it("omits run_state entirely for a document with no Dataflow tile", () => {
    const doc = aDocument();
    delete (doc.tileMap as any)["tile-df-1"];
    doc.rowMap["row-2"].tiles = [{ tileId: "tile-tbl-1" }];
    const { packet } = buildContextPacket({ content: doc, ...docOpts, envelope: envelopeOpts });
    expect(packet.run_state).toBeUndefined();
  });

  it("reports the packet's size on the wire and whether it fits", () => {
    const { bytes, overLimit } = buildContextPacket({
      content: aDocument(), ...docOpts, envelope: envelopeOpts });
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThan(kMaxPacketBytes);
    expect(overLimit).toBe(false);
  });

  // Anything the projections dropped has to be visible here, or the packet reads as a complete
  // account of a workspace it only partly describes.
  //
  // A kind and a count, and deliberately no id: the schema's own note is that these are
  // "declarations of absence, never addressable and never citable as evidence", and that the
  // absence of a ref grammar for them IS the enforcement. Naming the model we truncated would
  // hand the diagnostic something to cite.
  it("declares dropped dataset rows as an absence with nothing to cite", () => {
    const { packet } = buildContextPacket({
      content: aDocument(), ...docOpts, envelope: envelopeOpts, caseSampleSize: 2 });
    expect(packet.workspace_state!.omitted).toEqual([{ kind: "dataset_cases", count: 2 }]);
    expect(JSON.stringify(packet.workspace_state!.omitted)).not.toContain("sm-data");
    // The count in the shared model itself stays truthful, which is what makes this visible
    // rather than merely declared.
    expect((packet.workspace_state!.shared_models![0].content as any).case_count).toBe(4);
  });

  // Absent rather than an empty array, so an untruncated packet makes no claim either way.
  it("declares no omissions when nothing was dropped", () => {
    const { packet } = buildContextPacket({
      content: aDocument(), ...docOpts, envelope: envelopeOpts });
    expect(packet.workspace_state!.omitted).toBeUndefined();
  });

  // workspace_state requires both, and a packet missing either is rejected outright.
  it("identifies the document and the revision the packet describes", () => {
    const { packet } = buildContextPacket({
      content: aDocument(), ...docOpts, envelope: envelopeOpts });
    expect(packet.workspace_state!.document_id).toBe("doc-abc");
    expect(packet.workspace_state!.revision).toBe("r22");
  });

  // The schema caps tiles at 100 and shared models at 20. Going over does not make a big packet,
  // it makes an invalid one — so the cap is enforced here and the shortfall declared, which is
  // exactly the mechanism omitted[] exists for.
  it("caps the tiles it sends and declares how many it dropped", () => {
    const doc: any = aDocument();
    for (let i = 0; i < kMaxTiles + 5; i++) {
      doc.tileMap[`t${i}`] = { id: `t${i}`, content: { type: "Text", format: "html", text: "x" } };
      doc.rowMap["row-1"].tiles.push({ tileId: `t${i}` });
    }
    const { packet } = buildContextPacket({ content: doc, ...docOpts, envelope: envelopeOpts });
    expect(packet.workspace_state!.tiles).toHaveLength(kMaxTiles);
    expect(packet.workspace_state!.omitted).toContainEqual({ kind: "tiles", count: 8 });
  });

  it("caps the shared models it sends and declares how many it dropped", () => {
    const doc: any = aDocument();
    for (let i = 0; i < kMaxSharedModels; i++) {
      doc.sharedModelMap[`sm${i}`] = {
        sharedModel: { type: "SharedVariables", id: `sm${i}`, variables: [] }, tiles: [],
      };
    }
    const { packet } = buildContextPacket({ content: doc, ...docOpts, envelope: envelopeOpts });
    expect(packet.workspace_state!.shared_models).toHaveLength(kMaxSharedModels);
    expect(packet.workspace_state!.omitted).toContainEqual({ kind: "shared_models", count: 1 });
  });

  // A shared_model_ids entry naming a model the packet does not carry is a dangling reference,
  // and an id that resolves to nothing is the fail-open case: the reader cannot tell a model we
  // dropped from one it failed to look up.
  it("never points a tile at a shared model the packet did not carry", () => {
    const doc: any = aDocument();
    for (let i = 0; i < kMaxSharedModels; i++) {
      doc.sharedModelMap[`sm${i}`] = {
        sharedModel: { type: "SharedVariables", id: `sm${i}`, variables: [] },
        tiles: ["tile-tx-1"],
      };
    }
    const { packet } = buildContextPacket({ content: doc, ...docOpts, envelope: envelopeOpts });
    const carried = new Set(packet.workspace_state!.shared_models!.map(m => m.model_id));
    const textTile = packet.workspace_state!.tiles.find(t => t.tile_id === "tile-tx-1")!;
    // Assert the count first: a loop over an empty list passes without testing anything, and the
    // filter under test is exactly what could empty it. The tile references kMaxSharedModels
    // models, but the document's own shared model takes one of the carried slots, so exactly one
    // referenced model falls outside the cap and must be filtered out of this list.
    expect(textTile.shared_model_ids).toHaveLength(kMaxSharedModels - 1);
    for (const tile of packet.workspace_state!.tiles) {
      for (const id of tile.shared_model_ids ?? []) expect(carried.has(id)).toBe(true);
    }
  });

  it("caps the run values it sends and declares how many it dropped", () => {
    const doc: any = aDocument();
    const nodes: any = {};
    for (let i = 0; i < 105; i++) {
      nodes[`n${i}`] = { id: `n${i}`, data: {
        type: "Sensor", orderedDisplayName: `Sensor ${i}`, tickEntries: { t2: { nodeValue: i } },
      } };
    }
    doc.tileMap["tile-df-1"].content.program = { id: "p", nodes, connections: {},
                                                 recentTicks: ["t2"] };
    const { packet } = buildContextPacket({ content: doc, ...docOpts, envelope: envelopeOpts });
    expect(packet.run_state!.values).toHaveLength(100);
    expect(packet.workspace_state!.omitted).toContainEqual({ kind: "run_values", count: 5 });
  });

  // A packet over the cap with nothing inside a Question tile to leave out is still returned: the
  // caller decides whether to send it.
  it("flags a packet that exceeds the cap without mangling it", () => {
    const doc = aDocument();
    const values = Array.from({ length: 20000 }, (_, i) => `${i}`);
    (doc.sharedModelMap["sm-data"].sharedModel.dataSet as any).attributes[0].values = values;
    (doc.sharedModelMap["sm-data"].sharedModel.dataSet as any).cases =
      values.map((_, i) => ({ __id__: `c${i}` }));
    const { packet, bytes, overLimit } = buildContextPacket({
      content: doc, ...docOpts, envelope: envelopeOpts, caseSampleSize: 20000 });
    expect(overLimit).toBe(true);
    expect(bytes).toBeGreaterThan(kMaxPacketBytes);
    expect(packet.workspace_state!.tiles).toHaveLength(3);
  });
});

// A run value carries only node_id — no tile_id — so it can only be understood by finding the node
// in a tile the packet carries. Collecting values before the tile cap leaves values behind from
// tiles that were dropped: evidence in the packet that resolves to nothing, which is the same
// dangling reference shared_model_ids is filtered to prevent.
describe("buildContextPacket run values follow their tiles", () => {
  function docWithDataflowAfterCap() {
    const doc: any = aDocument();
    // push the Dataflow tile past the cap with filler tiles ahead of it
    doc.rowMap["row-1"].tiles = [];
    for (let i = 0; i < kMaxTiles + 2; i++) {
      doc.tileMap[`f${i}`] = { id: `f${i}`, content: { type: "Text", format: "html", text: "x" } };
      doc.rowMap["row-1"].tiles.push({ tileId: `f${i}` });
    }
    return doc;
  }

  it("drops the run values of a tile the cap dropped", () => {
    const { packet } = buildContextPacket({
      content: docWithDataflowAfterCap(), ...docOpts, envelope: envelopeOpts });
    const carried = new Set(packet.workspace_state!.tiles.map(t => t.tile_id));
    expect(carried.has("tile-df-1")).toBe(false);
    // its nodes were n-sensor and n-out; neither may appear as evidence
    const nodeIds = (packet.run_state?.values ?? []).map(v => v.node_id);
    expect(nodeIds).not.toContain("n-sensor");
    expect(nodeIds).not.toContain("n-out");
  });

  it("still carries run values for a Dataflow tile that survived the cap", () => {
    const { packet } = buildContextPacket({
      content: aDocument(), ...docOpts, envelope: envelopeOpts });
    expect(packet.run_state!.values.map(v => v.node_id)).toEqual(["n-sensor", "n-out"]);
  });
});

// A lesson hands students a program inside a Question tile, and copying it keeps it there. The
// question's tiles are in the document's tileMap but reached only through the question's own rows.
describe("buildContextPacket carries the tiles inside a Question tile", () => {
  function docWithQuestion() {
    const doc: any = aDocument();
    doc.rowMap["row-1"].tiles = [{ tileId: "tile-q-1" }];
    doc.rowMap["row-2"].tiles = [{ tileId: "tile-tx-1" }];
    doc.tileMap["tile-prompt"] = { id: "tile-prompt", title: "Question Prompt", fixedPosition: true, content: {
      type: "Text", format: "html", text: ["<p>Make the gripper close.</p>"] } };
    doc.tileMap["tile-ph-2"] = { id: "tile-ph-2", content: { type: "Placeholder", containerType: "QuestionContent" } };
    doc.tileMap["tile-q-1"] = { id: "tile-q-1", title: "Try it", content: {
      type: "Question", version: 1, locked: true, questionId: "abc123",
      rowOrder: ["q-1", "q-2", "q-3"],
      rowMap: {
        "q-1": { id: "q-1", tiles: [{ tileId: "tile-prompt" }] },
        "q-2": { id: "q-2", tiles: [{ tileId: "tile-df-1" }, { tileId: "tile-tbl-1" }] },
        "q-3": { id: "q-3", tiles: [{ tileId: "tile-ph-2" }] },
      } } };
    return doc;
  }
  const build = (content: any) => buildContextPacket({ content, ...docOpts, envelope: envelopeOpts });
  const ids = (content: any) => build(content).packet.workspace_state!.tiles.map(t => t.tile_id);
  const longText = (length: number) => ({ type: "Text", format: "html", text: [`<p>${"x".repeat(length)}</p>`] });

  it("puts them right after their question, in reading order, without its placeholder", () => {
    expect(ids(docWithQuestion())).toEqual(["tile-q-1", "tile-prompt", "tile-df-1", "tile-tbl-1", "tile-tx-1"]);
    expect(build(docWithQuestion()).packet.workspace_state!.omitted).toBeUndefined();
  });

  it("carries the program with its nodes, run values and shared models, as it does outside a question", () => {
    const { packet } = build(docWithQuestion());
    const tile = packet.workspace_state!.tiles.find(t => t.tile_id === "tile-df-1")!;
    const outside = build(aDocument()).packet;
    expect(tile).toEqual(outside.workspace_state!.tiles.find(t => t.tile_id === "tile-df-1"));
    expect(tile.shared_model_ids).toEqual(["sm-data"]);
    expect(packet.run_state).toEqual(outside.run_state);
  });

  it("names a tile once, and passes over rows and tiles that are not there", () => {
    const doc = docWithQuestion();
    const question = doc.tileMap["tile-q-1"].content;
    question.rowMap["q-3"].tiles = [{ tileId: "tile-df-1" }, { tileId: "missing" }];
    question.rowOrder.push("no-such-row");
    doc.rowMap["row-2"].tiles.push({ tileId: "tile-df-1" });
    expect(ids(doc)).toEqual(["tile-q-1", "tile-prompt", "tile-df-1", "tile-tbl-1", "tile-tx-1"]);
    delete question.rowOrder;
    delete question.rowMap;
    expect(ids(doc)).toEqual(["tile-q-1", "tile-tx-1", "tile-df-1"]);
  });

  it("keeps the program and declares the rest when the question's other tiles do not fit", () => {
    const doc = docWithQuestion();
    doc.tileMap["tile-prompt"].content = longText(kMaxPacketBytes);
    const { packet, overLimit } = build(doc);
    expect(overLimit).toBe(false);
    expect(packet.workspace_state!.tiles.map(t => t.tile_id)).toEqual(["tile-q-1", "tile-df-1", "tile-tx-1"]);
    expect(packet.workspace_state!.omitted).toEqual([{ kind: "tiles", count: 2 }]);
  });

  it("never lets the question's tiles push out a document that fits without them", () => {
    const doc = docWithQuestion();
    const bare = build(doc).bytes;
    const programOnly = build(aDocument()).bytes;
    doc.tileMap["tile-tx-1"].content = longText(kMaxPacketBytes - Math.min(bare, programOnly));
    const { packet, overLimit } = build(doc);
    expect(overLimit).toBe(false);
    expect(packet.workspace_state!.tiles.map(t => t.tile_id)).toEqual(["tile-q-1", "tile-tx-1"]);
    expect(packet.workspace_state!.omitted).toEqual([{ kind: "tiles", count: 3 }]);
    expect(packet.run_state).toBeUndefined();
  });

  it("lists in each question the tiles inside it that the packet carries", () => {
    const question = (content: any) => build(content).packet.workspace_state!.tiles[0].content;
    expect(question(docWithQuestion()))
      .toEqual({ kind: "Question", tile_ids: ["tile-prompt", "tile-df-1", "tile-tbl-1"] });

    const programOnly = docWithQuestion();
    programOnly.tileMap["tile-prompt"].content = longText(kMaxPacketBytes);
    expect(question(programOnly)).toEqual({ kind: "Question", tile_ids: ["tile-df-1"], tiles_omitted: 2 });

    const none = docWithQuestion();
    none.tileMap["tile-tx-1"].content = longText(kMaxPacketBytes - build(aDocument()).bytes);
    expect(question(none)).toEqual({ kind: "Question", tile_ids: [], tiles_omitted: 3 });
  });

  it("tells a question with nothing inside it from one whose tiles were left out", () => {
    const doc = docWithQuestion();
    doc.tileMap["tile-q-1"].content.rowOrder = ["q-3"];
    expect(build(doc).packet.workspace_state!.tiles[0].content).toEqual({ kind: "Question", tile_ids: [] });
  });

  it("keeps a tile that is also in one of the document's own rows when the question's tiles do not fit", () => {
    const doc = docWithQuestion();
    doc.rowMap["row-2"].tiles.push({ tileId: "tile-tbl-1" });
    doc.tileMap["tile-prompt"].content = longText(kMaxPacketBytes);
    const { packet } = build(doc);
    expect(packet.workspace_state!.tiles.map(t => t.tile_id))
      .toEqual(["tile-q-1", "tile-df-1", "tile-tbl-1", "tile-tx-1"]);
    expect(packet.workspace_state!.omitted).toEqual([{ kind: "tiles", count: 1 }]);
  });

  // The markdown summary and the packet describe the same document to different tutors.
  it("carries every tile the markdown summary names", () => {
    const content = docWithQuestion();
    const named = documentSummarizer(content, {}).split("This tile's id is `").slice(1)
      .map(rest => rest.slice(0, rest.indexOf("`")));
    expect(named).toEqual(expect.arrayContaining(["tile-q-1", "tile-prompt", "tile-df-1"]));
    expect(ids(content)).toEqual(expect.arrayContaining(named));
  });
});
