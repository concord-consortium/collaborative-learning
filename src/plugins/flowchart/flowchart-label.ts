import { measureText } from "../../components/tiles/hooks/use-measure-text";
import { defaultFont, defaultFontSize, defaultFontStack } from "../../components/constants";
import { FlowchartShape, IFlowchartSize, kFlowchartMinSize } from "./flowchart-types";

// Labels use the app's default font, as the Drawing tile's text labels do. Measuring and drawing
// both take it from here.
export const kFlowchartLabelFontFamily = defaultFontStack;
export const kFlowchartLabelFontSize = parseFloat(defaultFontSize);
// The distance between the middles of two lines of a label.
export const kFlowchartLabelLineHeight = 18;
// The space between a label and the edge of the box it sits in.
export const kFlowchartLabelPadding = 8;
// A shape grows wider with its label up to this width, then the label wraps onto more lines.
export const kFlowchartMaxWrapWidth = 240;

type MeasureText = (text: string) => number;
const measureLabelText: MeasureText = text => measureText(text, defaultFont);

/**
 * How much of a shape the label's box takes up, in each direction. A rectangle's label can use
 * all of it. A diamond's label sits in the biggest rectangle that fits inside the diamond, which
 * is half its width and half its height.
 */
const kLabelBoxFraction: Record<FlowchartShape, number> = {
  rectangle: 1,
  diamond: 0.5
};

/** The box a label sits in, centered in a shape of the given size. */
export function labelBox(shape: FlowchartShape, size: IFlowchartSize) {
  const fraction = kLabelBoxFraction[shape];
  const width = size.width * fraction;
  const height = size.height * fraction;
  return { x: (size.width - width) / 2, y: (size.height - height) / 2, width, height };
}

/** The lines of a label as typed, split at its line breaks. */
export function splitLabelLines(text: string) {
  return text.split(/\r?\n/);
}

/**
 * Tidies a label for saving: collapses the spaces and tabs in each line to single spaces, trims
 * each line, and drops blank lines at the start and end. Line breaks in between are kept.
 */
export function normalizeLabel(text: string) {
  return splitLabelLines(text)
    .map(line => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .trim();
}

/**
 * Breaks one line of a label at spaces, keeping each piece within `maxWidth` where it can. Runs
 * of spaces are kept as typed, so the text box being typed in is sized for what it holds.
 */
function wrapLine(line: string, maxWidth: number, measure: MeasureText) {
  const lines: string[] = [];
  line.split(" ").forEach((word, i) => {
    const last = lines.length - 1;
    const joined = i > 0 ? `${lines[last]} ${word}` : word;
    // A run of spaces stays on its line, as a text box's wrapping leaves it.
    if (i === 0 || !word || measure(joined) <= maxWidth) {
      if (i === 0) lines.push(word); else lines[last] = joined;
    } else {
      lines.push(word);
    }
  });
  return lines;
}

/**
 * Breaks a label into lines: at each line break in the text, and at spaces so that lines fit in
 * `maxWidth`. A word too long to fit gets a line of its own and is left wider than `maxWidth`.
 * Takes the text as typed, so a line break just typed, or a blank line, counts as a line.
 */
export function wrapLabel(text: string, maxWidth: number, measure = measureLabelText) {
  if (!text) return [];
  return splitLabelLines(text).flatMap(line => wrapLine(line, maxWidth, measure));
}

/**
 * The lines of a shape's label, and the size the shape needs to hold them: never less than the
 * shape's minimum, and only wider than kFlowchartMaxWrapWidth when a single word won't fit.
 */
export function layoutLabel(shape: FlowchartShape, text: string, measure = measureLabelText) {
  const fraction = kLabelBoxFraction[shape];
  const maxLineWidth = kFlowchartMaxWrapWidth * fraction - 2 * kFlowchartLabelPadding;
  const lines = wrapLabel(text, maxLineWidth, measure);
  const minSize = kFlowchartMinSize[shape];
  if (!lines.length) return { lines, size: { ...minSize } };

  const textWidth = Math.max(...lines.map(line => measure(line)));
  const textHeight = lines.length * kFlowchartLabelLineHeight;
  const size = {
    width: Math.max(minSize.width, Math.ceil((textWidth + 2 * kFlowchartLabelPadding) / fraction)),
    height: Math.max(minSize.height, Math.ceil((textHeight + 2 * kFlowchartLabelPadding) / fraction))
  };
  return { lines, size };
}
