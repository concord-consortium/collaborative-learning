import classNames from "classnames";
import { DateTime } from "luxon";
import { observer } from "mobx-react-lite";
import React, { useRef } from "react";
import { useReadOnlyContext } from "../../../components/document/read-only-context";
import { DynamicScrollbar } from "../../../components/ui/dynamic-scrollbar";
import { useScrub } from "../../../components/ui/use-scrub";
import { useLiveAnnouncer } from "../../../hooks/use-live-announcer";
import { SharedSeismogramType } from "../../shared-seismogram/shared-seismogram";
import { WaveformPanel } from "../../shared-seismogram/components/waveform-panel";
import { useTimelineContent } from "../hooks/use-timeline-content";
import { TimelineContentModelType } from "../models/timeline-content";
import { getEventColorClass } from "../timeline-types";
import { describeView } from "./describe-view";
import { useHiddenEventTypes } from "./hidden-event-types-context";

import "./full-timeline.scss";

/**
 * The whole record in a strip below the plot, with an overlay marking the part the plot shows.
 * Dragging the overlay moves the view, and a press elsewhere on the strip centers the view there.
 * A hidden scrollbar thumb does the same from the keyboard. Read-only, the strip only displays the view.
 */
export const FullTimeline = observer(function FullTimeline() {
  const content = useTimelineContent();
  const { sharedSeismogram, dataStartTime, dataEndTime, viewStartTime, viewEndTime } = content;
  if (!sharedSeismogram || !dataStartTime || !dataEndTime || !viewStartTime || !viewEndTime) return null;
  if (dataEndTime <= dataStartTime) return null;
  // A separate component, so that a scrub still in progress ends when the strip goes away
  return (
    <FullTimelineStrip
      content={content}
      sharedSeismogram={sharedSeismogram}
      dataStartTime={dataStartTime}
      dataEndTime={dataEndTime}
    />
  );
});

interface IFullTimelineStripProps {
  content: TimelineContentModelType;
  sharedSeismogram: SharedSeismogramType;
  dataStartTime: DateTime;
  dataEndTime: DateTime;
}

const FullTimelineStrip = observer(function FullTimelineStrip({
  content, sharedSeismogram, dataStartTime, dataEndTime
}: IFullTimelineStripProps) {
  const readOnly = useReadOnlyContext();
  const stripRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  // The strip and the hidden scrollbar can each be scrubbing at once; the view as the first one began
  const scrubCountRef = useRef(0);
  const scrubStartViewRef = useRef({ start: 0, end: 0 });
  const scrubOriginRef = useRef<ReturnType<TimelineContentModelType["panOrigin"]>>();
  const { announcerRef, announce } = useLiveAnnouncer();

  const totalStart = dataStartTime.toMillis();
  const totalEnd = dataEndTime.toMillis();
  const viewStart = content.viewStartMs ?? totalStart;
  const viewEnd = content.viewEndMs ?? totalEnd;
  const toPct = (ms: number) => (ms - totalStart) / (totalEnd - totalStart) * 100;

  // A scrub or a scrollbar key only moves the view. Its width is read from the model rather than taken
  // from the gesture, which measured it before any running zoom finished.
  const handleViewChange = (start: number) => {
    content.settleViewAnimation();
    const rangeMs = content.viewRangeMs;
    if (rangeMs === undefined) return;
    // Whole milliseconds, so that rounding can't change the width of the view as it moves
    const startMs = Math.max(totalStart, Math.min(Math.round(start), totalEnd - Math.round(rangeMs)));
    content.panView(DateTime.fromMillis(startMs), DateTime.fromMillis(startMs + Math.round(rangeMs)),
      scrubOriginRef.current);
  };
  // Each scrub is saved, and undone, as a single change.
  const handleScrubStart = () => {
    if (scrubCountRef.current++ === 0) {
      scrubStartViewRef.current = { start: content.viewStartMs ?? 0, end: content.viewEndMs ?? 0 };
      scrubOriginRef.current = content.panOrigin();
    }
    content.beginViewPreview();
  };
  const handleScrubEnd = () => {
    content.endViewPreview();
    if (--scrubCountRef.current > 0) return;
    scrubOriginRef.current = undefined;
    const { start, end } = scrubStartViewRef.current;
    if (content.viewStartMs !== start || content.viewEndMs !== end) announce(describeView(content));
  };

  const { isScrubbing, trackHandlers } = useScrub({
    trackRef: stripRef, handleRef: overlayRef, totalStart, totalEnd, viewStart, viewEnd, disabled: readOnly,
    onViewChange: handleViewChange, onScrubStart: handleScrubStart, onScrubEnd: handleScrubEnd
  });

  return (
    <div className="full-timeline-area">
      {/* The scrollbar thumb conveys the same position to assistive technology. */}
      <div
        aria-hidden="true"
        ref={stripRef}
        className={classNames("full-timeline", { "read-only": readOnly, "is-scrubbing": isScrubbing })}
        {...trackHandlers}
      >
        <WaveformPanel
          mode="overview"
          sharedSeismogram={sharedSeismogram}
          startTime={dataStartTime}
          endTime={dataEndTime}
        />
        <FullTimelineEvents content={content} totalStart={totalStart} totalEnd={totalEnd} />
        <div
          ref={overlayRef}
          className="full-timeline-overlay"
          style={{ "--overlay-left": `${toPct(viewStart)}%`, width: `${toPct(viewEnd) - toPct(viewStart)}%` } as
            React.CSSProperties}
        />
        <FullTimelineMarker content={content} totalStart={totalStart} totalEnd={totalEnd} />
        <div className="full-timeline-label">Full Timeline</div>
      </div>
      <DynamicScrollbar
        thumbAriaLabel="Timeline scroll position"
        thumbValueText={describeView(content)}
        totalStart={totalStart}
        totalEnd={totalEnd}
        viewStart={viewStart}
        viewEnd={viewEnd}
        disabled={readOnly}
        onViewChange={handleViewChange}
        onScrubStart={handleScrubStart}
        onScrubEnd={handleScrubEnd}
      />
      <div ref={announcerRef} className="visually-hidden" aria-live="polite" />
    </div>
  );
});

