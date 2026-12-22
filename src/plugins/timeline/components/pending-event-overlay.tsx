import classNames from "classnames";
import { DateTime } from "luxon";
import { observer } from "mobx-react-lite";
import React, { useEffect, useId, useRef, useState } from "react";
import { CustomSelect, ICustomDropdownItem } from "../../../clue/components/custom-select";
import { useReadOnlyContext } from "../../../components/document/read-only-context";
import { useLiveAnnouncer } from "../../../hooks/use-live-announcer";
import { hasEventColumns } from "../../shared-seismogram/events-table";
import { useTimelineContent } from "../hooks/use-timeline-content";
import { kMinEventWindowSeconds } from "../models/timeline-content";
import { eventColorWord, getEventColorClass, kDefaultColorWord, kStudentEventTypes } from "../timeline-types";
import { formatTime } from "./describe-view";
import { EventShape } from "./event-shape";
import { useHiddenEventTypes } from "./hidden-event-types-context";
import { focusFirstContentControl } from "./timeline-content-controls";

import "./pending-event-overlay.scss";

const kPendingEventTypeTestId = "pending-event-type";
/** The toolbar hands keyboard focus to this picker's header. */
export const kPendingEventTypeHeaderSelector = ".pending-event-type .header";

// A keyboard nudge of an edge, as a fraction of the visible view.
const kKeyboardStepFraction = 0.02;
const kKeyboardLargeStepFraction = 0.2;
const kMinGapMs = kMinEventWindowSeconds * 1000;
const kSaveFailedMessage = "Couldn't save the event.";
const kMissingColumnsMessage =
  "Couldn't save the event: its table needs the windowStart, windowEnd and eventType columns.";

type Edge = "start" | "end";
// `offsetMs` is from the pointer to the edge at pointerdown, so a press anywhere on the handle, or on
// one drawn clamped at the view's side, doesn't move the edge until the pointer does.
interface IDrag { pointerId: number, edge: Edge, ms: number, offsetMs: number, moved: boolean }
// Below this many pixels the window is too narrow for both handles to straddle its edges.
const kHandleWidthPx = 32;

function clampPct(pct: number) {
  return Math.max(0, Math.min(100, pct));
}

