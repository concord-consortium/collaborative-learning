import classNames from "classnames";
import { observer } from "mobx-react-lite";
import React, { useRef } from "react";
import { useReadOnlyContext } from "../../../components/document/read-only-context";
import { useLiveAnnouncer } from "../../../hooks/use-live-announcer";
import { useDeleteSelectedEvent } from "../hooks/use-delete-selected-event";
import { useTimelineContent } from "../hooks/use-timeline-content";
import { getEventColorClass, TimelineEvent } from "../timeline-types";
import { describeEventSelected } from "./describe-view";
import { focusFirstContentControl } from "./timeline-content-controls";
import { EventShape } from "./event-shape";
import { useHiddenEventTypes } from "./hidden-event-types-context";

import DeleteEventIcon from "../assets/delete-event-icon.svg";

import "./event-overlay.scss";

export const EventOverlay = observer(function EventOverlay() {
  const content = useTimelineContent();
  const readOnly = useReadOnlyContext();
  const hiddenEventTypes = useHiddenEventTypes();
  const visibleEvents = content.visibleEvents
                          .filter(event => !hiddenEventTypes.types.includes(event.eventType));
  const colorWords = content.eventTypeColorWords;
  const { announcerRef, announce } = useLiveAnnouncer();
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  // The button goes with its event, so the dialog can't hand focus back to it.
  const confirmDelete = useDeleteSelectedEvent(announce, () => {
    const container = deleteButtonRef.current?.closest<HTMLElement>(".timeline-container") ?? null;
    requestAnimationFrame(() => focusFirstContentControl(container));
  });

  function getEventPosition(event: TimelineEvent) {
    const startPct = content.timeToViewPct(event.windowStart);
    const endPct = content.timeToViewPct(event.windowEnd);
    if (startPct === undefined || endPct === undefined) return null;

    const leftPct = Math.max(startPct, 0);
    const widthPct = Math.min(endPct, 100) - leftPct;

    return { leftPct, widthPct };
  }

  const selected = !readOnly && content.canDeleteSelectedEvent(hiddenEventTypes.types)
    ? content.pickedEvent : undefined;
  const selectedPos = selected && getEventPosition(selected);

  return (
    <>
      {visibleEvents.map(event => {
        const pos = getEventPosition(event);
        if (!pos) return null;

        const colorWord = colorWords.get(event.eventType);
        const colorClass = getEventColorClass(colorWord ?? "");
        const overlayStyle = {
          left: `${pos.leftPct}%`,
          width: `${pos.widthPct}%`,
        };
        const labelStyle = { left: `${pos.leftPct + pos.widthPct / 2}%` };
        const onLabelClick = () => {
          const wasCreating = content.isCreatingEvent;
          content.selectEvent(event.index);
          announce(describeEventSelected(content, wasCreating));
        };
        const isSelected = event.caseId === content.pickedEvent?.caseId;

        return (
          <React.Fragment key={event.caseId}>
            <div className={classNames("event-overlay", colorClass, { selected: isSelected })} style={overlayStyle} />
            {/* Outside the editable tile's Tab cycle until the graph has a keyboard design; Prev and
                Next select events by keyboard. A read-only tile has no cycle, so Tab reaches them there. */}
            <button
              className={classNames("event-label-button", colorClass, { selected: isSelected })}
              style={labelStyle}
              onClick={onLabelClick}
              aria-current={isSelected || undefined}
              // A read-only copy shares this model, so it must not drop the editable pane's unsaved event.
              disabled={readOnly && content.isCreatingEvent}
              tabIndex={readOnly ? undefined : -1}
            >
              {event.index + 1}
            </button>
            <div className="event-label-shape" style={labelStyle}>
              <EventShape colorWord={colorWord} />
            </div>
          </React.Fragment>
        );
      })}
      {selectedPos && selectedPos.widthPct > 0 &&
        <button
          ref={deleteButtonRef}
          className="event-delete-button"
          style={{ left: `${selectedPos.leftPct + selectedPos.widthPct}%` }}
          onClick={confirmDelete}
          aria-label={`Delete ${content.selectedEventLabel}`}
          title={`Delete ${content.selectedEventLabel}`}
        >
          <DeleteEventIcon />
        </button>
      }
      <div ref={announcerRef} className="visually-hidden" aria-live="polite" />
    </>
  );
});
