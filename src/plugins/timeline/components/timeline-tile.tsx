import { observer } from "mobx-react";
import React, { useEffect, useLayoutEffect, useRef } from "react";
import { useResizeDetector } from "react-resize-detector";
import ScrollArrowIcon from "../../../assets/scroll-arrow-small-icon.svg";
import { useContainerContext } from "../../../components/document/container-context";
import { BasicEditableTileTitle } from "../../../components/tiles/basic-editable-tile-title";
import { ITileProps } from "../../../components/tiles/tile-component";
import { TileToolbar } from "../../../components/toolbar/tile-toolbar";
import { ClueTileAccessibilityBridge } from "../../../hooks/use-clue-accessibility";
import { useLiveAnnouncer } from "../../../hooks/use-live-announcer";
import { useStores } from "../../../hooks/use-stores";
import { userSelectTile } from "../../../models/stores/ui";
import { getEditableTitleElement } from "../../../utilities/dom-utils";
import { hasSelectionModifier } from "../../../utilities/event-utils";
import { useTimelineContent } from "../hooks/use-timeline-content";
import { describeEventSelected } from "./describe-view";
import { HiddenEventTypesContext, usePaneHiddenEventTypes } from "./hidden-event-types-context";
import { Timeline } from "./timeline";
import { getContentControls } from "./timeline-content-controls";
import { TimelineInfoButton } from "./timeline-info-button";
import { TimelineKey } from "./timeline-key";
import { kTimelineKeyBottomMargin } from "../timeline-types";
import "../timeline-toolbar";
import "./timeline-tile.scss";

// A selected or focused tile has a 1px border above and below, on both its frame and its content.
const kTileBordersHeight = 4;

// The design zero-pads; Luxon's locale short date doesn't.
const kRunDateFormat = "MM/dd/yyyy";

