import {ContextPacket} from "./packet";
import {TutorHighlight} from "../chat-tutor-highlight";

/** CLUE's releases on Learn. A Learn conversation is answered only by one of them. */
export const kCLUELearnFamily = /^clue-learn-[a-z0-9][a-z0-9-]{0,88}$/;

/** The reply format `parseLearnCluePacket` reads. A release that names another is refused. */
export const kLearnCluePacketContract = "clue.native.v1";

/**
 * Throws unless the target is one of CLUE's releases on Learn. Any release matching `kCLUELearnFamily`
 * is accepted, so a release ForeverLearning assigns later needs no CLUE change; every reply must still
 * pass `parseLearnCluePacket`.
 */
export function assertSupportedLearnRelease(target: {mode: string; compositionHash: string}) {
  if (typeof target.mode !== "string" || typeof target.compositionHash !== "string" ||
      !kCLUELearnFamily.test(target.mode) || !/^[a-f0-9]{64}$/.test(target.compositionHash)) {
    throw new Error("Unknown CLUE release pin");
  }
}

type Row = Record<string, unknown>;
function record(value: unknown, fields: string[]): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(f => Object.prototype.hasOwnProperty.call(value, f));
}
function text(value: unknown, cap: number): value is string {
  return typeof value === "string" && !!value.trim() && Array.from(value).length <= cap;
}
const kMaxDirectives = 16;
const refuse = (): never => { throw new Error("Invalid Learn CLUE presentation"); };

/** Decode only after Learn's completion/identity receipts. Context is the saved request's sent snapshot. */
export function parseLearnCluePacket(source: string, sent: ContextPacket | null) {
  if (new TextEncoder().encode(source).length > 34000) refuse();
  const packet: unknown = JSON.parse(source);
  if (!record(packet, ["schema_version", "learner_message", "directives", "in_reply_to"]) ||
      packet.schema_version !== "clue.response_packet.v3" ||
      !record(packet.learner_message, ["text"]) || !text(packet.learner_message.text, 24000) ||
      !Array.isArray(packet.directives)) return refuse();
  const origin = packet.in_reply_to, workspace = sent?.workspace_state;
  if (sent) {
    if (!record(origin, ["client_request_id", "document_id", "revision"]) ||
        origin.client_request_id !== sent.envelope.trace.request_id ||
        origin.document_id !== (workspace?.document_id ?? null) ||
        origin.revision !== (workspace?.revision ?? null)) refuse();
  } else if (origin !== null) {refuse();}
  const ids = new Set<string>(), highlights: TutorHighlight[] = [];
  // A malformed directive, one past the first 16, or a pointer the sent snapshot cannot back is
  // dropped, not the reply: a refused packet would fail the same way on every replay of the saved
  // request and leave the student stuck.
  for (const directive of packet.directives.slice(0, kMaxDirectives)) {
    if (!record(directive, ["directive_id", "op", "target", "label"]) ||
        !text(directive.directive_id, 128) || ids.has(directive.directive_id)) continue;
    ids.add(directive.directive_id);
    if (directive.op !== "highlight" ||
        !text(directive.label, 300) || !record(directive.target, ["tile_id", "node_id"]) ||
        !text(directive.target.tile_id, 256) || !text(directive.target.node_id, 256)) continue;
    if (!sent?.envelope.client_capabilities?.directive_tiers.includes("observe")) continue;
    const target = directive.target as {tile_id: string; node_id: string};
    const tiles = workspace?.tiles.filter(tile => tile.tile_id === target.tile_id && tile.type === "Dataflow");
    if (tiles?.length !== 1) continue;
    const nodes = (tiles[0].content as {nodes?: {id?: string}[]}).nodes;
    if (!Array.isArray(nodes) || nodes.filter(node => node?.id === target.node_id).length !== 1) continue;
    if (highlights.some(h => h.tileId === target.tile_id && h.objectId === target.node_id)) continue;
    highlights.push({tileId: target.tile_id, objectId: target.node_id, label: directive.label,
      documentId: workspace!.document_id, basisRevision: workspace!.revision});
  }
  return {text: packet.learner_message.text, highlights};
}
