import { useContext } from "react";
import { useCautionAlert } from "../../../components/utilities/use-caution-alert";
import { TileModelContext } from "../../../components/tiles/tile-api";
import { LogEventName } from "../../../lib/logger-types";
import { logTileChangeEvent } from "../../../models/tiles/log/log-tile-change-event";
import { useHiddenEventTypes } from "../components/hidden-event-types-context";
import { useTimelineContent } from "./use-timeline-content";

/**
 * Returns a function that asks for confirmation, then deletes the selected event. `announce` must
 * belong to an element that outlives the delete.
 */
export function useDeleteSelectedEvent(announce: (message: string) => void, onDeleted?: () => void) {
  const content = useTimelineContent();
  const hiddenEventTypes = useHiddenEventTypes();
  const tile = useContext(TileModelContext);

  const deleteSelectedEvent = () => {
    const label = content.selectedEventLabel;
    const event = content.deleteSelectedEvent(hiddenEventTypes.types);
    if (!event) return;
    announce(`${label} deleted.`);
    onDeleted?.();
    // The delete has happened; a logging failure must not look like it failed.
    try {
      logTileChangeEvent(LogEventName.TIMELINE_TOOL_CHANGE, {
        tileId: tile?.id ?? "",
        operation: "deleteEvent",
        change: {
          source: event.source, caseId: event.caseId, eventType: event.eventType,
          windowStart: event.windowStart.toUTC().toISO(), windowEnd: event.windowEnd.toUTC().toISO()
        }
      });
    } catch (e) {
      console.error("Unable to log timeline change", e);
    }
  };

  const [showConfirm] = useCautionAlert({
    title: "Delete Event",
    content: "You are about to delete an Event. Are you sure?",
    confirmLabel: "Delete Event",
    onConfirm: deleteSelectedEvent
  });
  return showConfirm;
}
