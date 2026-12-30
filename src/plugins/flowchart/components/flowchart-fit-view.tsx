import { useCallback, useEffect, useRef } from "react";
import {
  FitViewOptions, getRectOfNodes, useNodesInitialized, useReactFlow, useStore, useStoreApi
} from "reactflow";

// The room left around the shapes when fitting, in the flowchart's own units: enough for a loop on
// an outer shape and a short label past it.
const kFitMargin = 60;

/**
 * Returns a function that fits the view to every shape, never zooming in past full size, so a
 * small flowchart isn't blown up. It returns false until React Flow's zoom is ready. Used here and
 * by the toolbar's Fit all button.
 */
export function useFitFlowchart() {
  const { fitView, getNodes } = useReactFlow();
  const store = useStoreApi();
  return useCallback((options?: FitViewOptions) => {
    const { width, height } = store.getState();
    const bounds = getRectOfNodes(getNodes());
    // fitView pads by a share of the shapes' bounds, so work out the share that leaves kFitMargin.
    const zoomFor = (margin: number) =>
      Math.min(width / (bounds.width + 2 * margin), height / (bounds.height + 2 * margin));
    return fitView({ maxZoom: 1, padding: zoomFor(0) / zoomFor(kFitMargin) - 1, ...options });
  }, [fitView, getNodes, store]);
}

/**
 * Fits the view to the shapes once, when the flowchart first loads, but only if some shape
 * would otherwise start out of view. That happens when a document is opened on a smaller screen,
 * in a narrower tile or a shorter row, or after shapes were dragged off the visible area.
 *
 * When every shape already fits, the view stays at the top left at full size, so a flowchart
 * looks the same each time it is opened.
 *
 * Render it as a child of <ReactFlow>, which provides the hooks below, and only when the
 * flowchart has shapes on load. A flowchart that starts empty has nothing to bring into view.
 */
export const FlowchartFitViewOnLoad = () => {
  const { getNodes } = useReactFlow();
  const fit = useFitFlowchart();
  // True once React Flow has measured every shape, so their sizes are known.
  const shapesMeasured = useNodesInitialized();
  const canvasWidth = useStore(state => state.width);
  const canvasHeight = useStore(state => state.height);
  const done = useRef(false);

  useEffect(() => {
    if (done.current || !shapesMeasured || !canvasWidth || !canvasHeight) return;

    // The view starts at the top left at full size, so a shape is in view when it lies inside
    // the canvas.
    const bounds = getRectOfNodes(getNodes());
    const allInView = bounds.x >= 0 && bounds.y >= 0 &&
      bounds.x + bounds.width <= canvasWidth && bounds.y + bounds.height <= canvasHeight;

    // When the zoom isn't ready, React Flow hands out a new fitView once it is, which runs this
    // effect again.
    done.current = allInView || fit();
  }, [canvasHeight, canvasWidth, fit, getNodes, shapesMeasured]);

  return null;
};

/**
 * Keeps every shape in view in a read-only flowchart, which has no zoom controls, as a read-only
 * sketch does. Fits again whenever the shapes or the canvas change, such as when the author adds
 * or moves a shape. Render it as a child of <ReactFlow>.
 */
export const FlowchartFitViewAlways = () => {
  const fit = useFitFlowchart();
  const shapesMeasured = useNodesInitialized();
  // A new map each time the tile renders, so this fits more often than the shapes change. Fitting
  // again leaves the same view.
  const shapes = useStore(state => state.nodeInternals);
  const canvasWidth = useStore(state => state.width);
  const canvasHeight = useStore(state => state.height);

  useEffect(() => {
    if (!shapesMeasured || !canvasWidth || !canvasHeight) return;
    // No lower limit, as the viewer has no other way to reach shapes spread too far for the
    // toolbar's minimum zoom.
    fit({ minZoom: 0 });
  }, [canvasHeight, canvasWidth, fit, shapes, shapesMeasured]);

  return null;
};