interface IDataRangeProps {
  content: TimelineContentModelType;
  totalStart: number;
  totalEnd: number;
}

/** Position within the whole data range, clamped to the ends of the strip. */
function toStripPct(ms: number, totalStart: number, totalEnd: number) {
  return Math.max(0, Math.min(100, (ms - totalStart) / (totalEnd - totalStart) * 100));
}

// Doesn't read the view, so that moving the view doesn't redraw the events
const FullTimelineEvents = observer(function FullTimelineEvents(
  { content, totalStart, totalEnd }: IDataRangeProps
) {
  const toPct = (ms: number) => toStripPct(ms, totalStart, totalEnd);
  const hiddenEventTypes = useHiddenEventTypes();
  const colorWords = content.eventTypeColorWords;
  return (
    <>
      {content.shownEvents(hiddenEventTypes.types).map(event => {
        const windowStart = event.windowStart.toMillis();
        const windowEnd = event.windowEnd.toMillis();
        if (windowEnd <= totalStart || windowStart >= totalEnd) return null;
        const left = toPct(windowStart);
        const width = toPct(windowEnd) - left;
        const colorWord = colorWords.get(event.eventType);
        return (
          <div
            key={event.index}
            className={classNames("full-timeline-event", getEventColorClass(colorWord))}
            style={{ left: `${left}%`, width: `${width}%` }}
          />
        );
      })}
    </>
  );
});

// An indicator only, positioned against the whole data range rather than the model's
// timeToViewPct, so it still shows where the marker is once it has scrolled out of the
// zoomed view above.
const FullTimelineMarker = observer(function FullTimelineMarker(
  { content, totalStart, totalEnd }: IDataRangeProps
) {
  const { markerTime, hoverTime, isPlacingMarker } = content;
  const time = isPlacingMarker ? hoverTime : markerTime;
  if (!time) return null;
  // toStripPct clamps, which is right for an event bar overlapping the range and wrong for a point:
  // a marker outside the data would sit at the strip's end reading as "marker at the end of the
  // data", while the plot shows nothing even after View All.
  const ms = time.toMillis();
  if (ms < totalStart || ms > totalEnd) return null;
  const left = toStripPct(ms, totalStart, totalEnd);
  return (
    <div className={classNames("full-timeline-marker", { placing: isPlacingMarker })} style={{ left: `${left}%` }} />
  );
});
