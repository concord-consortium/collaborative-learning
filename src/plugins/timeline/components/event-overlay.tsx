import classNames from "classnames";
import { observer } from "mobx-react-lite";
import React, { useRef } from "react";
import { useResizeDetector } from "react-resize-detector";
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

// How far apart fanned labels are drawn, so a student can tell there is more than one.
const kLabelFanStepPx = 5;
// The furthest right a label is pushed. A long recording can put a hundred events on one spot, so a
// crowd shows its first five labels and stacks the rest.
const kLabelFanMaxPushPx = 4 * kLabelFanStepPx;
// Centers closer than this are the same spot: two events with one midpoint differ by rounding
// whose sign changes with the view.
const kSameCenterPx = 0.001;

/**
 * Where to draw labels whose natural centers are `centers` (pixels in `[0, width]`), in the same
 * order. Each label is a full `kLabelFanStepPx` right of the one before it on screen, or stacked on
 * it once that would push it more than `kLabelFanMaxPushPx`. A fanned group is centered on its
 * events where it has room: it stays right of the group before it and inside the plot, so against
 * either it fans to one side. A group that would pass the right side moves left, taking the groups
 * before it along as far as it needs.
 */
export function fanLabelCenters(centers: number[], width: number): number[] {
  const order = centers.map((_, i) => i).sort((a, b) => {
    const apart = centers[a] - centers[b];
    return Math.abs(apart) < kSameCenterPx ? a - b : apart;
  });
  const placed = order.map(i => centers[i]);
  const stacked = placed.map(() => false);
  let groupStart = 0;
  let prevGroupEnd = -Infinity;
  const centerGroup = (end: number) => {
    let maxPush = 0;
    for (let k = groupStart; k <= end; k++) maxPush = Math.max(maxPush, placed[k] - centers[order[k]]);
    const shift = Math.min(maxPush / 2, placed[groupStart] - (prevGroupEnd + kLabelFanStepPx), placed[groupStart]);
    for (let k = groupStart; k <= end; k++) placed[k] -= shift;
    prevGroupEnd = placed[end];
  };
  for (let k = 1; k < placed.length; k++) {
    const next = placed[k - 1] + kLabelFanStepPx;
    if (placed[k] >= next) {
      centerGroup(k - 1);
      groupStart = k;
    } else {
      stacked[k] = next - placed[k] > kLabelFanMaxPushPx;
      placed[k] = stacked[k] ? placed[k - 1] : next;
    }
  }
  if (placed.length) centerGroup(placed.length - 1);
  // Back from the right side, keeping each label's step or stack. A plot too narrow for that stacks
  // the rest at its left side.
  let limit = width;
  for (let k = placed.length - 1; k >= 0; k--) {
    placed[k] = Math.max(0, Math.min(placed[k], limit));
    limit = stacked[k] ? placed[k] : placed[k] - kLabelFanStepPx;
  }
  const result: number[] = [];
  order.forEach((i, k) => { result[i] = placed[k]; });
  return result;
}

function labelLeft(centerPct: number, offsetPx: number) {
  if (Math.abs(offsetPx) < 0.01) return `${centerPct}%`;
  return `calc(${centerPct}% ${offsetPx < 0 ? "-" : "+"} ${Math.abs(offsetPx)}px)`;
}

export const EventOverlay = observer(function EventOverlay() {
  const content = useTimelineContent();
  const readOnly = useReadOnlyContext();
  const hiddenEventTypes = useHiddenEventTypes();
  const visibleEvents = content.visibleEvents
                          .filter(event => !hiddenEventTypes.types.includes(event.eventType));
  const colorWords = content.eventTypeColorWords;
  const measureRef = useRef<HTMLDivElement>(null);
  const { width } = useResizeDetector({ targetRef: measureRef });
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

  const placedEvents = visibleEvents.flatMap(event => {
    const pos = getEventPosition(event);
    if (!pos) return [];
    const isSelected = event.caseId === content.pickedEvent?.caseId;
    return [{ event, pos, centerPct: pos.leftPct + pos.widthPct / 2, isSelected }];
  });
  // Until the overlay has a width, labels stay at their events' centers.
  const naturalPx = placedEvents.map(p => p.centerPct * (width ?? 0) / 100);
  const fannedPx = width ? fanLabelCenters(naturalPx, width) : naturalPx;
  // The label further right is on top, so each covered one keeps the sliver on its left. Equal
  // positions keep event order. The selected label is on top of them all.
  const stackOrder: number[] = [];
  naturalPx.map((_, i) => i)
    .sort((a, b) => Number(placedEvents[a].isSelected) - Number(placedEvents[b].isSelected) ||
      fannedPx[a] - fannedPx[b] || a - b)
    .forEach((i, rank) => { stackOrder[i] = rank + 1; });

  return (
    <>
      {placedEvents.map(({ event, pos, isSelected }) => (
        <div key={event.caseId}
          className={classNames("event-overlay", getEventColorClass(colorWords.get(event.eventType) ?? ""),
            { selected: isSelected })}
          style={{ left: `${pos.leftPct}%`, width: `${pos.widthPct}%` }} />
      ))}
      {/* Its own stacking context, so the labels' order among themselves can't lift them over the
          marker or the event being created. */}
      <div ref={measureRef} className="event-labels">
        {placedEvents.map(({ event, centerPct, isSelected }, i) => {
          const colorWord = colorWords.get(event.eventType);
          const labelStyle = { left: labelLeft(centerPct, fannedPx[i] - naturalPx[i]), zIndex: stackOrder[i] };
          const onLabelClick = () => {
            const wasCreating = content.isCreatingEvent;
            content.selectEvent(event.index);
            announce(describeEventSelected(content, wasCreating));
          };
          return (
            <React.Fragment key={event.caseId}>
              {/* Outside the editable tile's Tab cycle until the graph has a keyboard design; Prev and
                  Next select events by keyboard. A read-only tile has no cycle, so Tab reaches them there. */}
              <button
                className={classNames("event-label-button", getEventColorClass(colorWord ?? ""),
                  { selected: isSelected })}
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
      </div>
      {/* After the labels' wrapper, which takes no pointer events of its own. */}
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
