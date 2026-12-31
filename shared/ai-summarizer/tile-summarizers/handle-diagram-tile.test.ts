import { handleDiagramTile } from "./handle-diagram-tile";

function diagramTile(diagramNodes: Record<string, any>, documentVariables?: any[]) {
  const content = { type: "Diagram", root: { nodes: diagramNodes } };
  return { tile: { model: { id: "d1", content } }, variables: documentVariables } as any;
}

const inDiagram = { tileIds: ["d1"] };
const variables = [
  { id: "v-m", name: "mass", unit: "kg", value: 0, inputs: [], ...inDiagram },
  { id: "v-a", name: "accel", displayName: "Acceleration", unit: "m/s^2", value: 3, ...inDiagram },
  { id: "v-f", name: "force", unit: "kg", value: 10, expression: "mass * accel", description: "Push \"hard\"",
    inputs: ["v-m", "v-a"], ...inDiagram },
  { id: "v-hidden", name: "hidden", inputs: ["v-m"], ...inDiagram },
  { id: "v-other", name: "other", tileIds: ["d2"] }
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

  it("lists each shown variable with its name, value and unit", () => {
    const result = handleDiagramTile(diagramTile(nodes, variables));
    expect(result).toContain('"v-m" [name="mass", value="0", unit="kg"];');
    expect(result).toContain('"v-a" [name="accel", displayName="Acceleration", value="3", unit="m/s^2"];');
    expect(result).not.toContain('v-hidden');
  });

  it("leaves out a computed variable's stored value and unit, which the diagram ignores", () => {
    const result = handleDiagramTile(diagramTile(nodes, variables));
    expect(result).toContain('"v-f" [name="force", expression="mass * accel", description="Push \\"hard\\""];');
  });

  it("leaves out an expression left over from removed inputs", () => {
    const leftover = { id: "v-f", name: "force", value: 10, expression: "mass * 3", inputs: [], ...inDiagram };
    const result = handleDiagramTile(diagramTile({ n1: { id: "n1", variable: "v-f" } }, [leftover]));
    expect(result).toContain('"v-f" [name="force", value="10"];');
  });

  it("draws an edge from each input to the variable computed from it, shown in this diagram or not", () => {
    const result = handleDiagramTile(diagramTile({ n1: { id: "n1", variable: "v-f" } }, variables));
    expect(result).toContain('"v-m" -> "v-f";');
    expect(result).toContain('"v-a" -> "v-f";');
  });

  it("uses only the variables linked to this tile", () => {
    const result = handleDiagramTile(diagramTile({ n1: { id: "n1", variable: "v-other" } }, variables));
    expect(result).toContain('  "v-other";');
  });
});
