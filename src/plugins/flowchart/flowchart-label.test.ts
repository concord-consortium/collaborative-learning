import {
  kFlowchartLabelLineHeight, kFlowchartLabelPadding, labelBox, layoutLabel, layoutWireLabel, normalizeLabel,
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
      expect(wrapLabel(" \n ", 100, measure)).toEqual([" ", " "]);
    });

    it("keeps runs of spaces as typed, so the text box is sized for what it holds", () => {
      expect(wrapLabel("  Is   x", 1000, measure)).toEqual(["  Is   x"]);
      expect(wrapLabel("aaaa    bbbb", 50, measure)).toEqual(["aaaa   ", "bbbb"]);
    });

    it("starts a new line at each line break, keeping blank lines", () => {
      expect(wrapLabel("Start\n\nhere now", 1000, measure)).toEqual(["Start", "", "here now"]);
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

  describe("layoutWireLabel", () => {
    it("has no lines and no size for an empty label", () => {
      expect(layoutWireLabel("", measure)).toEqual({ lines: [], size: { width: 0, height: 0 } });
    });

    it("sizes the text to its widest line, wrapping where a rectangle's label would", () => {
      expect(layoutWireLabel("Read the sensor value from pin seven", measure)).toEqual({
        lines: ["Read the sensor value", "from pin seven"],
        size: { width: 210, height: 2 * kFlowchartLabelLineHeight }
      });
      expect(layoutWireLabel("yes\nno", measure).lines).toEqual(["yes", "no"]);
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

    it("widens a rectangle to fit one line, then wraps at the maximum width", () => {
      expect(layoutLabel("rectangle", "Read the sensor", measure).size)
        .toEqual({ width: 150 + 2 * kFlowchartLabelPadding, height: kFlowchartMinSize.rectangle.height });
      expect(layoutLabel("rectangle", "Read the sensor value from pin seven", measure)).toEqual({
        lines: ["Read the sensor value", "from pin seven"],
        size: { width: 210 + 2 * kFlowchartLabelPadding, height: kFlowchartMinSize.rectangle.height }
      });
    });

    it("grows a rectangle taller for each line past what its minimum height holds", () => {
      const { lines, size } = layoutLabel("rectangle", "One\nTwo\nThree", measure);
      expect(lines).toEqual(["One", "Two", "Three"]);
      expect(size.height).toBe(3 * kFlowchartLabelLineHeight + 2 * kFlowchartLabelPadding);
    });

    it("makes a diamond twice the size of the label's box, and wraps sooner", () => {
      expect(layoutLabel("diamond", "Is it done", measure).size.width).toBe(2 * (100 + 2 * kFlowchartLabelPadding));
      expect(layoutLabel("diamond", "Is the value bigger than five", measure)).toEqual({
        lines: ["Is the", "value", "bigger", "than five"],
        size: {
          width: 2 * (90 + 2 * kFlowchartLabelPadding),
          height: 2 * (4 * kFlowchartLabelLineHeight + 2 * kFlowchartLabelPadding)
        }
      });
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
