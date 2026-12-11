import { displayNameForType } from "../../dataflow-node-types";

interface TickEntry {
  nodeValue?: string;
  open?: boolean;
}

type NodeDataBase = {
  type: string;
  plot?: boolean;
  orderedDisplayName?: string;
  tickEntries?: Record<string, TickEntry>;
};

type NodeDataExtras = NodeDataBase & {
  [key: string]: string | number | boolean | null;
};

type NodeData = {
  [key: string]: string | number | boolean | null | Record<string, TickEntry> | undefined;
};

interface ProgramNode {
  id: string;
  name: string;
  x: number;
  y: number;
  data: NodeData;
}

interface Connection {
  id: string;
  source: string;
  sourceOutput: string;
  target: string;
  targetInput: string;
}

interface Group {
  id: string;
  label: string;
  // GroupModel.nodeIds is a `types.map` used as a set (key = value = node id), so its snapshot is
  // an object keyed by node id — not an array. Matches the `nodes`/`connections`/`groups` maps above.
  nodeIds: Record<string, string>;
  collapsed?: boolean;
}

interface Program {
  id: string;
  nodes: Record<string, ProgramNode>;
  connections: Record<string, Connection>;
  groups?: Record<string, Group>;
  recentTicks?: string[];
}

/** Escape a string for use inside a double-quoted Graphviz attribute value. */
export function escapeDotString(text: string): string {
  // Escape backslashes and quotes, then turn newlines into DOT's `\n` line-break escape. Group
  // labels are multi-line, so a raw newline inside label="..." would render unpredictably.
  return text
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r\n?|\n/g, '\\n');
}

interface NodeInput {
  nodeName: string,
  value?: string
}

interface NodeFormatterContext {
  node: ProgramNode;
  nodeValue: string | undefined;
  inputs: Record<string, NodeInput>;
}

/**
 * Node type formatter - returns a record of property names to values
 */
type NodeFormatter = (context: NodeFormatterContext) => Record<string, string>;

/**
 * Escapes HTML special characters for use in HTML-like labels
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBinaryOperatorNode(
  context: NodeFormatterContext,
  operatorSymbol: string,
  resultSymbol: string
): Record<string, string> {
  const { nodeValue, inputs } = context;
  // TODO: Should escape some characters in node names so the formula is more clear
  const formula =
    `${inputs.num1?.nodeName || "unset_num1"} ${operatorSymbol} ${inputs.num2?.nodeName || "unset_num2"} ` +
    `${resultSymbol} nodeValue`; // the formula is symbolic, so the result is just "nodeValue"

  // For current values, we'd need the actual input values from connections
  // For now, show placeholder
  const formulaWithValues =
    `${inputs.num1?.value || "unset_num1"} ${operatorSymbol} ${inputs.num2?.value || "unset_num2"} ` +
    `${resultSymbol} ${nodeValue}`;
  return {
    formula,
    formulaWithValues
  };
}
const mathOperatorSymbols: Record<string, string> = {
  'Add': "+",
  'Subtract': "-",
  'Multiply': "×",
  'Divide': "÷",
};
/**
 * Format a Math node
 */
function formatMathNode(context: NodeFormatterContext): Record<string, string> {
  const { node } = context;
  const operator = String(node.data.mathOperator || 'Unknown');

  // Build formula based on operator
  const operatorSymbol = mathOperatorSymbols[operator] || '?';

  return formatBinaryOperatorNode(context, operatorSymbol, '=');
}

const logicOperatorSymbols: Record<string, string> = {
  "Greater Than": ">",
  "Less Than": '<',
  "Greater Than Or Equal To": ">=",
  "Less Than Or Equal To": "<=",
  "Equal": "==",
  "Not Equal": "!=",
  "And": "&&",
  "Or": "||",
  "Nand": "nand",
  "Xor": "xor",
};

/**
 * Format a Logic node
 */
