import { LogEventName } from "../../lib/logger-types";
import { logTileChangeEvent } from "../../models/tiles/log/log-tile-change-event";
import { ITileContentModel } from "../../models/tiles/tile-content";
import { getTileIdFromContent } from "../../models/tiles/tile-model";

/**
 * Logs a FLOWCHART_TOOL_CHANGE for one student action in a flowchart tile. The logger adds the user,
 * group, document and tile context, so `change` only needs what the action did, such as the ids of
 * the shapes or wires it touched.
 */
export function logFlowchartEvent(
  content: ITileContentModel, operation: string, change: Record<string, any>
) {
  // Runs after the model has changed, so a logging error must not fail the edit.
  try {
    logTileChangeEvent(LogEventName.FLOWCHART_TOOL_CHANGE, {
      tileId: getTileIdFromContent(content) ?? "",
      operation,
      change
    });
  } catch (e) {
    console.error("Unable to log flowchart change", e);
  }
}
