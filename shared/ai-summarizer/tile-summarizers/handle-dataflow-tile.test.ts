import { describeDataflowObject, handleDataflowTile } from "./handle-dataflow-tile";

// handleDataflowTile reads only tile.model.content (type/program/outputConfig) and tile.sharedDataSet,
// so a minimal literal exercises the unit-config note without a full normalized tile.
function dataflowTile(content: Record<string, any>, sharedDataSet?: any) {
  return { tile: { model: { content: { type: "Dataflow", ...content } }, sharedDataSet } } as any;
}

describe("handleDataflowTile — unit output config note", () => {
  it("adds no config note for a default unit (no outputConfig)", () => {
    const result = handleDataflowTile(dataflowTile({}));
    expect(result).not.toContain("only Live Device types");
    expect(result).not.toContain("proportion");
  });

  it("notes the restricted Live Device list", () => {
    const result = handleDataflowTile(dataflowTile({ outputConfig: { allowedOutputTypes: ["Servo", "Fan"] } }));
    expect(result).toContain("only Live Device types available are: Servo, Fan");
  });

  it("notes the Servo proportion mode with the 0-1 mapping", () => {
    const result = handleDataflowTile(dataflowTile({ outputConfig: { servoInputMode: "proportion" } }));
    expect(result).toContain("Servo output accepts a value from 0 to 1");
    expect(result).toContain("1 = full rotation");
    expect(result).toContain("Compare-block outputs");
  });

  // These notes name blocks to the AI, so they have to use the palette's words. The internal type
  // strings must not survive anywhere in the summary.
  it("names blocks by their display name, never by their internal type", () => {
    const result = handleDataflowTile(dataflowTile({
      outputConfig: { allowedOutputTypes: ["Servo"], servoInputMode: "proportion" }
    }));
    expect(result).not.toContain("Live Output");
    expect(result).not.toContain("Logic");
  });

  // A servo stores degrees, but in proportion mode the student sees, and the table records, a
  // percentage. The AI has to see the same number the student does.
  describe("output values stored in other units than they show", () => {
    const outputProgram = (data: Record<string, unknown>) => ({
      id: "p1",
      recentTicks: ["t1"],
      connections: {},
      nodes: {
        s1: { id: "s1", name: data.type, x: 0, y: 0, data: {
          ...data, orderedDisplayName: "Servo 1", tickEntries: { t1: { nodeValue: "90" } }
        } }
      }
    });
    const servoNodes = [
      { label: "Demo Output", data: { type: "Demo Output", outputType: "Servo" } },
      { label: "Live Output", data: { type: "Live Output", liveOutputType: "Servo" } }
    ];

    it.each(servoNodes)("shows a $label servo as % rotation in proportion mode", ({ data }) => {
      const result = handleDataflowTile(dataflowTile({
        outputConfig: { servoInputMode: "proportion" }, program: outputProgram(data)
      }));
      expect(result).toContain("<td>nodeValue</td><td>50% rotation</td>");
      expect(result).toContain("A recorded Servo column headed with (%) holds that percentage");
    });

    it.each(servoNodes)("shows a $label servo in degrees by default", ({ data }) => {
      const result = handleDataflowTile(dataflowTile({ program: outputProgram(data) }));
      expect(result).toContain("<td>nodeValue</td><td>90</td>");
    });

    // A demo gripper stores a 0-1 fraction but shows "% closed".
    it.each(["Grabber", "Advanced Grabber"])("shows a demo %s as % closed", outputType => {
      const program = outputProgram({ type: "Demo Output", outputType });
      // The block rounds to the nearest 10%, so 0.07 reads "10% closed" on screen.
      program.nodes.s1.data.tickEntries.t1.nodeValue = "0.07";
      const result = handleDataflowTile(dataflowTile({ program }));
      expect(result).toContain("<td>nodeValue</td><td>10% closed</td>");
    });
  });

  it("returns undefined for a non-dataflow tile", () => {
    const result = handleDataflowTile({ tile: { model: { content: { type: "Table" } } } } as any);
    expect(result).toBeUndefined();
  });
});

describe("describeDataflowObject", () => {
  const content = {
    type: "Dataflow",
    program: {
      nodes: {
        n1: { id: "n1", name: "Sensor", data: { type: "Sensor", orderedDisplayName: "Sensor 1" } },
        n2: { id: "n2", name: "Logic", data: { type: "Logic" } }
      }
    }
  };

  function describe_(objectId: string) {
    return describeDataflowObject({
      tile: { id: "df1", content }, objectId, objectType: "Node", dataSets: [], variables: []
    });
  }

  // The program's own graph identifies nodes by this same name, so a sparrow names a block the
  // reader has already met rather than introducing a second vocabulary for it.
  it("names a node the way the program's graph names it", () => {
    expect(describe_("n1")).toBe("the Sensor 1 node");
  });

  // A node saved before orderedDisplayName existed has the raw internal type in `name`, which is
  // not what the block is called on screen: "Logic" is the Compare block.
  it("names a node saved without a display name by its block's displayed name", () => {
    expect(describe_("n2")).toBe("the Compare node");
  });

  it("reports nothing for a node the program no longer holds", () => {
    expect(describe_("gone")).toBeUndefined();
  });
});
