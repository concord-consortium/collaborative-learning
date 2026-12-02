import React, { useCallback, useEffect, useMemo, useRef } from "react";
import classNames from "classnames";
import { observer } from "mobx-react-lite";
import { ScaleLinear } from "d3";

import { kSmallAnnotationNodeRadius } from "../../../components/annotations/annotation-utilities";
import { BasicEditableTileTitle } from "../../../components/tiles/basic-editable-tile-title";
import { ITileApi } from "../../../components/tiles/tile-api";
import { ITileProps } from "../../../components/tiles/tile-component";
import { useClueAccessibility } from "../../../hooks/use-clue-accessibility";
import { useSettingFromStores, useUIStore } from "../../../hooks/use-stores";
import { OffsetModel } from "../../../models/annotations/clue-object";
import { ITileExportOptions } from "../../../models/tiles/tile-content-info";
import { getEditableTitleElement, getVisibleFocusables } from "../../../utilities/dom-utils";
import { HotKeys } from "../../../utilities/hot-keys";
import { annotationButtonRadiusAddend, Point } from "../graph-types";
import {
  GraphSettingsContext, IGraphSettings, IGraphSettingsFromStores, kDefaultGraphSettings
} from "../hooks/use-graph-settings-context";
import { useInitGraphLayout } from "../hooks/use-init-graph-layout";
import { isNumericAxisModel } from "../imports/components/axis/models/axis-model";
import { InstanceIdContext, useNextInstanceId } from "../imports/hooks/use-instance-id-context";
import { IGraphModel } from "../models/graph-model";
import { decipherDotId } from "../utilities/graph-utils";
import { GraphComponent } from "./graph-component";

import "./graph-toolbar-registration";

import "./graph-wrapper-component.scss";

/**
 * Focuses an entry tab stop inside the graph content area, using the trap's
 * own visibility filter so the choice matches what tab-within-content sees:
 *  - Forward: the first visible focusable (the X-axis label in DOM order).
 *  - Reverse: the last visible focusable (currently the Y-axis maximum bound
 *    control, since the `.graph-content-area` wrapper brings min/max into the
 *    content slot after the axis labels and dots-group in DOM order).
 *
 * Without this override, the trap's default `pickSlotEntryTarget` would
 * always return the first element with `tabindex="0"` regardless of
 * direction, so Shift+Tab into content would land on X-label and skip every
 * focusable after it.
 *
 * @returns True when focus landed somewhere inside content.
 */
function focusContentEntry(contentElement: HTMLElement | null, reverse: boolean): boolean {
  if (!contentElement) return false;
  const focusables = getVisibleFocusables(contentElement);
  const target = reverse ? focusables[focusables.length - 1] : focusables[0];
  if (!target) return false;
  (target as HTMLElement).focus();
  // The dots-group surrogate's focus handler (useGraphDotsKeyboard) re-focuses
  // a child .graph-dot on group focus, so accept any descendant as a
  // successful landing on the dots-group.
  const active = document.activeElement;
  return active === target || (active != null && target.contains(active));
}

