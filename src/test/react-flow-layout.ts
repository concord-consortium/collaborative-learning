/**
 * React Flow measures a shape when a ResizeObserver reports it, reading the zoom with
 * DOMMatrixReadOnly. jsdom has no DOMMatrixReadOnly, and this ResizeObserver reports as soon as
 * it observes, so shapes are measured right away. Call once at the top of a test file.
 */
export function stubReactFlowMeasuring() {
  (window as any).DOMMatrixReadOnly = class { m22 = 1; };
  (window as any).ResizeObserver = class {
    constructor(private report: (entries: { target: Element }[]) => void) {}
    observe(target: Element) { this.report([{ target }]); }
    unobserve() { /* nothing to stop */ }
    disconnect() { /* nothing to stop */ }
  };
}

/**
 * jsdom has no layout, so give the canvas a size, 400 by 300 unless given, and each shape 120 by 60.
 * React Flow reads sizes from offsetWidth/offsetHeight and the canvas's place on the page from
 * getBoundingClientRect. Call again to change the canvas's size. Undo with `jest.restoreAllMocks()`.
 */
export function mockReactFlowLayout({ width, height } = { width: 400, height: 300 }) {
  const isShape = (el: HTMLElement) => el.classList.contains("react-flow__node");
  jest.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height } as DOMRect);
  jest.spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockImplementation(function(this: HTMLElement) { return isShape(this) ? 120 : width; });
  jest.spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockImplementation(function(this: HTMLElement) { return isShape(this) ? 60 : height; });
}
