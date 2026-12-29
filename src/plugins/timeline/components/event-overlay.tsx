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
// The furthest right a label is pushed. A long recording can put a hundred events on one spot, so a
// crowd shows its first five labels and stacks the rest; centered, none moves more than half this.
const kLabelFanMaxPushPx = 4 * kLabelFanStepPx;

/**
 * Where to draw labels whose natural centers are `centers` (pixels), in the same order: each at least
 * `kLabelFanStepPx` right of the one before it on screen, up to `kLabelFanMaxPushPx`; each pushed
 * run centered on the labels' own spread, no closer to the run before it than the step, and inside
 * `[0, width]` unless its events are not.
 */
export function fanLabelCenters(centers: number[], width: number): number[] {
  const order = centers.map((_, i) => i).sort((a, b) => centers[a] - centers[b]);
  const placed = order.map(i => centers[i]);
  let clusterStart = 0;
  let prevClusterEnd = -Infinity;
  const closeCluster = (end: number) => {
    const first = centers[order[clusterStart]];
    const last = centers[order[end]];
    let shift = Math.min((placed[end] - last) / 2,
      placed[clusterStart] - (prevClusterEnd + kLabelFanStepPx), placed[clusterStart] - Math.min(0, first));
    shift = Math.max(shift, placed[end] - Math.max(width, last));
    for (let k = clusterStart; k <= end; k++) placed[k] -= shift;
    prevClusterEnd = placed[end];
  };
  for (let k = 1; k < placed.length; k++) {
    if (placed[k] >= placed[k - 1] + kLabelFanStepPx) {
      closeCluster(k - 1);
      clusterStart = k;
    } else {
      placed[k] = Math.min(placed[k - 1] + kLabelFanStepPx, centers[order[k]] + kLabelFanMaxPushPx);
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
  const fannedPx = width ? fanLabelCenters(naturalPx, width) : naturalPx;
  // The label further right is on top, so each covered one keeps the sliver on its left. Equal
  // positions keep event order.
  const stackOrder: number[] = [];
  naturalPx.map((_, i) => i).sort((a, b) => fannedPx[a] - fannedPx[b] || a - b)
    .forEach((i, rank) => { stackOrder[i] = rank + 1; });

  return (
    <>
      {placedEvents.map(({ event, pos }) => (
        <div key={event.caseId}
          className={classNames("event-overlay", getEventColorClass(colorWords.get(event.eventType) ?? ""))}
          style={{ left: `${pos.leftPct}%`, width: `${pos.widthPct}%` }} />
      ))}
      {/* Its own stacking context, so the labels' order among themselves can't lift them over the
          marker or the event being created. */}
      <div ref={measureRef} className="event-labels">
        {placedEvents.map(({ event, centerPct }, i) => {
          const colorWord = colorWords.get(event.eventType);
          const labelStyle = { left: labelLeft(centerPct, fannedPx[i] - naturalPx[i]), zIndex: stackOrder[i] };
          return (
            <React.Fragment key={event.caseId}>
              {/* Outside the editable tile's Tab cycle until the graph has a keyboard design; Prev and
                  Next select events by keyboard. A read-only tile has no cycle, so Tab reaches them there. */}
              <button
                className={classNames("event-label-button", getEventColorClass(colorWord ?? ""))}
                style={labelStyle}
                onClick={() => content.selectEvent(event.index)}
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
      </div>
    </>
  );
});
