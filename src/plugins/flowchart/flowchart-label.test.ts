import {
  kFlowchartLabelLineHeight, kFlowchartLabelPadding, kFlowchartMaxWrapWidth, labelBox, layoutLabel, normalizeLabel,
  wrapLabel
} from "./flowchart-label";
import { kFlowchartMinSize } from "./flowchart-types";

// Every character is 10 pixels wide, so widths are easy to work out.
const measure = (text: string) => text.length * 10;

describe("flowchart labels", () => {
  it("tidies spaces in each line and blank lines at the ends, keeping line breaks", () => {
    expect(normalizeLabel("\n  Is   x\t\n\n > 5?\t\n\n")).toBe("Is x\n\n> 5?");
    expect(normalizeLabel(" \n \n")).toBe("");
    expect(normalizeLabel("Is\tx  > 5?")).toBe("Is x > 5?");
  });

  describe("wrapLabel", () => {
    it("has no lines for an empty label, and a line for each line of a blank one", () => {
      expect(wrapLabel("", 100, measure)).toEqual([]);
      // While typing, so the text box has room for each line the cursor can be on.
      expect(wrapLabel(" \n ", 100, measure)).toEqual([" ", " "]);
    });

    it("keeps runs of spaces as typed, so the text box is sized for what it holds", () => {
      expect(wrapLabel("  Is   x", 1000, measure)).toEqual(["  Is   x"]);
      expect(wrapLabel("aaaa    bbbb", 50, measure)).toEqual(["aaaa   ", "bbbb"]);
    });

    it("starts a new line at each line break, keeping blank lines", () => {
      expect(wrapLabel("Start\n\nhere now", 1000, measure)).toEqual(["Start", "", "here now"]);
      // A line break just typed at the end counts, so the text box has room for the cursor.
      expect(wrapLabel("Start\n", 1000, measure)).toEqual(["Start", ""]);
    });

    it("breaks between words so that no line is wider than the width", () => {
      expect(wrapLabel("one two three four", 90, measure)).toEqual(["one two", "three", "four"]);
      // A line exactly as wide as the width fits.
      expect(wrapLabel("one two", 70, measure)).toEqual(["one two"]);
    });

    it("gives a word too long to fit a line of its own", () => {
      expect(wrapLabel("a extraordinarily b", 50, measure)).toEqual(["a", "extraordinarily", "b"]);
    });
  });

  describe("layoutLabel", () => {
    it("leaves a shape with no label at its minimum size", () => {
      expect(layoutLabel("rectangle", "", measure))
        .toEqual({ lines: [], size: kFlowchartMinSize.rectangle });
      expect(layoutLabel("diamond", "  ", measure).size).toEqual(kFlowchartMinSize.diamond);
    });

    it("keeps a rectangle at its minimum size for a short label", () => {
      expect(layoutLabel("rectangle", "Start", measure).size).toEqual(kFlowchartMinSize.rectangle);
    });

    it("widens a rectangle to fit one line, then wraps at the maximum width and grows taller", () => {
      // 15 characters = 150px of text, plus padding on both sides.
      expect(layoutLabel("rectangle", "Read the sensor", measure).size)
        .toEqual({ width: 150 + 2 * kFlowchartLabelPadding, height: kFlowchartMinSize.rectangle.height });

      const { lines, size } = layoutLabel("rectangle", "Read the sensor value from pin seven", measure);
      expect(lines.length).toBeGreaterThan(1);
      expect(size.width).toBeLessThanOrEqual(kFlowchartMaxWrapWidth);
      expect(size.height).toBe(
        Math.max(kFlowchartMinSize.rectangle.height,
          lines.length * kFlowchartLabelLineHeight + 2 * kFlowchartLabelPadding));
    });

    it("makes a diamond twice the size of the label's box, and wraps sooner", () => {
      const { lines, size } = layoutLabel("diamond", "Is it done", measure);
      // The label's box is half the diamond's width, so 100px of text needs a 232px diamond.
      expect(lines).toEqual(["Is it done"]);
      expect(size.width).toBe(2 * (100 + 2 * kFlowchartLabelPadding));

      const wrapped = layoutLabel("diamond", "Is the value bigger than five", measure);
      expect(wrapped.lines.length).toBeGreaterThan(1);
      expect(wrapped.size.width).toBeLessThanOrEqual(kFlowchartMaxWrapWidth);
      expect(wrapped.size.height).toBe(
        2 * (wrapped.lines.length * kFlowchartLabelLineHeight + 2 * kFlowchartLabelPadding));
    });

    it("makes a shape wider than the maximum for a single word too long to fit", () => {
      const word = "x".repeat(30);
      expect(layoutLabel("rectangle", word, measure).size.width)
        .toBe(300 + 2 * kFlowchartLabelPadding);
    });
  });

  it("puts a rectangle's label box over the whole shape, and a diamond's in its middle half", () => {
    expect(labelBox("rectangle", { width: 120, height: 60 }))
      .toEqual({ x: 0, y: 0, width: 120, height: 60 });
    expect(labelBox("diamond", { width: 120, height: 80 }))
      .toEqual({ x: 30, y: 20, width: 60, height: 40 });
  });
});
