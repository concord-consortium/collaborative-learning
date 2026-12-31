import { DateTime } from "luxon";
import { EventSource } from "../shared-seismogram/events-table";
import { kEventStyles } from "./timeline-event-styles";

export const kTimelineTileType = "Timeline";

// Ends just under a one-row Event Key, with room for the borders of a selected tile. The editable
// tile asks for more when its Key wraps (see timeline-tile.tsx); a read-only one whose Key wraps
// needs a `layout.height` in its content.
export const kTimelineDefaultHeight = 395;
/** The space below the Event Key, matching the container's bottom margin. */
export const kTimelineKeyBottomMargin = 15;

export interface TimelineEvent {
  caseId: string;
  index: number;
  windowStart: DateTime;
  windowEnd: DateTime;
  eventType: string;
  source: EventSource;
}

export const kUnknownEventType = "Unknown";
/** The types a student can give an event they create. */
export const kStudentEventTypes = ["Earthquake", "Noise", "Traffic", "Train", "Aircraft", kUnknownEventType];
export const kDefaultColorWord = "default";

export const kEventColorWords = kEventStyles.map(s => s.colorWord);
const allColorWords = new Set(kEventColorWords);

export function getEventColorClass(colorWord?: string): string {
  const word = colorWord && allColorWords.has(colorWord) ? colorWord : kDefaultColorWord;
  return `${word}-event`;
}

// Each event type keeps one icon everywhere, so an icon means the same thing in every class's
// Timeline. Purple is free for a future type.
const kEventTypeColorWords: Record<string, string> = {
  Earthquake: "blue",
  Noise: "orange",
  Traffic: "red",
  Train: "yellow",
  Aircraft: "magenta"
};

/** Unknown, and any type not listed here, is the default gray "?". */
export function eventColorWord(eventType: string): string {
  return Object.hasOwn(kEventTypeColorWords, eventType) ? kEventTypeColorWords[eventType] : kDefaultColorWord;
}
