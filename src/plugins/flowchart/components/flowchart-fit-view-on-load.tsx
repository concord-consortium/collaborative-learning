import { useEffect, useRef } from "react";
import { FitViewOptions, getRectOfNodes, useNodesInitialized, useReactFlow, useStore } from "reactflow";

// Fitting the view never zooms in past full size, so a small flowchart isn't blown up. Used here
// and by the toolbar's Fit all button.
export const kFlowchartFitViewOptions: FitViewOptions = { maxZoom: 1 };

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
  const { fitView, getNodes } = useReactFlow();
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

    // fitView returns false until React Flow's zoom is ready. React Flow then hands out a new
    // fitView, which runs this effect again.
    done.current = allInView || fitView(kFlowchartFitViewOptions);
  }, [canvasHeight, canvasWidth, fitView, getNodes, shapesMeasured]);

  return null;
};