function formatLogicNode(context: NodeFormatterContext): Record<string, string> {
  const { node } = context;
  const operator = String(node.data.logicOperator || 'Unknown');

  // Build formula based on operator
  const operatorSymbol = logicOperatorSymbols[operator] || '?';

  // Using this unicode arrow might confuse some LLMs
  return formatBinaryOperatorNode(context, operatorSymbol, '⇒');
}

function formatUnaryOperatorNode(
  context: NodeFormatterContext,
  numberSentence: (n1: string) => string
): Record<string, string> {
  const { nodeValue, inputs } = context;
  // TODO: Should escape some characters in node names so the formula is more clear
  const formula =
    numberSentence(inputs.num1?.nodeName || "unset_num1") +
    ` nodeValue`; // the formula is symbolic, so the result is just "nodeValue"

  // For current values, we'd need the actual input values from connections
  // For now, show placeholder
  const formulaWithValues =
    numberSentence(inputs.num1?.value || "unset_num1") +
    ` ${nodeValue}`;
  return {
    formula,
    formulaWithValues
  };
}

const transformSentences: Record<string, (n1: string) => string> = {
  "Absolute Value": (n1: string) => `|${n1}| =`,
  "Negation": (n1: string) => `-(${n1}) =`,
  "Not": (n1: string) => `!${n1} ⇒`,
  "Round": (n1: string) => `round(${n1}) =`,
  "Floor": (n1: string) => `floor(${n1}) =`,
  "Ceil": (n1: string) => `ceil(${n1}) =`,
  "Ramp": (n1: string) => `${n1} →`,
};

function formatTransformNode(context: NodeFormatterContext): Record<string, string> {
  const { node } = context;
  const transformType = String(node.data.transformOperator || "Unknown");
  const sentenceFunc = transformSentences[transformType] || ((n1: string) => `unknownTransform(${n1}) =`);
  return formatUnaryOperatorNode(context, sentenceFunc);
}

/**
 * Registry of node type formatters
 */
const nodeFormatters: Record<string, NodeFormatter> = {
  "Math": formatMathNode,
  "Logic": formatLogicNode,
  "Transform": formatTransformNode
};

/**
 * Get the appropriate formatter for a node type
 */
function getNodeFormatter(nodeType: string): NodeFormatter {
  // TODO: it'd be better if each node defined its ports so the AI can tell when ports are not connected
  // This could also provide more description of the ports. For example on the hold node
  // the num2 input should be labeled as "control" or "trigger".
  return nodeFormatters[nodeType] || (() => ({}));
}

/**
 * Convert property record to HTML table rows
 */
function propertiesToTableRows(
  properties: Record<string, string | number | boolean | null | undefined>
): string[] {
  return Object.entries(properties).map(([key, value]) => {
    return `      <tr><td>${escapeHtml(key)}</td><td>${escapeHtml(String(value))}</td></tr>`;
  });
}

// Two outputs store a value in other units than their block shows: a servo stores degrees (0-180)
// but in proportion mode shows % rotation, and a demo gripper stores a 0-1 fraction but shows
// % closed. The AI is given what the student sees, matching the dataflow plugin's display messages.
function displayedNodeValue(node: ProgramNode, nodeValue: string | undefined, servoInputMode?: string) {
  const value = Number(nodeValue);
  if (nodeValue == null || !isFinite(value)) return nodeValue;
  const { type, outputType, liveOutputType } = node.data;
  if (type === "Demo Output" && (outputType === "Grabber" || outputType === "Advanced Grabber")) {
    return `${Math.round(value * 10) * 10}% closed`;
  }
  const isServo = (type === "Demo Output" && outputType === "Servo")
    || (type === "Live Output" && liveOutputType === "Servo");
  if (isServo && servoInputMode === "proportion") {
    return `${Math.round(value / 180 * 100)}% rotation`;
  }
  return nodeValue;
}

/**
 * Converts a dataflow program object to Graphviz DOT format
 * @param program - The dataflow program object
 * @returns A string containing the Graphviz DOT representation
 */
