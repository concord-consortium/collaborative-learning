import { eventColorWord, kDefaultColorWord, kUnknownEventType } from "./timeline-types";

describe("eventColorWord", () => {
  it("gives each label its own icon", () => {
    expect(["Earthquake", "Noise", "Traffic", "Train", "Aircraft"].map(eventColorWord))
      .toEqual(["blue", "orange", "red", "yellow", "magenta"]);
  });
  it("gives Unknown, and any type outside the labels, the default gray", () => {
    expect(eventColorWord(kUnknownEventType)).toBe(kDefaultColorWord);
    expect(eventColorWord("Avalanche")).toBe(kDefaultColorWord);
    expect(eventColorWord("constructor")).toBe(kDefaultColorWord);
  });
});
