import classNames from "classnames";
import { observer } from "mobx-react-lite";
import React, { useEffect, useRef, useState } from "react";
import { useReadOnlyContext } from "../../../components/document/read-only-context";
import { kTileIdAttr, kTileSelector } from "../../../components/tiles/tile-dom";
import { useLiveAnnouncer } from "../../../hooks/use-live-announcer";
import { useTimelineContent } from "../hooks/use-timeline-content";
import { describeEventStarted, describeView, formatTime, kEventCreationCancelled } from "./describe-view";
import { useHiddenEventTypes } from "./hidden-event-types-context";
import { focusFirstContentControl } from "./timeline-content-controls";

import "./timeline-plot.scss";

// A press that moves farther than this is a drag rather than a click.
const kDragThresholdPx = 5;

interface IDragState {
  pointerId: number;
  startX: number;
  startY: number;
  startViewStartMs: number;
  msPerPx: number;
  moved: boolean;
}

interface IProps {
  children: React.ReactNode;
}

/**
 * Wraps the timeline graph: a click zooms in centered on the clicked time, a shift-click zooms
 * out, and a drag pans. Read-only, it only displays the graph.
 */
export const TimelinePlot = observer(function TimelinePlot({ children }: IProps) {
  const content = useTimelineContent();
  const readOnly = useReadOnlyContext();
  const plotRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<IDragState | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isShiftDown, setIsShiftDown] = useState(false);
  const { announcerRef, announce } = useLiveAnnouncer();
  const hiddenEventTypes = useHiddenEventTypes();

  // Save a drag that is still in progress when the plot goes away or becomes read-only. Removing
  // the plot's element sends its lost pointer capture to the document, not to the plot.
  useEffect(() => () => {
    if (dragRef.current?.moved) content.endViewPreview();
    dragRef.current = null;
    setIsDragging(false);
  }, [content, readOnly]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Shift") setIsShiftDown(e.type === "keydown");
    };
    const handleBlur = () => setIsShiftDown(false);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("keyup", handleKey);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("keyup", handleKey);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  const timeAtClientX = (e: React.PointerEvent<HTMLDivElement>) => {
    const { viewStartTime, viewRangeMs } = content;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!viewStartTime || !viewRangeMs || rect.width <= 0) return undefined;
    return viewStartTime.plus({ milliseconds: (e.clientX - rect.left) / rect.width * viewRangeMs });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // A drag measures from the view as it is now, so a running zoom has to finish first.
    content.settleViewAnimation();
    const { viewStartMs, viewRangeMs } = content;
    const width = e.currentTarget.getBoundingClientRect().width;
    if (e.button !== 0 || dragRef.current || viewStartMs == null || !viewRangeMs || width <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startViewStartMs: viewStartMs,
      msPerPx: viewRangeMs / width,
      moved: false
    };
  };

  // Escape cancels placement or event creation, but only while focus is in this tile or its toolbar:
  // the listener is on window, so Escape pressed anywhere else in CLUE would otherwise cancel it.
  // The toolbar is in a portal outside the tile, and it is where focus is after a click on Add Time
  // Marker or Add Event. The key is consumed so the tile's focus trap and the toolbar, which also
  // act on Escape, don't exit the tile in the same press.
  useEffect(() => {
    if (readOnly || (!content.isPlacingMarker && !content.isCreatingEvent)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const tile = plotRef.current?.closest(kTileSelector);
      const focused = document.activeElement;
      const inTile = !!tile?.contains(focused);
      const inToolbar = !!tile &&
        focused?.closest("[data-tile-id]")?.getAttribute("data-tile-id") === tile.getAttribute(kTileIdAttr);
      if (!inTile && !inToolbar) return;
      // Escape while the type list is open is the list's, to close it. After a click, focus is on
      // the picker's header rather than in the list.
      const picker = focused?.closest(".pending-event-type");
      if (picker?.querySelector(".list.show")) return;
      e.stopPropagation();
      if (content.isPlacingMarker) {
        content.stopPlacingMarker();
        announce("Marker placement cancelled.");
      } else {
        // The pending event's controls go with it, taking focus with them. Prev and Next are
        // re-enabled by the next render, so wait for it.
        const container = focused instanceof HTMLElement && focused.closest(".pending-event-overlay")
          ? focused.closest<HTMLElement>(".timeline-container") : null;
        content.cancelEventCreation();
        announce(kEventCreationCancelled);
        if (container) requestAnimationFrame(() => focusFirstContentControl(container));
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [announce, content, content.isPlacingMarker, content.isCreatingEvent, readOnly]);

  // Without this the dashed preview and its time label stay where the pointer left the plot,
  // looking like a marker that has already been placed.
  const handlePointerLeave = () => {
    if (content.hoverTime) content.clearHoverTime();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    setIsShiftDown(e.shiftKey);
    if (content.isPlacingMarker) {
      const time = timeAtClientX(e);
      if (time) content.setHoverTime(time);
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    if (!drag.moved) {
      if (Math.hypot(dx, e.clientY - drag.startY) <= kDragThresholdPx) return;
      drag.moved = true;
      setIsDragging(true);
      content.beginViewPreview();
    }
    // Pan relative to where the drag started, so the view stays under the pointer.
    const targetStartMs = drag.startViewStartMs - dx * drag.msPerPx;
    content.panBy((targetStartMs - (content.viewStartMs ?? targetStartMs)) / 1000);
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setIsDragging(false);
    if (drag?.moved) content.endViewPreview();
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    endDrag(e);
    if (drag.moved) {
      const dx = e.clientX - drag.startX;
      let result = "View unchanged.";
      if (content.viewStartMs !== drag.startViewStartMs) {
        result = "Panned.";
      } else if ((dx > 0 && !content.canPanLeft) || (dx < 0 && !content.canPanRight)) {
        result = "Already at the edge of the data.";
      }
      announce(`${result} ${describeView(content)}`);
      return;
    }
    const time = timeAtClientX(e);
    if (!time) return;
    // The first click while creating opens the event. Later ones are ignored: while an event is
    // open, a click on the graph belongs to it, not to zoom.
    if (content.isCreatingEvent) {
      if (!content.pendingEvent) {
        content.beginPendingEvent(time);
        announce(describeEventStarted(content));
      }
      return;
    }
    // While placing, the click belongs to the marker: zooming would move the ground out from under it.
    if (content.isPlacingMarker) {
      content.setMarkerTime(time);
      announce(`Marker placed at ${formatTime(time)}.`);
      return;
    }
    // A click on an event's band selects it, as its number label does, rather than zooming. Inside the
    // event already selected it zooms, so a student can look closer at it.
    // A band's borders draw it at least 2px wide, so a brief event reaches past its own end.
    const slopMs = 2 * (content.viewRangeMs ?? 0) / e.currentTarget.getBoundingClientRect().width;
    const event = e.shiftKey ? undefined : content.eventAt(time, hiddenEventTypes.types, slopMs);
    if (event && event.caseId !== content.pickedEvent?.caseId) {
      content.selectEvent(event.index);
      announce(`${content.selectedEventLabel} selected.`);
      return;
    }
    if (e.shiftKey && !content.canZoomOut) {
      announce(`Already showing the full time range. ${describeView(content)}`);
      return;
    }
    let action = "Zoomed in";
    if (e.shiftKey) action = "Zoomed out";
    else if (!content.canZoomIn) action = "Already at the closest zoom";
    content.zoom(e.shiftKey ? 2 : 0.5, time);
    // Near the edges of the data, the view is shifted rather than centered on the clicked time.
    const { viewStartMs = 0, viewRangeMs = 0 } = content;
    const centered = Math.abs(viewStartMs + viewRangeMs / 2 - time.toMillis()) <= 1;
    announce(`${action}${centered ? `, centered on ${formatTime(time)}` : ""}. ${describeView(content)}`);
  };

  // Also handles a lost pointer capture, so a missed pointerup can't leave a drag running.
  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) endDrag(e);
  };

  if (readOnly) {
    return <div className="timeline-plot">{children}</div>;
  }

  const isArmed = content.isPlacingMarker || (content.isCreatingEvent && !content.pendingEvent);
  const cursorClass = isArmed ? "placing"
    : isDragging ? "grabbing"
    : content.pendingEvent ? "pending"
    : isShiftDown ? "zoom-out" : "zoom-in";

  return (
    <>
      <div
        ref={plotRef}
        className={classNames("timeline-plot", "interactive", cursorClass)}
        onPointerDown={handlePointerDown}
        onPointerLeave={handlePointerLeave}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
      >
        {children}
      </div>
      <div ref={announcerRef} className="visually-hidden" aria-live="polite" />
    </>
  );
});
