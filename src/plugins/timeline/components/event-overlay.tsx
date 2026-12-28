import classNames from "classnames";
import { observer } from "mobx-react-lite";
import React from "react";
import { useReadOnlyContext } from "../../../components/document/read-only-context";
import { useLiveAnnouncer } from "../../../hooks/use-live-announcer";
import { useDeleteSelectedEvent } from "../hooks/use-delete-selected-event";
import { useTimelineContent } from "../hooks/use-timeline-content";
import { getEventColorClass, TimelineEvent } from "../timeline-types";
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
  const confirmDelete = useDeleteSelectedEvent(announce);

  function getEventPosition(event: TimelineEvent) {
    const startPct = content.timeToViewPct(event.windowStart);
    const endPct = content.timeToViewPct(event.windowEnd);
    if (startPct === undefined || endPct === undefined) return null;

    const leftPct = Math.max(startPct, 0);
    const widthPct = Math.min(endPct, 100) - leftPct;

    return { leftPct, widthPct };
  }

  const selected = !readOnly && content.canDeleteSelectedEvent(hiddenEventTypes.types)
    ? content.selectedEvent : undefined;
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
        const onLabelClick = () => content.selectEvent(event.index);

        return (
          <React.Fragment key={event.index}>
            <div className={classNames("event-overlay", colorClass)} style={overlayStyle} />
            {/* Outside the editable tile's Tab cycle until the graph has a keyboard design; Prev and
                Next select events by keyboard. A read-only tile has no cycle, so Tab reaches them there. */}
            <button
              className={classNames("event-label-button", colorClass)}
              style={labelStyle}
              onClick={onLabelClick}
              // Off while an event is being created, as Prev and Next are: selecting an event moves the
              // view away from the one being made.
              disabled={content.isCreatingEvent}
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
      {/* One button that moves with the selection, rather than one per event, so focus returning
          from the dialog after a delete lands on it again, now on the next event. */}
      {selectedPos && selectedPos.widthPct > 0 &&
        <button
          className="event-delete-button"
          style={{ left: `${selectedPos.leftPct + selectedPos.widthPct}%` }}
          onClick={confirmDelete}
          aria-label={`Delete ${content.selectedEventLabel}`}
          title="Delete Event"
          tabIndex={-1}
        >
          <DeleteEventIcon />
        </button>
      }
      <div ref={announcerRef} className="visually-hidden" aria-live="polite" />
    </>
  );
});
