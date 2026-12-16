import { writeRunRefusal } from "./migration-run";

describe("writeRunRefusal", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";

  it("allows a pushed commit with no uncommitted script changes", () => {
    expect(writeRunRefusal({ sha, uncommitted: [], onRemote: true })).toBeUndefined();
  });

  it("refuses uncommitted script changes, naming them", () => {
    expect(writeRunRefusal({ sha, uncommitted: ["migrations/fix.ts"], onRemote: true }))
      .toMatch(/uncommitted changes \(migrations\/fix\.ts\)/);
  });

  it("refuses a commit that isn't on a remote branch, naming it", () => {
    expect(writeRunRefusal({ sha, uncommitted: [], onRemote: false }))
      .toMatch(new RegExp(`HEAD \\(${sha}\\) isn't on any remote branch`));
  });
});
