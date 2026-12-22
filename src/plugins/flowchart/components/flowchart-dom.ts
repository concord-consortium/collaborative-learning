// These must match the class names in flowchart-tile.scss.
export const kCanvasClass = "flowchart-canvas";
export const kShapeClass = "flowchart-node";
export const kLabelEditorClass = "flowchart-label-editor";

// Shapes only have a tabindex while Tab can reach them.
const kTabbableShapeSelector = `.${kShapeClass}[tabindex='0']`;

export function getCanvas(element?: Element | null) {
  return element?.closest<HTMLElement>(`.${kCanvasClass}`);
}

/** The shape an element is in, if Tab can reach that shape. */
export function getTabbableShape(element?: Element | null) {
  return element?.closest<HTMLElement>(kTabbableShapeSelector);
}

/** All the shapes in a container that Tab can reach, in Tab order. */
export function getTabbableShapes(container?: Element | null) {
  return Array.from(container?.querySelectorAll<HTMLElement>(kTabbableShapeSelector) ?? []);
}

export function isInShape(element?: Element | null) {
  return !!element?.closest(`.${kShapeClass}`);
}

export function isInLabelEditor(element?: Element | null) {
  return !!element?.closest(`.${kLabelEditorClass}`);
}

/** The id of the shape an element is in, which React Flow keeps on its own wrapper around the shape. */
export function getShapeId(element: Element) {
  return element.closest(".react-flow__node")?.getAttribute("data-id");
}
