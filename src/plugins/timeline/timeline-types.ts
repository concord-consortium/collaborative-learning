import { DateTime } from "luxon";
import { kEventStyles } from "./timeline-event-styles";

export const kTimelineTileType = "Timeline";

// Tall enough for the whole tile without scrolling: a 26px title, the container's 46px and 15px
// margins, an 18px event row, 251px of graph, range labels and Full Timeline, and the Event Key
// with the 16px step above it. The rest is slack. `timeline_event_key_spec` asserts the tile does
// not scroll at this height, so anything that adds a row fails there rather than silently
// scrolling.
export const kTimelineDefaultHeight = 460;

export type TimelineEventSource = "model" | "student";

export interface TimelineEvent {
  index: number;
  windowStart: DateTime;
  windowEnd: DateTime;
  eventType: string;
  source: TimelineEventSource;
}

export const kUnknownEventType = "Unknown";
/** The types a student can give an event they create. */
export const kStudentEventTypes = ["Earthquake", "Noise", "Traffic", "Train", "Aircraft", kUnknownEventType];
export const kDefaultColorWord = "default";

export function eventsOverlap(
  a: Pick<TimelineEvent, "windowStart" | "windowEnd">, b: Pick<TimelineEvent, "windowStart" | "windowEnd">
) {
  return a.windowStart < b.windowEnd && b.windowStart < a.windowEnd;
}

export const kEventColorWords = kEventStyles.map(s => s.colorWord);
const allColorWords = new Set(kEventColorWords);

export function getEventColorClass(colorWord?: string): string {
  const word = colorWord && allColorWords.has(colorWord) ? colorWord : kDefaultColorWord;
  return `${word}-event`;
}

// Each label keeps one icon everywhere, so an icon means the same thing in every class's Timeline.
// Purple is free for a future label.
const kEventTypeColorWords: Record<string, string> = {
  Earthquake: "blue",
  Noise: "orange",
  Traffic: "red",
  Train: "yellow",
  Aircraft: "magenta"
};

/** Unknown, and any type outside the labels, is the default gray "?". */
export function eventColorWord(eventType: string): string {
  return kEventTypeColorWords[eventType] ?? kDefaultColorWord;
}
