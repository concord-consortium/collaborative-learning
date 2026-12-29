import classNames from "classnames";
import { observer } from "mobx-react-lite";
import React, { useRef } from "react";
import { useResizeDetector } from "react-resize-detector";
import { useReadOnlyContext } from "../../../components/document/read-only-context";
import { useTimelineContent } from "../hooks/use-timeline-content";
import { getEventColorClass, TimelineEvent } from "../timeline-types";
import { EventShape } from "./event-shape";
import { useHiddenEventTypes } from "./hidden-event-types-context";

import "./event-overlay.scss";

// The least of a covered label that still shows, so a student can tell there is more than one.
const kLabelFanStepPx = 5;

/**
 * Where to draw labels whose natural centers are `centers` (pixels), in the same order: each at least
 * `kLabelFanStepPx` right of the one before it on screen, each pushed run centered on the labels' own
 * spread, and none closer to the run before it than the step.
 */
export function fanLabelCenters(centers: number[]): number[] {
  const order = centers.map((_, i) => i).sort((a, b) => centers[a] - centers[b]);
  const placed = order.map(i => centers[i]);
  let clusterStart = 0;
  let prevClusterEnd = -Infinity;
  const closeCluster = (end: number) => {
    const room = placed[clusterStart] - (prevClusterEnd + kLabelFanStepPx);
    const shift = Math.min((placed[end] - centers[order[end]]) / 2, room);
    for (let k = clusterStart; k <= end; k++) placed[k] -= shift;
    prevClusterEnd = placed[end];
  };
  for (let k = 1; k < placed.length; k++) {
    if (placed[k] >= placed[k - 1] + kLabelFanStepPx) {
      closeCluster(k - 1);
      clusterStart = k;
    } else {
      placed[k] = placed[k - 1] + kLabelFanStepPx;
    }
  }
  if (placed.length) closeCluster(placed.length - 1);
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

  function getEventPosition(event: TimelineEvent) {
    const startPct = content.timeToViewPct(event.windowStart);
    const endPct = content.timeToViewPct(event.windowEnd);
    if (startPct === undefined || endPct === undefined) return null;

    const leftPct = Math.max(startPct, 0);
    const widthPct = Math.min(endPct, 100) - leftPct;

    return { leftPct, widthPct };
  }

  const placedEvents = visibleEvents.flatMap(event => {
    const pos = getEventPosition(event);
    return pos ? [{ event, pos, centerPct: pos.leftPct + pos.widthPct / 2 }] : [];
  });
  // Until the overlay has a width, labels stay at their events' centers.
  const naturalPx = placedEvents.map(p => p.centerPct * (width ?? 0) / 100);
  const offsetsPx = width ? fanLabelCenters(naturalPx).map((px, i) => px - naturalPx[i]) : [];

  return (
    <>
      <div ref={measureRef} className="event-overlay-measure" />
      {placedEvents.map(({ event, pos, centerPct }, i) => {
        const colorWord = colorWords.get(event.eventType);
        const colorClass = getEventColorClass(colorWord ?? "");
        const overlayStyle = {
          left: `${pos.leftPct}%`,
          width: `${pos.widthPct}%`,
        };
        const labelStyle = { left: labelLeft(centerPct, offsetsPx[i] ?? 0) };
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
    </>
  );
});
