import { measureText } from "../../components/tiles/hooks/use-measure-text";
import { defaultFont } from "../../components/constants";
import { FlowchartShape, kFlowchartMaxWrapWidth, kFlowchartMinSize } from "./flowchart-types";

// The same font as the Drawing tile's text labels, which use the app's default font.
export const kFlowchartLabelFont = defaultFont;
export const kFlowchartLabelFontSize = 14;
// The distance between the middles of two lines of a label.
export const kFlowchartLabelLineHeight = 18;
// The space between a label and the edge of the box it sits in.
export const kFlowchartLabelPadding = 8;

type MeasureText = (text: string) => number;
const measureLabelText: MeasureText = text => measureText(text, kFlowchartLabelFont);

interface ISize { width: number; height: number; }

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
export function labelBox(shape: FlowchartShape, size: ISize) {
  const fraction = kLabelBoxFraction[shape];
  const width = size.width * fraction;
  const height = size.height * fraction;
  return { x: (size.width - width) / 2, y: (size.height - height) / 2, width, height };
}

/**
 * Tidies a label for saving: collapses the spaces and tabs in each line to single spaces, trims
 * each line, and drops blank lines at the start and end. Line breaks in between are kept.
 */
export function normalizeLabel(text: string) {
  return text.split(/\r?\n/)
    .map(line => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .trim();
}

/** Breaks one line of a label between words, so no piece is wider than `maxWidth`. */
function wrapLine(line: string, maxWidth: number, measure: MeasureText) {
  const words = line.split(/[ \t]+/).filter(word => word);
  const lines: string[] = [];
  words.forEach(word => {
    const last = lines.length - 1;
    const joined = last >= 0 ? `${lines[last]} ${word}` : word;
    if (last >= 0 && measure(joined) <= maxWidth) {
      lines[last] = joined;
    } else {
      lines.push(word);
    }
  });
  // A blank line (from two line breaks in a row) still takes up a line.
  return lines.length ? lines : [""];
}

/**
 * Breaks a label into lines no wider than `maxWidth`: at each line break in the text, and
 * between words. A word too long to fit gets a line of its own and is left wider than
 * `maxWidth`. Takes the text as typed, so a line break just typed at the end counts as a line.
 */
export function wrapLabel(text: string, maxWidth: number, measure = measureLabelText) {
  if (!text.trim()) return [];
  return text.split(/\r?\n/).flatMap(line => wrapLine(line, maxWidth, measure));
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
