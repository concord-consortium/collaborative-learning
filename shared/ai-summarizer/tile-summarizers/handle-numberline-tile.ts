/**
 * Like the geometry tile, the number line has no summarizer of its own, so the phrase has to carry
 * the value rather than the point id.
 */
import { AnnotationDescriberParams } from "../ai-summarizer-types";
import { roundForDisplay } from "../ai-summarizer-utils";

export function describeNumberlineObject(
  { tile, objectId }: AnnotationDescriberParams
): string | undefined {
  const point = tile?.content?.points?.[objectId];
  if (!point) { return undefined; }
  // A point dropped with the mouse stores where the pixel fell -- 2.3746268656716418 -- while the
  // tile's own ticks are labelled to one decimal place. The raw float would read as precision the
  // student never chose.
  return `the ${point.isOpen ? "open " : ""}point at ${roundForDisplay(Number(point.xValue))}`;
}
