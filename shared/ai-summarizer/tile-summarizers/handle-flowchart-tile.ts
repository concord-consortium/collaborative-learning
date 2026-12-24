import { TileHandlerParams } from "../ai-summarizer-types";
import { escapeDotString } from "./dataflow-to-graphviz";

interface FlowchartNode {
  id: string;
  shape: string;
  text?: string;
}

interface FlowchartWire {
  id: string;
  fromNode: string;
  toNode: string;
  arrows?: "none" | "end" | "both";
  text?: string;
}

const dotShapes: Record<string, string> = { rectangle: "box", diamond: "diamond" };
const dotDirs: Record<string, string> = { none: "none", both: "both" };

export function flowchartToGraphviz(nodes: FlowchartNode[], wires: FlowchartWire[]): string {
  const attrs = (pairs: Record<string, string | undefined>) => Object.entries(pairs)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}="${escapeDotString(value!)}"`)
    .join(", ");

  const lines = ["digraph flowchart {"];
  nodes.forEach(({ id, shape, text }) => {
    lines.push(`  "${escapeDotString(id)}" [${attrs({ shape: dotShapes[shape] ?? shape, label: text ?? "" })}];`);
  });
  wires.forEach(({ fromNode, toNode, arrows, text }) => {
    const edgeAttrs = attrs({ dir: dotDirs[arrows ?? "none"], label: text || undefined });
    const edge = `"${escapeDotString(fromNode)}" -> "${escapeDotString(toNode)}"`;
    lines.push(`  ${edge}${edgeAttrs ? ` [${edgeAttrs}]` : ""};`);
  });
  lines.push("}");
  return lines.join("\n");
}

export function handleFlowchartTile({ tile }: TileHandlerParams): string|undefined {
  const { content } = tile.model;
  if (content.type !== "Flowchart") { return undefined; }

  const nodes: FlowchartNode[] = Object.values(content.nodes ?? {});
  const nodeIds = new Set(nodes.map(node => node.id));
  // A wire's ends are plain ids, so undo or another user can delete a shape out from under it.
  const wires = (Object.values(content.wires ?? {}) as FlowchartWire[])
    .filter(wire => nodeIds.has(wire.fromNode) && nodeIds.has(wire.toNode));

  if (nodes.length === 0) return "This tile contains an empty flowchart.";

  return "This tile contains a flowchart. Each node is a shape, labelled with the text the student " +
    "typed in it. Each edge is a wire between two shapes; an edge without `dir` has an arrowhead at " +
    "its target only.\n```dot\n" + flowchartToGraphviz(nodes, wires) + "\n```";
}
