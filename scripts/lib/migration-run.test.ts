import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { getRunSource, writeRunRefusal } from "./migration-run";

describe("getRunSource", () => {
  let repo: string;
  let scriptsDir: string;

  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const write = (file: string, text: string) => fs.writeFileSync(path.join(repo, file), text);

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "migration-run-"));
    scriptsDir = path.join(repo, "scripts");
    fs.mkdirSync(scriptsDir);
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    write("scripts/fix.ts", "one");
    write("scripts/other.ts", "one");
    write("outside.ts", "one");
    git("add", ".");
    git("commit", "-q", "-m", "first");
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("reads the commit of a clean checkout that no remote branch contains", () => {
    expect(getRunSource(scriptsDir)).toEqual({ sha: git("rev-parse", "HEAD"), uncommitted: [], onRemote: false });
  });

  it("lists unstaged, staged and untracked files under scripts/ with their whole paths", () => {
    write("scripts/fix.ts", "two");
    write("scripts/other.ts", "two");
    git("add", "scripts/other.ts");
    write("scripts/new.ts", "one");
    expect(getRunSource(scriptsDir).uncommitted.sort())
      .toEqual(["scripts/fix.ts", "scripts/new.ts", "scripts/other.ts"]);
  });

  it("ignores changes outside scripts/", () => {
    write("outside.ts", "two");
    expect(getRunSource(scriptsDir).uncommitted).toEqual([]);
  });

  it("sees a commit a remote-tracking branch contains", () => {
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    expect(getRunSource(scriptsDir).onRemote).toBe(true);
  });
});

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