export function programToGraphviz(program: Program, options?: { servoInputMode?: string }): string {
  const lines: string[] = [];

  // Start the digraph
  lines.push('digraph dataflow {');
  lines.push('  rankdir=LR;');
  lines.push('  node [shape=plain];'); // Changed from 'record' to 'plain' for HTML labels
  lines.push('');

  // Create readable node identifiers: [type]:[name][index]
  const nodeIdMap = new Map<string, string>();
  const nodeNameCounts = new Map<string, number>();

  // Both halves are the words on screen, never the internal type. The name half falls back to the
  // node's own `name` for nodes saved before orderedDisplayName existed, and that field holds the
  // raw type for them (createAndAddNode stamps both from the same value) — so it maps too. The two
  // passes below have to agree on this string exactly, since the first counts by it and the second
  // looks those counts back up; computing it once is what keeps them from drifting apart.
  const baseIdFor = (node: ProgramNode): string => {
    const nodeType = displayNameForType((node.data as NodeDataBase).type);
    const nodeName = node.data.orderedDisplayName || displayNameForType(node.name);
    return `${nodeType}:${nodeName}`;
  };

  Object.values(program.nodes).forEach(node => {
    const baseId = baseIdFor(node);

    // Track how many nodes have this type:name combination
    const count = nodeNameCounts.get(baseId) || 0;
    nodeNameCounts.set(baseId, count + 1);

    // Store with temporary count
    const tempId = count === 0 ? baseId : `${baseId}#${count}`;
    nodeIdMap.set(node.id, tempId);
  });

  // Fix up IDs: only add index if there are duplicates
  Object.values(program.nodes).forEach(node => {
    const baseId = baseIdFor(node);
    const count = nodeNameCounts.get(baseId) || 0;

    if (count === 1) {
      // Remove the #0 for unique names
      nodeIdMap.set(node.id, baseId);
    }
    // Keep the indexed version for duplicates
  });

  const getNodeName = (node: ProgramNode): string => {
    return nodeIdMap.get(node.id) || node.id;
  };

  // Collect all ports (inputs/outputs) for each node from connections
  const nodePorts = new Map<string, {
    inputs: Map<string, ProgramNode>,
    outputs: Map<string, ProgramNode[]>
  }>();

  // Initialize port sets for all nodes
  Object.keys(program.nodes).forEach(nodeId => {
    nodePorts.set(nodeId, { inputs: new Map(), outputs: new Map() });
  });

  // Populate ports from connections
  Object.values(program.connections).forEach(conn => {
    const sourcePorts = nodePorts.get(conn.source);
    const targetPorts = nodePorts.get(conn.target);

    if (sourcePorts) {
      const outputs = sourcePorts.outputs.get(conn.sourceOutput) || [];
      outputs.push(program.nodes[conn.target]);
      sourcePorts.outputs.set(conn.sourceOutput, outputs);
    }
    if (targetPorts) {
      targetPorts.inputs.set(conn.targetInput, program.nodes[conn.source]);
    }
  });

  const recentTicks = program.recentTicks || [];
  const lastTick = recentTicks.length > 0 ? recentTicks[recentTicks.length - 1] : null;

  const getCurrentNodeValue = (node: ProgramNode): string | undefined => {
    const data = node.data as NodeDataBase;
    if (lastTick && data.tickEntries && data.tickEntries[lastTick]) {
      return displayedNodeValue(node, data.tickEntries[lastTick].nodeValue, options?.servoInputMode);
    }
    return undefined;
  };

  // Create nodes with HTML table labels, collected by id so grouped nodes can be emitted inside
  // Graphviz clusters below.
  const nodeDecls = new Map<string, string>();
  Object.values(program.nodes).forEach(node => {
    const ports = nodePorts.get(node.id);
    const nodeBaseData = node.data as NodeDataBase;
    const nodeType = nodeBaseData.type;
    const readableId = getNodeName(node);

    const inputs: NodeFormatterContext["inputs"] = {};
    for (const [input, connectedNode] of ports?.inputs.entries() || []) {
      inputs[input] = {nodeName: getNodeName(connectedNode), value: getCurrentNodeValue(connectedNode)};
    }

    // Get the formatter for this node type
    const {
      type,
      tickEntries: _wrongTypeTickEntries,
      orderedDisplayName,
      ...automaticNodeProperties
    } = (node.data as NodeDataExtras);
    const nodeValue = getCurrentNodeValue(node);
    if (nodeValue !== undefined) {
      automaticNodeProperties.nodeValue = nodeValue;
    }
    const formatter = getNodeFormatter(nodeType);
    const properties = formatter({ node, inputs, nodeValue });
    // The real node id rides as a property rather than as the graph identifier: the identifier is
    // also every edge's endpoint, and nanoids there would make the graph unreadable. Anything that
    // wants to point at this node needs the id the document actually stores. Spread it last so it
    // remains authoritative against whatever a node's data carries.
    //
    // The title bar string rides alongside it for the same reason in reverse. The identifier is
    // `type:name` so it stays legible as an edge endpoint, but that prefix is not on screen — a
    // consumer that quotes the identifier to a student names a block `Sensor:Sensor 1` that the
    // student sees titled `Sensor 1`.
    //
    // A node saved before orderedDisplayName existed has none, and its own `name` field is just the
    // raw internal type (createAndAddNode stamps both from the same value) — so the fallback goes
    // through the same type -> display-name mapping as the identifier, not the raw node.name.
    const propertyRows = propertiesToTableRows({
      ...automaticNodeProperties, ...properties, id: node.id,
      title: orderedDisplayName || displayNameForType(nodeType)
    });

    // Build HTML table label
    const labelLines: string[] = [];
    labelLines.push('    <table>');

    // Input ports row (if any)
    if (Object.keys(inputs).length > 0) {
      Object.keys(inputs).forEach(input =>
        labelLines.push(`      <tr><td port="${input}">Input</td><td>${escapeHtml(input)}</td></tr>`)
      );
    }

    // Custom content rows from formatter
    propertyRows.forEach(row => labelLines.push(row));

    // Output ports row (if any)
    const outputPorts = ports ? Array.from(ports.outputs.keys()) : [];
    if (outputPorts.length > 0) {
      outputPorts.forEach(output =>
        labelLines.push(`      <tr><td>Output</td><td port="${output}">${escapeHtml(output)}</td></tr>`)
      );
    }

    labelLines.push('    </table>');

    const htmlLabel = labelLines.join('\n');
    nodeDecls.set(node.id, `  "${readableId}" [label=<\n${htmlLabel}\n  >];`);
  });

  // Emit grouped nodes inside Graphviz clusters (labeled subgraphs) so the AI understands the
  // student's groupings; ungrouped nodes are emitted at the top level. Boundary edges cross the
  // cluster naturally.
  const groups = program.groups ? Object.values(program.groups) : [];
  const groupedNodeIds = new Set<string>();
  groups.forEach(group => {
    lines.push(`  subgraph cluster_${String(group.id).replace(/\W/g, "_")} {`);
    lines.push(`    label="${escapeDotString(group.label)}";`);
    Object.keys(group.nodeIds).forEach(nodeId => {
      const decl = nodeDecls.get(nodeId);
      if (decl) {
        lines.push(`  ${decl}`);
        groupedNodeIds.add(nodeId);
      }
    });
    lines.push('  }');
  });
  nodeDecls.forEach((decl, nodeId) => {
    if (!groupedNodeIds.has(nodeId)) lines.push(decl);
  });

  lines.push('');

  // Create connections
  Object.values(program.connections).forEach(conn => {
    const sourceId = nodeIdMap.get(conn.source) || conn.source;
    const targetId = nodeIdMap.get(conn.target) || conn.target;
    const sourcePort = `"${sourceId}":"${conn.sourceOutput}"`;
    const targetPort = `"${targetId}":"${conn.targetInput}"`;
    lines.push(`  ${sourcePort} -> ${targetPort};`);
  });

  // End the digraph
  lines.push('}');

  return lines.join('\n');
}