export const PendingEventOverlay = observer(function PendingEventOverlay() {
  const content = useTimelineContent();
  const readOnly = useReadOnlyContext();
  const hiddenEventTypes = useHiddenEventTypes();
  const overlayRef = useRef<HTMLDivElement>(null);
  const typeLabelId = useId();
  const { announcerRef, announce } = useLiveAnnouncer();
  // Where an edge sits mid-drag; the model is written once, on pointer-up. As in TimeMarkerOverlay,
  // the ref is what gets committed and the state is what gets drawn.
  const [drag, setDragState] = useState<IDrag | undefined>();
  const dragRef = useRef<IDrag | undefined>();
  // A handle grabbed with Enter, which the arrow keys then move.
  const [grabbed, setGrabbed] = useState<Edge | undefined>();
  const [saveError, setSaveError] = useState<string>();

  const setDrag = (value?: IDrag) => {
    dragRef.current = value;
    setDragState(value);
  };

  const pending = readOnly ? undefined : content.pendingEvent;

  // A handle that unmounts while it holds the pointer, as on Escape mid-drag, never hears the
  // pointerup or lostpointercapture that would end the drag.
  useEffect(() => {
    if (!pending && dragRef.current) setDrag(undefined);
    if (!pending) {
      setGrabbed(undefined);
      setSaveError(undefined);
    }
  }, [pending]);
  const startMs = drag?.edge === "start" ? drag.ms : pending?.startMs;
  const endMs = drag?.edge === "end" ? drag.ms : pending?.endMs;
  const pctOf = (ms?: number) => ms === undefined ? undefined : content.timeToViewPct(DateTime.fromMillis(ms));
  const startPct = pctOf(startMs);
  const endPct = pctOf(endMs);

  // An edge can't cross the other or close the window below the minimum.
  const constrain = (edge: Edge, ms: number) => edge === "start"
    ? Math.min(ms, (endMs ?? ms) - kMinGapMs)
    : Math.max(ms, (startMs ?? ms) + kMinGapMs);

  const msAtClientX = (clientX: number) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return undefined;
    return content.viewPctToTime(clampPct((clientX - rect.left) / rect.width * 100))?.toMillis();
  };
  const dragMs = (current: IDrag, clientX: number) => {
    const ms = msAtClientX(clientX);
    return ms === undefined ? undefined : constrain(current.edge, ms + current.offsetMs);
  };

  const commit = (edge: Edge, ms: number) => {
    if (!pending) return;
    if (edge === "start") content.setPendingEventWindow(ms, pending.endMs);
    else content.setPendingEventWindow(pending.startMs, ms);
  };

  // A committed drag has already cleared itself by the time capture is released.
  const dropDrag = (e: React.PointerEvent) => {
    if (dragRef.current?.pointerId === e.pointerId) setDrag(undefined);
  };

  const handleProps = (edge: Edge, edgeMs?: number, edgePct?: number) => ({
    "aria-label": edge === "start" ? "Event start" : "Event end",
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    "aria-valuenow": Math.round(clampPct(edgePct ?? 0)),
    "aria-valuetext": edgeMs !== undefined ? formatTime(DateTime.fromMillis(edgeMs)) : undefined,
    role: "slider",
    tabIndex: 0,
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0 || dragRef.current || edgeMs === undefined) return;
      const pointerMs = msAtClientX(e.clientX);
      if (pointerMs === undefined) return;
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setDrag({ pointerId: e.pointerId, edge, ms: edgeMs, offsetMs: edgeMs - pointerMs, moved: false });
    },
    onPointerMove: (e: React.PointerEvent) => {
      const current = dragRef.current;
      if (current?.pointerId !== e.pointerId) return;
      const ms = dragMs(current, e.clientX);
      if (ms !== undefined) setDrag({ ...current, ms, moved: true });
    },
    onPointerUp: (e: React.PointerEvent) => {
      const current = dragRef.current;
      if (current?.pointerId !== e.pointerId) return;
      setDrag(undefined);
      if (!current.moved) return;
      // From where the pointer is now, in case the view panned under a handle held still.
      commit(edge, dragMs(current, e.clientX) ?? current.ms);
    },
    onPointerCancel: dropDrag,
    onLostPointerCapture: dropDrag,
    onBlur: () => setGrabbed(undefined),
    // Enter or Space grabs the handle and drops it again; only a grabbed handle moves with the arrow
    // keys, so they otherwise keep their meaning in the tile. Steps are from the edge's own time
    // rather than its clamped position, since a zoom can leave an edge outside the view.
    onKeyDown: (e: React.KeyboardEvent) => {
      const { viewStartMs, viewRangeMs } = content;
      if (edgeMs === undefined || viewStartMs === undefined || viewRangeMs === undefined) return;
      const name = edge === "start" ? "Event start" : "Event end";
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        if (grabbed === edge) {
          setGrabbed(undefined);
          announce(`${name} dropped at ${formatTime(DateTime.fromMillis(edgeMs))}.`);
        } else {
          setGrabbed(edge);
          announce(`${name} grabbed. Use the arrow keys to move it, then Enter to drop it.`);
        }
        return;
      }
      if (grabbed !== edge) return;
      if (e.key === "Escape") {
        // Drops the handle without cancelling the event.
        e.preventDefault();
        e.stopPropagation();
        setGrabbed(undefined);
        announce(`${name} dropped.`);
        return;
      }
      let ms = edgeMs;
      switch (e.key) {
        case "ArrowLeft": case "ArrowDown": ms -= kKeyboardStepFraction * viewRangeMs; break;
        case "ArrowRight": case "ArrowUp": ms += kKeyboardStepFraction * viewRangeMs; break;
        case "PageDown": ms -= kKeyboardLargeStepFraction * viewRangeMs; break;
        case "PageUp": ms += kKeyboardLargeStepFraction * viewRangeMs; break;
        case "Home": ms = viewStartMs; break;
        case "End": ms = viewStartMs + viewRangeMs; break;
        default: return;
      }
      e.preventDefault();
      // Keep the keys the slider uses from also acting on the tile, such as its ArrowUp exit.
      e.stopPropagation();
      commit(edge, constrain(edge, ms));
    }
  });

  const items: ICustomDropdownItem[] = kStudentEventTypes.map(type => ({
    text: type,
    selected: pending?.eventType === type,
    itemIcon: <EventShape colorWord={eventColorWord(type)} />,
    onClick: () => content.setPendingEventType(type)
  }));

  const handleSave = (e: React.MouseEvent<HTMLButtonElement>) => {
    const button = e.currentTarget;
    const hadFocus = button === document.activeElement;
    const container = button.closest<HTMLElement>(".timeline-container");
    const eventType = pending?.eventType;
    if (!content.saveStudentEvent()) {
      const dataSet = content.sharedDataSet?.dataSet;
      const message = dataSet && !hasEventColumns(dataSet) ? kMissingColumnsMessage : kSaveFailedMessage;
      setSaveError(message);
      announce(message);
      return;
    }
    // A type switched off in the Event Key would hide the event just saved.
    if (eventType && hiddenEventTypes.types.includes(eventType)) hiddenEventTypes.toggle(eventType);
    announce(`Saved ${content.selectedEventLabel}.`);
    // Prev and Next are re-enabled by the next render, so wait for it.
    if (hadFocus) requestAnimationFrame(() => focusFirstContentControl(container));
  };

  const showEvent = pending && startPct !== undefined && endPct !== undefined;
  const left = clampPct(startPct ?? 0);
  const width = clampPct(endPct ?? 0) - left;
  const overlayWidthPx = overlayRef.current?.getBoundingClientRect().width ?? 0;
  const narrow = overlayWidthPx > 0 && overlayWidthPx * width / 100 < kHandleWidthPx;

  return (
    <div ref={overlayRef} className="pending-event-overlay">
      {/* Outside the conditional, so the announcement after a save outlives the event. */}
      <div ref={announcerRef} className="visually-hidden" aria-live="polite" />
      {showEvent && (
        <>
          <div className="pending-event-bar">
            <span id={typeLabelId} className="visually-hidden">Event type</span>
            <CustomSelect
              className="pending-event-type"
              dataTestId={kPendingEventTypeTestId}
              ariaLabelledBy={typeLabelId}
              items={items}
              allowNoSelection
              showItemIcons
              title={pending.eventType ? undefined : "Choose event type"}
              titleIcon={<EventShape colorWord={pending.eventType
                ? eventColorWord(pending.eventType) : kDefaultColorWord} />}
            />
            <div className="pending-event-bubble" data-testid="pending-event-bubble" aria-hidden="true">#</div>
            <button type="button" className="save-event-button" disabled={!pending.eventType} onClick={handleSave}>
              Save Event
            </button>
            {saveError && <div className="pending-event-error">{saveError}</div>}
          </div>
          <div
            className={classNames("pending-event-window", getEventColorClass(kDefaultColorWord), { narrow })}
            data-testid="pending-event-window"
            style={{ left: `${left}%`, width: `${width}%` }}
          >
            {(["start", "end"] as const).map(edge => (
              <div
                key={edge}
                className={classNames("pending-event-handle", edge,
                  { dragging: drag?.edge === edge, grabbed: grabbed === edge })}
                {...handleProps(edge, edge === "start" ? startMs : endMs, edge === "start" ? startPct : endPct)}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
});
