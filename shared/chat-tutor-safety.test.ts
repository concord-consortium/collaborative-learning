import { isSafetyLevel, kSafetyLevels, safetyRank } from "./chat-tutor-safety";

describe("safetyRank", () => {
  it("orders the levels lowest first, with unknown below clear", () => {
    expect(kSafetyLevels.map(safetyRank)).toEqual([0, 1, 2, 3, 4]);
    expect(safetyRank("unknown")).toBeLessThan(safetyRank("clear"));
    expect(safetyRank("watch")).toBeLessThan(safetyRank("critical"));
  });

  it("ranks anything that is not a level below every level", () => {
    for (const value of [undefined, null, "", "CLEAR", "severe", 2]) {
      expect(isSafetyLevel(value)).toBe(false);
      expect(safetyRank(value)).toBe(-1);
    }
  });
});
