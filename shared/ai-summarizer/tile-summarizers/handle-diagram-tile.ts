import { NormalizedVariable, TileHandlerParams } from "../ai-summarizer-types";
import { escapeDotString } from "./dataflow-to-graphviz";

export function diagramToGraphviz(variableIds: string[], variables: NormalizedVariable[]): string {
  const lines = ["digraph diagram {"];
  variableIds.forEach(id => {
    const variable = variables.find(v => v.id === id);
    // Once a variable has inputs the diagram shows a value and unit computed from its expression,
    // and ignores any stored ones, which can be left over from before the inputs were connected.
    const computed = !!variable?.inputs?.length;
    const attrs = Object.entries({
      name: variable?.name,
      displayName: variable?.displayName,
      value: computed ? undefined : variable?.value?.toString(),
      unit: computed ? undefined : variable?.unit,
      expression: variable?.expression,
      description: variable?.description
    })
      .filter(([, value]) => value)
      .map(([key, value]) => `${key}="${escapeDotString(value!)}"`)
      .join(", ");
    lines.push(`  "${escapeDotString(id)}"${attrs ? ` [${attrs}]` : ""};`);
  });
  variableIds.forEach(id => {
    variables.find(v => v.id === id)?.inputs?.forEach(input => {
      lines.push(`  "${escapeDotString(input)}" -> "${escapeDotString(id)}";`);
    });
  });
  lines.push("}");
  return lines.join("\n");
}

export function handleDiagramTile({ tile, variables = [] }: TileHandlerParams): string|undefined {
  const { content } = tile.model;
  if (content.type !== "Diagram") { return undefined; }

  const variableIds: string[] = Object.values(content.root?.nodes ?? {})
    .map((node: any) => node?.variable)
    .filter((id: unknown): id is string => typeof id === "string");
  if (variableIds.length === 0) return "This tile contains an empty variable diagram.";

  const tileVariables = variables.filter(v => v.tileIds?.includes(tile.model.id));
  return "This tile contains a variable diagram. Each node is a variable, identified by the same id " +
    "as in the Shared Variables table and in variable chips elsewhere in the document. An edge from " +
    "one variable to another means the first is an input of the second. A variable with inputs is " +
    "computed by its expression, which names its inputs by their `name`; an input the expression " +
    "does not name is connected but unused.\n```dot\n" + diagramToGraphviz(variableIds, tileVariables) + "\n```";
}
