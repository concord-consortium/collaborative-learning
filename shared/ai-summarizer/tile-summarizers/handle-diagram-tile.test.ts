import { handleDiagramTile } from "./handle-diagram-tile";

function diagramTile(diagramNodes: Record<string, any>, sharedVariables?: any[]) {
  return { tile: { model: { content: { type: "Diagram", root: { nodes: diagramNodes } } }, sharedVariables } } as any;
}

const variables = [
  { id: "v-m", name: "mass", unit: "kg", value: 2 },
  { id: "v-a", name: "accel", displayName: "Acceleration", unit: "m/s^2", value: 3 },
  { id: "v-f", name: "force", unit: "N", expression: "mass * accel", description: "Push \"hard\"",
    inputs: ["v-m", "v-a"] },
  { id: "v-hidden", name: "hidden", inputs: ["v-m"] }
];
const nodes = {
  n1: { id: "n1", variable: "v-m", x: 0, y: 0 },
  n2: { id: "n2", variable: "v-a", x: 0, y: 100 },
  n3: { id: "n3", variable: "v-f", x: 200, y: 50 }
};

describe("handleDiagramTile", () => {
  it("ignores other tile types", () => {
    expect(handleDiagramTile({ tile: { model: { content: { type: "Text" } } } } as any)).toBeUndefined();
  });

  it("describes an empty diagram", () => {
    expect(handleDiagramTile(diagramTile({}))).toBe("This tile contains an empty variable diagram.");
  });

  it("lists each shown variable with its name, value, unit and escaped expression", () => {
    const result = handleDiagramTile(diagramTile(nodes, variables));
    expect(result).toContain('"v-m" [name="mass", value="2", unit="kg"];');
    expect(result).toContain('"v-a" [name="accel", displayName="Acceleration", value="3", unit="m/s^2"];');
    expect(result).toContain(
      '"v-f" [name="force", unit="N", expression="mass * accel", description="Push \\"hard\\""];');
    expect(result).not.toContain("v-hidden");
  });

  it("draws an edge from each input to the variable computed from it", () => {
    const result = handleDiagramTile(diagramTile(nodes, variables));
    expect(result).toContain('"v-m" -> "v-f";');
    expect(result).toContain('"v-a" -> "v-f";');
  });

  it("leaves out an edge from an input the diagram does not show", () => {
    const result = handleDiagramTile(diagramTile({ n1: { id: "n1", variable: "v-f" } }, variables));
    expect(result).not.toContain("->");
  });

  it("still names a variable missing from the shared model by its id", () => {
    expect(handleDiagramTile(diagramTile({ n1: { id: "n1", variable: "v-x" } }))).toContain('  "v-x";');
  });
});