export const TimelineComponent: React.FC<ITileProps> = observer(function TimelineComponent({
  model, readOnly, tileElt, onRegisterTileApi, onUnregisterTileApi, onRequestRowHeight
}) {
  const content = useTimelineContent();

  // A read-only pane's toggles never reach the document; see hidden-event-types-context for why the
  // hidden set is per pane and when a reader's set diverges from the document's.
  const hiddenEventTypes = usePaneHiddenEventTypes(content, readOnly);

  const timelineContainerRef = useRef<HTMLDivElement>(null);
  const refocusContentRef = useRef(false);
  const { ui } = useStores();
  const container = useContainerContext().model;

  // Prev or Next disables itself on reaching the first or last event, and a disabled button drops
  // focus out of the tile. Move it to the first control still enabled once the render has applied.
  useLayoutEffect(() => {
    if (!refocusContentRef.current) return;
    refocusContentRef.current = false;
    getContentControls(timelineContainerRef.current)[0]?.focus();
  });

  // Placement and event-creation modes outlive the toolbar that armed them: deselecting the tile
  // takes the button away but leaves the flag set, so a later click on the plot would place a
  // marker or start an event instead of zooming.
  // Only the editable pane decides this. Selection is by tile id, so every pane showing the
  // document agrees on it -- one owner keeps them from racing over a flag they all share.
  const isSelected = ui.isSelectedTile(model);
  useEffect(() => {
    if (readOnly || isSelected) return;
    if (content.isPlacingMarker) content.stopPlacingMarker();
    if (content.isCreatingEvent) content.cancelEventCreation();
  }, [content, content.isPlacingMarker, content.isCreatingEvent, isSelected, readOnly]);

  const { announcerRef, announce } = useLiveAnnouncer();
  const handleSelectEvent = (e: React.MouseEvent<HTMLButtonElement>, direction: "prev" | "next") => {
    const hadFocus = e.currentTarget === document.activeElement;
    // Moving to another event drops an unsaved one, as Escape does.
    const wasCreating = content.isCreatingEvent;
    if (direction === "prev") {
      content.selectPrevEvent(hiddenEventTypes.types);
    } else {
      content.selectNextEvent(hiddenEventTypes.types);
    }
    announce(describeEventSelected(content, wasCreating));
    const staysEnabled = direction === "prev"
      ? content.canSelectPrev(hiddenEventTypes.types) : content.canSelectNext(hiddenEventTypes.types);
    if (hadFocus && !staysEnabled) refocusContentRef.current = true;
  };

  // End the tile just under the Event Key, which wraps to a second row in a narrow tile. Safe from
  // feedback: where the Key ends depends on the tile's width, not its height. Read-only panes don't
  // ask, as in the Wave Runner: they share the row model with the editable one at another width.
  const { height: containerHeight } = useResizeDetector({ targetRef: timelineContainerRef });
  useEffect(() => {
    const tileContent = timelineContainerRef.current?.closest<HTMLElement>(".timeline-tile");
    const key = tileContent?.querySelector(".timeline-key");
    if (readOnly || !tileContent || !key || !containerHeight) return;
    // Bounding rects are in screen pixels, which a four-up cell's CSS scale shrinks; the row height
    // is in layout pixels.
    const contentRect = tileContent.getBoundingClientRect();
    const scale = tileContent.offsetHeight ? contentRect.height / tileContent.offsetHeight : 1;
    // From inside the borders, which come and go with selection and focus: room is kept for all four.
    const keyBottom = (key.getBoundingClientRect().bottom - contentRect.top) / scale - tileContent.clientTop
      + tileContent.scrollTop;
    onRequestRowHeight(model.id, Math.ceil(keyBottom) + kTimelineKeyBottomMargin + kTileBordersHeight);
  }, [containerHeight, model.id, onRequestRowHeight, readOnly]);

  // Select the tile as TileComponent would, except that a modifier-click on the graph (Shift-click
  // zooms out) keeps this the only selected tile rather than toggling it out of the selection.
  // Listens for pointerdown because the Full Timeline and the scrollbar cancel it, which suppresses
  // the mousedown that would follow.
  useEffect(() => {
    if (!tileElt) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      // The drag handle selects the tile itself, on click.
      if (target?.closest(".tool-tile-drag-handle-wrapper")) return;
      const onPlot = !!target?.closest(".timeline-plot");
      userSelectTile(ui, model, { readOnly, append: !onPlot && hasSelectionModifier(e), container });
    };
    const options = { capture: true, passive: true };
    tileElt.addEventListener("pointerdown", handlePointerDown, options);
    return () => tileElt.removeEventListener("pointerdown", handlePointerDown, options);
  }, [container, model, readOnly, tileElt, ui]);

  return (
    <HiddenEventTypesContext.Provider value={hiddenEventTypes}>
    <div className="tile-content timeline-tile">
      <BasicEditableTileTitle>
        <TimelineInfoButton />
      </BasicEditableTileTitle>
      <TileToolbar tileType="timeline" readOnly={!!readOnly} tileElement={tileElt} />
      <div className="metadata-display">
        <div>{content.sharedSeismogram?.station?.label ?? ""}</div>
        <div>{content.dataStartTime?.toUTC().toFormat(kRunDateFormat) ?? ""}</div>
        <div>{content.dataEndTime?.toUTC().toFormat(kRunDateFormat) ?? ""}</div>
      </div>
      <div className="timeline-container" ref={timelineContainerRef}>
        <div className="event-row">
          {/* A read-only copy shares this model, so it must not drop the editable pane's unsaved event. */}
          <button
            className="timeline-button prev-button"
            disabled={!content.canSelectPrev(hiddenEventTypes.types) || (readOnly && content.isCreatingEvent)}
            onClick={e => handleSelectEvent(e, "prev")}
          >
            <ScrollArrowIcon /><span>Prev</span>
          </button>
          <div className="event-label">{content.eventPositionLabel}</div>
          <button
            className="timeline-button next-button"
            disabled={!content.canSelectNext(hiddenEventTypes.types) || (readOnly && content.isCreatingEvent)}
            onClick={e => handleSelectEvent(e, "next")}
          >
            <span>Next</span><ScrollArrowIcon style={{ transform: "rotate(180deg)" }} />
          </button>
        </div>
        <Timeline />
        <TimelineKey />
      </div>
      {!readOnly && (
        <ClueTileAccessibilityBridge
          tileType="timeline"
          onRegisterTileApi={onRegisterTileApi}
          onUnregisterTileApi={onUnregisterTileApi}
          getTitleElement={() => getEditableTitleElement(tileElt)}
          getTopbarElement={() => tileElt?.querySelector<HTMLElement>(".timeline-info-button") ?? undefined}
          getContentElement={() => {
            // The focus trap skips a slot with no element but stalls on one with nothing focusable,
            // so report the container only while it has a control to visit.
            const el = timelineContainerRef.current;
            return getContentControls(el).length > 0 ? el ?? undefined : undefined;
          }}
          focusContent={({ entryMode }) => {
            // Left to itself, the trap enters at the thumb, its only tabindex="0" element, past Prev
            // and Next.
            const controls = getContentControls(timelineContainerRef.current);
            const target = entryMode === "reverse" ? controls[controls.length - 1] : controls[0];
            target?.focus();
            return !!target && document.activeElement === target;
          }}
        />
      )}
      <div ref={announcerRef} className="visually-hidden" aria-live="polite" />
    </div>
    </HiddenEventTypesContext.Provider>
  );
});
TimelineComponent.displayName = "TimelineComponent";
