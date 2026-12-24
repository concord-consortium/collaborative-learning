// These must match the class names in flowchart-tile.scss.
export const kCanvasClass = "flowchart-canvas";
export const kShapeClass = "flowchart-node";
export const kPointClass = "flowchart-point";
export const kWireClass = "flowchart-wire";
export const kWireLabelClass = "flowchart-wire-label";
export const kLabelEditorClass = "flowchart-label-editor";

// These only have a tabindex of 0 while Tab can reach them.
const kTabbableShapeSelector = `.${kShapeClass}[tabindex='0']`;
const kTabbablePointSelector = `.${kPointClass}[tabindex='0']`;
const kTabbableWireSelector = `.${kWireClass}[tabindex='0']`;

export function getCanvas(element?: Element | null) {
  return element?.closest<HTMLElement>(`.${kCanvasClass}`);
}

/** The shape an element is in, if Tab can reach that shape. */
export function getTabbableShape(element?: Element | null) {
  return element?.closest<HTMLElement>(kTabbableShapeSelector);
}

/** The wire an element is in or labels, if Tab can reach that wire. Labels are drawn outside their wires. */
export function getTabbableWire(element?: Element | null) {
  const wireId = element && getWireId(element);
  return wireId
    ? getCanvas(element)?.querySelector<SVGElement>(`${kTabbableWireSelector}[data-wireid="${wireId}"]`)
    : undefined;
}

/** All the shapes in a container that Tab can reach, in Tab order. */
export function getTabbableShapes(container?: Element | null) {
  return Array.from(container?.querySelectorAll<HTMLElement>(kTabbableShapeSelector) ?? []);
}

/**
 * Everything in a container that Tab can reach, in Tab order: each shape followed by the wires that
 * leave it, or the shapes' points while a wire tool is in use. (In the page, wires come before shapes.)
 */
export function getTabStops(container?: Element | null): (HTMLElement | SVGElement)[] {
  if (!container) return [];
  const points = container.querySelectorAll<HTMLElement>(kTabbablePointSelector);
  if (points.length) return Array.from(points);
  return getTabbableShapes(container).flatMap(shape => {
    const wires = container.querySelectorAll<SVGElement>(
      `${kTabbableWireSelector}[data-source="${getShapeId(shape)}"]`
    );
    return [shape, ...Array.from(wires)];
  });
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

/** The id of the wire an element is in or labels. */
export function getWireId(element: Element) {
  return element.closest<HTMLElement | SVGElement>(`.${kWireClass}, .${kWireLabelClass}`)?.dataset.wireid;
}