export const GraphWrapperComponent: React.FC<ITileProps> = observer(function(props) {
  const {
    model, readOnly, tileElt, onRegisterTileApi, onUnregisterTileApi, onRequestRowHeight
  } = props;
  const instanceId = useNextInstanceId("graph");
  const ui = useUIStore();
  const graphSettingsFromStores = useSettingFromStores("graph") as IGraphSettingsFromStores;
  const graphSettings: IGraphSettings = { ...kDefaultGraphSettings, ...graphSettingsFromStores };
  const content = model.content as IGraphModel;
  const hotKeys = useRef(new HotKeys());

  // Content and palette elements are queried lazily from `tileElt`. Both live
  // deep inside GraphComponent → Graph (the plot area) / GraphComponent → Graph
  // → MultiLegend (the legend container); querying via `tileElt` avoids threading
  // a ref through three layers. The trap controller calls these getters on
  // every cycle, so they pick up DOM that mounts after the wrapper renders.
  //
  // Content points at `.graph-content-area` (a `display: contents` wrapper
  // around the SVG plus the absolutely-positioned axis min/max border-boxes)
  // rather than `.graph-plot`, because `.graph-plot` also contains the
  // `.multi-legend` palette. The trap resolves a focused element's slot by
  // DOM containment walking `cycleOrder` (title → … → content → palette → …);
  // if content matched the palette's container, legend controls would all be
  // attributed to content. Scoping content to `.graph-content-area` keeps the
  // boundary correct while including the min/max bound controls.
  const getContentElement = useCallback(() => {
    return tileElt?.querySelector<HTMLElement>(".graph-content-area") ?? undefined;
  }, [tileElt]);
  const getPaletteElement = useCallback(() => {
    return tileElt?.querySelector<HTMLElement>(".multi-legend") ?? undefined;
  }, [tileElt]);

  const layout = useInitGraphLayout(content);
  const xAttrType = content.config.attributeType("x");
  const yAttrType = content.config.attributeType("y");

  // This is used for locating Sparrow endpoints.
  const getDotCenter = useCallback((dotId: string) => {
    // FIXME Currently, getScreenX and getScreenY only handle numeric axes, so just bail if they are a different type.
    if (xAttrType !== "numeric" || yAttrType !== "numeric") return;
    const idParts = decipherDotId(dotId);
    if (!idParts) return;
    const { caseId, xAttributeId, yAttributeId } = idParts;
    if (caseId && xAttributeId && yAttributeId) {
      const layer = content.layerForAttributeId(xAttributeId);
      if (!layer) return;
      const plotNum = layer.config.plotNumberForAttributeID(yAttributeId);
      if (plotNum === undefined) return;

      // We don't use these values directly, but without referencing them the app
      // doesn't realize that changes in the axis scales require redrawing the annotations.
      const xAxis = content.getAxis("bottom");
      const yAxis = content.getAxis("left");
      // eslint-disable-next-line unused-imports/no-unused-vars
      const domains = [isNumericAxisModel(xAxis) && xAxis.domain, isNumericAxisModel(yAxis) && yAxis.domain];

      const xValue = layer.config.dataset?.getNumeric(caseId, xAttributeId);
      const yValue = layer.config.dataset?.getNumeric(caseId, yAttributeId);
      const x = xValue !== undefined
        ? layout.getAxisMultiScale("bottom").getScreenCoordinate({ cell: 0, data: xValue }) : NaN;
      const y = yValue !== undefined
        ? layout.getAxisMultiScale("left").getScreenCoordinate({ cell: 0, data: yValue }) : NaN;

      if (!isFinite(x) || !isFinite(y)) return;
      return { x, y };
    }
  }, [xAttrType, yAttrType, content, layout]);

  const getPositionFromAdornment = useCallback((type: string, objectId: string) => {
    // Ask each adornment in turn if it knows how to handle this object.
    for (const adorn of content.adornments) {
      const pos = adorn.getAnnotatableObjectPosition(type, objectId);
      if (pos) return pos;
    }
  }, [content.adornments]);

  const handleDelete = useCallback(() => {
    content.clearSelectedAdornmentInstances();
    content.clearSelectedCellValues();
  }, [content]);

  const getScaledPosition = useCallback((pos: Point) => {
    const xScale = layout.getAxisScale('bottom') as ScaleLinear<number, number>;
    const yScale = layout.getAxisScale('left') as ScaleLinear<number, number>;
    return { x: xScale(pos.x), y: yScale(pos.y) };
  }, [layout]);

  // The plot area starts below the top axis as well as to the right of the left axis, and annotations
  // are positioned against the whole tile, so both terms have to be added back. Leaving out the
  // vertical one puts a target further from its dot than the dot's radius, where nothing can hit it.
  const getTileCoordinates = useCallback((pos: Point) => {
    const plot = layout.getComputedBounds("plot");
    return { x: pos.x + plot.left, y: pos.y + plot.top };
  }, [layout]);

  const boundingBoxForPoint = useCallback((pos: Point) => {
    const halfSide = content.getPointRadius("hover-drag");
    const { x, y } = getTileCoordinates(pos);
    return {
      top: y - halfSide,
      left: x - halfSide,
      height: 2 * halfSide,
      width: 2 * halfSide
    };
  }, [content, getTileCoordinates]);

  // One-time setup
  useEffect(() => {
    if (!readOnly) {
      hotKeys.current.register({
        "delete": handleDelete,
        "backspace": handleDelete
      });
    }
  }, [handleDelete, readOnly]);

  const tileAdditionalApi = useMemo<Partial<ITileApi>>(() => ({
    exportContentAsTileJson: (options?: ITileExportOptions) => {
      return content.exportJson(options);
    },
    getObjectBoundingBox: (objectId: string, objectType?: string) => {
      let coords;
      const annotationLocationCache = content.annotationLocationCaches.get(instanceId);
      const annotationSizesCache = content.annotationSizesCaches.get(instanceId);
      if (objectType === "dot") {
        coords = getDotCenter(objectId);
      // Check location cache
      } else if (annotationLocationCache && annotationSizesCache && annotationLocationCache.has(objectId)){
        const location = annotationLocationCache.get(objectId);
        if (location) {
          const size = annotationSizesCache.get(objectId);
          if (size) { // This is a rectangle of defined width & height
            const { x, y } = getTileCoordinates(location);
            return { left: x, top: y, ...size };
          }
          return boundingBoxForPoint(location);
        }
      } else {
        // Maybe one of our adornments knows about this object
        const pos = objectType && getPositionFromAdornment(objectType, objectId);
        coords = pos && getScaledPosition(pos);
      }
      if (coords) {
        return boundingBoxForPoint(coords);
      }
    },
    getObjectButtonSVG: ({ classes, handleClick, objectId, objectType }) => {
      let coords;
      const annotationLocationCache = content.annotationLocationCaches.get(instanceId);
      if (objectType === "dot") {
        // Native graph object
        coords = getDotCenter(objectId);
      } else if (content.annotationSizesCaches.get(instanceId)?.has(objectId)) {
        // Adornment object with rectangle shape; do not return SVG
        return undefined;
      } else if (annotationLocationCache?.has(objectId)) {
        // Adornment object with dot shape
        coords = annotationLocationCache.get(objectId);
      } else if (objectType) {
        const pos = getPositionFromAdornment(objectType, objectId);
        coords = pos && getScaledPosition(pos);
      }
      if (!coords) return;
      const { x: cx, y: cy } = getTileCoordinates(coords);
      const radius = content.getPointRadius("hover-drag") + annotationButtonRadiusAddend;

      // Return a circle at the center point
      return (
        <circle
          className={classes}
          cx={cx}
          cy={cy}
          onClick={handleClick}
          r={radius}
        />
      );
    },
    getObjectDefaultOffsets: (objectId: string, objectType?: string) => {
      const offsets = OffsetModel.create({});
      offsets.setDy(-kSmallAnnotationNodeRadius);
      return offsets;
    },
    getObjectNodeRadii: (objectId: string, objectType?: string) => {
      return {
        centerRadius: kSmallAnnotationNodeRadius / 2,
        highlightRadius: kSmallAnnotationNodeRadius
      };
    }
  }), [content, instanceId, getDotCenter, getPositionFromAdornment, boundingBoxForPoint,
       getScaledPosition, getTileCoordinates]);

  // Editable tiles register the tile API (including focus-trap getFocusableElements)
  // through useClueAccessibility. Read-only tiles use `type: "region"`, which does
  // not register a tile API — so we register `tileAdditionalApi` directly below for
  // read-only graphs so annotation lookup and export still work.
  useClueAccessibility(readOnly ? { type: "region" } : {
    type: "tile",
    focusTrap: {
      tileType: "graph",
      onRegisterTileApi,
      onUnregisterTileApi,
      getTitleElement: () => getEditableTitleElement(tileElt ?? undefined),
      getContentElement,
      getPaletteElement,
      focusContent: ({ entryMode }) => focusContentEntry(getContentElement() ?? null, entryMode === "reverse"),
      additionalApi: tileAdditionalApi,
      // The graph's CLUE-legend palette has many heterogeneous native controls
      // (unlink button, dataset-name edit pencil, color picker, attribute menu
      // triggers, add-series button) and users expect Tab to step through them
      // individually rather than treating the whole legend as one tab stop.
      // Opt palette into the trap's within-slot Tab routing.
      tabWithinSlots: ["topbar", "content", "palette"],
      // While an inline axis-label editor (InputTextbox) is focused, Escape
      // should cancel the edit and return focus to the trigger — not exit the
      // trap. Returning "handled" tells the trap not to exit and not to
      // stopPropagation, so the InputTextbox's React onKeyDown sees the same
      // Escape during the bubble phase and performs the cancel.
      escapeHandlers: {
        content: () => {
          const active = document.activeElement;
          if (active instanceof HTMLElement && active.classList.contains("input-textbox")) {
            return "handled";
          }
          return "exit";
        },
      },
    },
  });


  // Read-only path: register the annotation/export API directly (the region branch of
  // useClueAccessibility above doesn't touch tile API at all). Mirrors drawing-tile.tsx.
  // Re-register when tileAdditionalApi changes — its closures depend on axis attribute
  // types (xAttrType / yAttrType), which start undefined and become "numeric" once data
  // is linked. A mount-only registration would freeze the no-data closures and break
  // annotation buttons / object lookup once the read-only view becomes data-linked.
  useEffect(() => {
    if (readOnly) {
      onRegisterTileApi?.(tileAdditionalApi);
      return () => onUnregisterTileApi?.();
    }
  }, [readOnly, tileAdditionalApi, onRegisterTileApi, onUnregisterTileApi]);

  // Capture Delete / Backspace on the .tool-tile container. The focus trap
  // requires the wrapper div not to be its own tab stop, so we attach the
  // listener to the .tool-tile element (the focus-trap root) and gate it on
  // selected + editable.
  useEffect(() => {
    if (!tileElt || readOnly) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!ui.isSelectedTile(model)) return;
      // HotKeys.dispatch is typed for React.KeyboardEvent but only reads modifier-key
      // flags, `keyCode`, and the preventDefault/stopPropagation methods — all present
      // on the native KeyboardEvent. Cast through unknown to satisfy the signature.
      hotKeys.current.dispatch(e as unknown as React.KeyboardEvent);
    };
    tileElt.addEventListener("keydown", handleKeyDown);
    return () => tileElt.removeEventListener("keydown", handleKeyDown);
  }, [tileElt, readOnly, ui, model]);

  useEffect(function cleanup() {
    return () => {
      layout.cleanup();
    };
  }, [layout]);

  const wrapperClasses = classNames("tile-content", "graph-wrapper", {
    hovered: props.hovered,
    "read-only": readOnly,
    selected: ui.isSelectedTile(model),
  });

  return (
    <InstanceIdContext.Provider value={instanceId}>
      <GraphSettingsContext.Provider value={graphSettings}>
        <div className={wrapperClasses}>
          <BasicEditableTileTitle />
          <GraphComponent
            layout={layout}
            tile={model}
            tileElt={tileElt}
            onRequestRowHeight={onRequestRowHeight}
            readOnly={readOnly}
          />
          {/* Aria-live region for dot-selection announcements. Walked up to by
              useGraphDotsKeyboard via the `data-graph-announcer` marker. */}
          <div
            aria-live="polite"
            className="visually-hidden"
            data-graph-announcer=""
          />
        </div>
      </GraphSettingsContext.Provider>
    </InstanceIdContext.Provider>
  );
});
