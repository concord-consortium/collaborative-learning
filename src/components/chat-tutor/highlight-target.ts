import { TutorHighlight } from "../../../shared/chat-tutor-highlight";
import type { IHighlightContentModel } from "../../models/highlights/highlight-content-model";

/** Whether a tile in the student's document still holds a node with this id. */
export type DataflowNodeLookup = (tileId: string, nodeId: string) => boolean;

interface DataflowNodesSlice {
  type: string;
  program?: { nodes?: { get(id: string): unknown } };
}

// Reads one tile and one node key, so an observer calling it is not re-run by the program's ticks.
export function dataflowNodeLookup(content: Pick<IHighlightContentModel, "getTileContent">): DataflowNodeLookup {
  return (tileId, nodeId) => {
    const tile = content.getTileContent(tileId) as DataflowNodesSlice | undefined;
    return tile?.type === "Dataflow" && !!tile.program?.nodes?.get(nodeId);
  };
}

/** A later unrelated edit does not invalidate a pointer; document and node identity do. */
export function currentTutorHighlight(highlight: TutorHighlight, documentId: string | undefined,
    hasNode: DataflowNodeLookup | undefined) {
  if (highlight.documentId === undefined) return true;
  if (highlight.documentId !== documentId) return false;
  return !!hasNode?.(highlight.tileId, highlight.objectId);
}
