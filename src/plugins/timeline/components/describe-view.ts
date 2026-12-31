import { DateTime } from "luxon";

/** `tenths` is for a view close enough that whole seconds would read two different times as one. */
export function formatTime(time: DateTime, tenths = false) {
  return time.toUTC().toLocaleString(
    { ...DateTime.DATETIME_MED_WITH_SECONDS, ...(tenths && { fractionalSecondDigits: 1 }) });
}

export const kEventCreationCancelled = "Event creation cancelled.";

/** One message, since a second announcement would cancel the first. */
export function describeEventSelected(
  content: { pickedEvent?: unknown, selectedEventLabel: string }, creationCancelled: boolean
) {
  const selected = content.pickedEvent ? `${content.selectedEventLabel} selected.` : "";
  return [creationCancelled ? kEventCreationCancelled : "", selected].filter(Boolean).join(" ");
}

export function describeEventStarted({ pendingEvent }: { pendingEvent?: { startMs: number } }) {
  const start = pendingEvent ? ` at ${formatTime(DateTime.fromMillis(pendingEvent.startMs))}` : "";
  return `Event started${start}. Choose its type, adjust its edges, then Save Event.`;
}

/** Describes the visible time range for screen readers, in announcements and as the scrollbar's value. */
export function describeView({ viewStartTime, viewEndTime }: { viewStartTime?: DateTime, viewEndTime?: DateTime }) {
  return viewStartTime && viewEndTime
    ? `Showing ${formatTime(viewStartTime)} to ${formatTime(viewEndTime)}.`
    : "";
}
