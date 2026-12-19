import { execFileSync } from "child_process";

/**
 * The code a migration run comes from, recorded in its report so the run can be matched to the
 * exact script that made it. See "Recording a run" in scripts/migrations/README.md.
 */
export interface IRunSource {
  /** `git rev-parse HEAD` in the checkout the script runs from. */
  sha: string;
  /** Files under `scripts/` that differ from HEAD or are untracked, from `git status --porcelain`. */
  uncommitted: string[];
  /** Whether a remote-tracking branch contains HEAD, so the commit can be found later. */
  onRemote: boolean;
}

function git(args: string[], cwd: string) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

/** Reads the commit, uncommitted changes and push state of the checkout `scriptsDir` is in. */
export function getRunSource(scriptsDir: string): IRunSource {
  // Each status line is two status columns, a space and the path. The first column is a space for
  // an unstaged change, so the output must not be trimmed before the path is sliced off.
  const status = git(["status", "--porcelain", "--", "."], scriptsDir);
  return {
    sha: git(["rev-parse", "HEAD"], scriptsDir).trim(),
    uncommitted: status.split("\n").filter(Boolean).map(line => line.slice(3)),
    onRemote: git(["branch", "-r", "--contains", "HEAD"], scriptsDir).trim() !== ""
  };
}

/**
 * Why a run that writes can't use this source, or undefined when it can. A write run must come
 * from a pushed commit with no uncommitted script changes, so its sha names the code that ran.
 */
export function writeRunRefusal(source: IRunSource): string | undefined {
  if (source.uncommitted.length) {
    return `scripts/ has uncommitted changes (${source.uncommitted.join(", ")}); ` +
      "commit and push them before a run that writes";
  }
  if (!source.onRemote) {
    return `HEAD (${source.sha}) isn't on any remote branch; push it before a run that writes`;
  }
  return undefined;
}
