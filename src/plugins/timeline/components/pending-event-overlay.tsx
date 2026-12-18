import classNames from "classnames";
import { DateTime } from "luxon";
import { observer } from "mobx-react-lite";
import React, { useId, useRef, useState } from "react";
import { CustomSelect, ICustomDropdownItem } from "../../../clue/components/custom-select";
import { useReadOnlyContext } from "../../../components/document/read-only-context";
import { useLiveAnnouncer } from "../../../hooks/use-live-announcer";
import { useStores } from "../../../hooks/use-stores";
import { useTimelineContent } from "../hooks/use-timeline-content";
import { getEventColorClass, kDefaultColorWord, kStudentEventTypes } from "../timeline-types";
import { formatTime } from "./describe-view";
import { EventShape } from "./event-shape";
import { focusFirstContentControl } from "./timeline-content-controls";

import "./pending-event-overlay.scss";

/** The toolbar hands keyboard focus to this picker's header. */
export const kPendingEventTypeTestId = "pending-event-type";

// A keyboard nudge of an edge, as a fraction of the visible view.
const kKeyboardStepFraction = 0.02;
const kMinGapMs = 1000;

type Edge = "start" | "end";
interface IDrag { pointerId: number, edge: Edge, ms: number }

function clampPct(pct: number) {
  return Math.max(0, Math.min(100, pct));
}

export const PendingEventOverlay = observer(function PendingEventOverlay() {
  const content = useTimelineContent();
  const readOnly = useReadOnlyContext();
  const { user } = useStores();
  const overlayRef = useRef<HTMLDivElement>(null);
  const typeLabelId = useId();
  const { announcerRef, announce } = useLiveAnnouncer();
  // Where an edge sits mid-drag; the model is written once, on pointer-up. As in TimeMarkerOverlay,
  // the ref is what gets committed and the state is what gets drawn.
  const [drag, setDragState] = useState<IDrag | undefined>();
  const dragRef = useRef<IDrag | undefined>();

  const setDrag = (value?: IDrag) => {
    dragRef.current = value;
    setDragState(value);
  };

  const pending = readOnly ? undefined : content.pendingEvent;
  const startMs = drag?.edge === "start" ? drag.ms : pending?.startMs;
  const endMs = drag?.edge === "end" ? drag.ms : pending?.endMs;
  const pctOf = (ms?: number) => ms === undefined ? undefined : content.timeToViewPct(DateTime.fromMillis(ms));
  const startPct = pctOf(startMs);
  const endPct = pctOf(endMs);

  // An edge can neither cross the other nor leave the view.
  const constrain = (edge: Edge, ms: number) => edge === "start"
    ? Math.min(ms, (endMs ?? ms) - kMinGapMs)
    : Math.max(ms, (startMs ?? ms) + kMinGapMs);

  const msAtClientX = (clientX: number) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return undefined;
    return content.viewPctToTime(clampPct((clientX - rect.left) / rect.width * 100))?.toMillis();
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
      e.stopPropagation();
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setDrag({ pointerId: e.pointerId, edge, ms: edgeMs });
    },
    onPointerMove: (e: React.PointerEvent) => {
      const current = dragRef.current;
      if (current?.pointerId !== e.pointerId) return;
      const ms = msAtClientX(e.clientX);
      if (ms !== undefined) setDrag({ ...current, ms: constrain(edge, ms) });
    },
    onPointerUp: (e: React.PointerEvent) => {
      const current = dragRef.current;
      if (current?.pointerId !== e.pointerId) return;
      setDrag(undefined);
      commit(edge, current.ms);
    },
    onPointerCancel: dropDrag,
    onLostPointerCapture: dropDrag,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (edgePct === undefined) return;
      let pct = edgePct;
      switch (e.key) {
        case "ArrowLeft": case "ArrowDown": pct -= kKeyboardStepFraction * 100; break;
        case "ArrowRight": case "ArrowUp": pct += kKeyboardStepFraction * 100; break;
        default: return;
      }
      e.preventDefault();
      // Keep the keys the slider uses from also acting on the tile, such as its ArrowUp exit.
      e.stopPropagation();
      const ms = content.viewPctToTime(clampPct(pct))?.toMillis();
      if (ms !== undefined) commit(edge, constrain(edge, ms));
    }
  });

  const items: ICustomDropdownItem[] = kStudentEventTypes.map(type => ({
    text: type,
    selected: pending?.eventType === type,
    itemIcon: <EventShape colorWord={content.colorWordForType(type)} />,
    onClick: () => content.setPendingEventType(type)
  }));

  const handleSave = (e: React.MouseEvent<HTMLButtonElement>) => {
    const button = e.currentTarget;
    const hadFocus = button === document.activeElement;
    content.saveStudentEvent(user.id);
    announce(`Saved ${content.selectedEventLabel}.`);
    // The button goes with the pending event, taking focus with it.
    if (hadFocus) focusFirstContentControl(button);
  };

  const showEvent = pending && startPct !== undefined && endPct !== undefined;
  const left = clampPct(startPct ?? 0);
  const width = clampPct(endPct ?? 0) - left;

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
              showItemChecks={!!pending.eventType}
              title={pending.eventType ? undefined : "Choose event type"}
              titleIcon={<EventShape colorWord={pending.eventType
                ? content.colorWordForType(pending.eventType) : kDefaultColorWord} />}
            />
            <div className="pending-event-bubble" data-testid="pending-event-bubble">#</div>
            <button type="button" className="save-event-button" disabled={!pending.eventType} onClick={handleSave}>
              Save Event
            </button>
          </div>
          <div
            className={classNames("pending-event-window", getEventColorClass(kDefaultColorWord))}
            data-testid="pending-event-window"
            style={{ left: `${left}%`, width: `${width}%` }}
          >
            <div className={classNames("pending-event-handle", "start", { dragging: drag?.edge === "start" })}
                 {...handleProps("start", startMs, startPct)} />
            <div className={classNames("pending-event-handle", "end", { dragging: drag?.edge === "end" })}
                 {...handleProps("end", endMs, endPct)} />
          </div>
        </>
      )}
    </div>
  );
});
