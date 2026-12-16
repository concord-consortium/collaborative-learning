import { TutorHighlight } from "../../../shared/chat-tutor-highlight";

interface DocumentSnapshotSlice {
  tileMap?: Record<string, { content?: { type?: string; program?: { nodes?: Record<string, { id?: string }> } } }>;
}

/** A later unrelated edit does not invalidate a pointer; document and node identity do. */
export function currentTutorHighlight(highlight: TutorHighlight, documentId: string | undefined, snapshot: unknown) {
  if (highlight.documentId === undefined) return true;
  if (highlight.documentId !== documentId) return false;
  const tile = (snapshot as DocumentSnapshotSlice | undefined)?.tileMap?.[highlight.tileId]?.content;
  return tile?.type === "Dataflow" && tile.program?.nodes?.[highlight.objectId]?.id === highlight.objectId;
}
