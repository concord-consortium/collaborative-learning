import { DateTime } from "luxon";
import {
  assignEventColorWords, eventsOverlap, kDefaultColorWord, kEventColorWords, kUnknownEventType
} from "./timeline-types";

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

describe("assignEventColorWords", () => {
  it("hands out color words in first-appearance order", () => {
    const map = assignEventColorWords(["Earthquake", "Avalanche", "Earthquake"]);
    expect(map.get("Earthquake")).toBe(kEventColorWords[0]);
    expect(map.get("Avalanche")).toBe(kEventColorWords[1]);
  });
  it("gives Unknown the default gray without using up a color", () => {
    const map = assignEventColorWords([kUnknownEventType, "Earthquake"]);
    expect(map.get(kUnknownEventType)).toBe(kDefaultColorWord);
    expect(map.get("Earthquake")).toBe(kEventColorWords[0]);
  });
  it("leaves types past the sixth color out", () => {
    const types = ["a", "b", "c", "d", "e", "f", "g"];
    expect(assignEventColorWords(types).has("g")).toBe(false);
  });
});
