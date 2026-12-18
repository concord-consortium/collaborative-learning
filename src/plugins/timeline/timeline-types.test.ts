import { DateTime } from "luxon";
import { eventColorWord, eventsOverlap, kDefaultColorWord, kUnknownEventType } from "./timeline-types";

const t = (iso: string) => DateTime.fromISO(iso);
const win = (start: string, end: string) => ({ windowStart: t(start), windowEnd: t(end) });

describe("eventsOverlap", () => {
  it("is true when the windows share any time", () => {
    expect(eventsOverlap(win("2026-02-01T00:00:00Z", "2026-02-01T00:01:00Z"),
                         win("2026-02-01T00:00:30Z", "2026-02-01T00:02:00Z"))).toBe(true);
  });
  it("is false for windows that only touch end to start", () => {
    expect(eventsOverlap(win("2026-02-01T00:00:00Z", "2026-02-01T00:01:00Z"),
                         win("2026-02-01T00:01:00Z", "2026-02-01T00:02:00Z"))).toBe(false);
  });
});

describe("eventColorWord", () => {
  it("gives each label its own icon", () => {
    expect(["Earthquake", "Noise", "Traffic", "Train", "Aircraft"].map(eventColorWord))
      .toEqual(["blue", "orange", "red", "yellow", "magenta"]);
  });
  it("gives Unknown, and any type outside the labels, the default gray", () => {
    expect(eventColorWord(kUnknownEventType)).toBe(kDefaultColorWord);
    expect(eventColorWord("Avalanche")).toBe(kDefaultColorWord);
  });
});
