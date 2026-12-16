/**
 * Which separately deployed parts of CLUE a change touches, and whether its PR description says
 * when each part can be deployed relative to the client release, and why. See "Deploy timing" in
 * docs/deploy.md for the format this reads. Migration scripts count as a part: they are run
 * against the databases separately from the client release, so they need a timing too.
 */

export const kDeployables = ["functions", "rules", "indexes", "migrations"] as const;
export type Deployable = typeof kDeployables[number];

/**
 * From least to most strict. `none` means there is nothing to run: a change to a migration script
 * that doesn't need the script run again, such as a change to what its report records. Only
 * migrations take it; a change to the functions, rules or indexes ships with their next deploy.
 */
export const kTimings = ["none", "before", "with", "after"] as const;
export type Timing = typeof kTimings[number];

/** Whether a part can take a timing: `none` is for migrations only. */
export function timingAllowed(deployable: Deployable, timing: Timing) {
  return timing !== "none" || deployable === "migrations";
}

/** The Firebase functions codebases (firebase.json) and the tsconfig their deploy build uses. */
export const kFunctionsCodebases = [
  { dir: "functions-v1", tsconfig: "functions-v1/tsconfig.prod.json" },
  { dir: "functions-v2", tsconfig: "functions-v2/tsconfig.json" },
  { dir: "authoring-api", tsconfig: "authoring-api/tsconfig.json" }
];

const kRulesFiles = ["firestore.rules", "database.rules.json"];
const kIndexesFiles = ["firestore.indexes.json"];
/** Scripts that change the data in Firestore or the Realtime Database, run by hand around a release. */
export const kMigrationsDir = "scripts/migrations";
/** shared/ has its own dependencies, which the functions build installs. */
const kSharedDependencyFiles = ["shared/package.json", "shared/package-lock.json"];

/** Files that never ship in a deploy: tests and docs. */
export function isNotDeployed(file: string) {
  return /(^|\/)(test|__tests__|__snapshots__)\//.test(file) || /\.test\.[jt]sx?$/.test(file) || /\.md$/.test(file);
}

/**
 * The deployables a set of changed files touches.
 *
 * `functionsSources` is every source file the functions builds compile (from `tsc --listFilesOnly`),
 * which is how a change to a `shared/` file counts only when some function imports it.
 */
export function deployablesTouched(changedFiles: string[], functionsSources: Set<string>): Deployable[] {
  const touched = new Set<Deployable>();
  for (const file of changedFiles) {
    if (kRulesFiles.includes(file)) touched.add("rules");
    if (kIndexesFiles.includes(file)) touched.add("indexes");
    if (isNotDeployed(file)) continue;
    if (file.startsWith(`${kMigrationsDir}/`)) touched.add("migrations");
    const inCodebase = kFunctionsCodebases.some(({ dir }) => file.startsWith(`${dir}/`));
    if (inCodebase || functionsSources.has(file) || kSharedDependencyFiles.includes(file)) {
      touched.add("functions");
    }
  }
  return kDeployables.filter(deployable => touched.has(deployable));
}

/** True when no changed file could affect the functions, so their sources needn't be listed. */
export function cannotTouchFunctions(changedFiles: string[]) {
  return changedFiles.every(file =>
    isNotDeployed(file) ||
    !(file.startsWith("shared/") || kFunctionsCodebases.some(({ dir }) => file.startsWith(`${dir}/`))));
}

export interface IDeployTimingEntry {
  deployable: Deployable;
  timing: Timing;
  rationale: string;
}

export interface IDeployTiming {
  /** Whether the description has a Deploy timing callout at all. */
  found: boolean;
  entries: IDeployTimingEntry[];
  /** Entry lines inside the callout that couldn't be read, e.g. an unknown part or timing. */
  invalid: string[];
}

const kAlertStart = /^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
const kHeading = /^>\s*\*\*Deploy timing\*\*\s*$/i;
const kEntry = /^>\s*[-*]\s+\*\*([^:*]+):\s*([^*]+)\*\*\s*(?:[—–:-]\s*)?(.*)$/;
/**
 * A list item opening with bold text: meant as an entry, whether or not kEntry can read it. Any
 * list marker counts, so a numbered or `+` item is reported rather than read as rationale.
 */
const kEntryLike = /^>\s*(?:[-*+]|\d+[.)])\s+\*\*/;

/**
 * Read the Deploy timing callout from a PR description:
 *
 *   > [!IMPORTANT]
 *   > **Deploy timing**
 *   > - **functions: with** — why
 *
 * Only a GitHub alert whose first line is the **Deploy timing** heading counts, so a line that
 * happens to look like an entry elsewhere in the description is never read as one. An entry's
 * rationale may continue on following quoted lines.
 *
 * HTML comments and fenced code blocks don't render, so a callout inside one (a template, or an
 * example) is ignored. A second callout is reported as invalid rather than skipped, since either
 * one could be the one the author meant.
 */
export function parseDeployTiming(body: string): IDeployTiming {
  const result: IDeployTiming = { found: false, entries: [], invalid: [] };
  const lines = renderedLines(body);
  for (let i = 0; i < lines.length - 1; i++) {
    if (!kAlertStart.test(lines[i].trim()) || !kHeading.test(lines[i + 1].trim())) continue;
    if (result.found) {
      result.invalid.push(`a second Deploy timing callout: ${lines[i + 1].trim()}`);
      continue;
    }
    result.found = true;
    let current: IDeployTimingEntry | undefined;
    for (let j = i + 2; j < lines.length && lines[j].trim().startsWith(">"); j++) {
      const line = lines[j].trim();
      const entry = line.match(kEntry);
      if (entry) {
        const deployable = entry[1].trim().toLowerCase() as Deployable;
        const timing = entry[2].trim().toLowerCase() as Timing;
        if (kDeployables.includes(deployable) && kTimings.includes(timing) && timingAllowed(deployable, timing)) {
          current = { deployable, timing, rationale: entry[3].trim() };
          result.entries.push(current);
        } else {
          current = undefined;
          result.invalid.push(line);
        }
      } else if (kEntryLike.test(line)) {
        // A misspelled entry, e.g. a missing colon. Taken as a rationale continuation, it would
        // hide inside the entry above and the check would pass.
        current = undefined;
        result.invalid.push(line);
      } else if (current) {
        const continuation = line.replace(/^>\s*/, "");
        if (continuation) current.rationale = `${current.rationale} ${continuation}`.trim();
      }
    }
  }
  return result;
}

/**
 * The description's lines with HTML comments and fenced code blocks blanked out. Blank lines keep
 * the rest in place and end any callout the removed text interrupted.
 */
function renderedLines(body: string) {
  const withoutComments = body.replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, comment => comment.replace(/[^\n]/g, ""));
  let fence: string | undefined;
  return withoutComments.split("\n").map(line => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      return "";
    }
    if (marker) {
      fence = marker;
      return "";
    }
    return line.trimEnd();
  });
}

export interface IDeployTimingCheck {
  touched: Deployable[];
  found: boolean;
  /** Touched parts with no entry. */
  missing: Deployable[];
  /** Touched parts with an entry but no rationale. */
  noRationale: Deployable[];
  /** Parts with more than one entry. */
  duplicated: Deployable[];
  invalid: string[];
  /** Entries for parts the change doesn't touch; harmless but probably stale. */
  unneeded: Deployable[];
}

export function checkDeployTiming(touched: Deployable[], timing: IDeployTiming): IDeployTimingCheck {
  const result: IDeployTimingCheck = {
    touched, found: timing.found, missing: [], noRationale: [], duplicated: [], invalid: timing.invalid, unneeded: []
  };
  for (const deployable of kDeployables) {
    const entries = timing.entries.filter(entry => entry.deployable === deployable);
    if (!touched.includes(deployable)) {
      if (entries.length) result.unneeded.push(deployable);
      continue;
    }
    if (entries.length === 0) result.missing.push(deployable);
    if (entries.length > 1) result.duplicated.push(deployable);
    if (entries.some(entry => !entry.rationale)) result.noRationale.push(deployable);
  }
  return result;
}

export interface IPullRequestTiming {
  number: number;
  author: string;
  title: string;
  touched: Deployable[];
  timing: IDeployTiming;
}

export interface IDeployableRollup {
  deployable: Deployable;
  /** The strictest timing any PR gives this part; the part can deploy no earlier than that. */
  timing?: Timing;
  /** PRs that gave a timing for this part, with their reasons. */
  entries: { number: number, author: string, timing: Timing, rationale: string }[];
  /** PRs that touch this part without a usable entry saying when it can be deployed. */
  missing: { number: number, author: string, title: string, problem: MissingTimingProblem }[];
  /** The PRs' timings differ, so the strictest one hides the others' reasons. */
  mixed: boolean;
}

export type MissingTimingProblem = "no entry" | "duplicate entries" | "no reason given" | "unreadable entry";

/**
 * Combine the Deploy timing of every PR in a release, part by part. `timing` is the strictest
 * timing the usable entries give; a part can deploy no earlier than that. A PR touching the part
 * that fails checkDeployTiming's test (one entry with a reason, and no unreadable entries in the
 * callout, which could be meant for any part) is listed in `missing` instead, and the part isn't
 * settled until it is resolved.
 */
export function rollupDeployTiming(prs: IPullRequestTiming[]): IDeployableRollup[] {
  return kDeployables.map(deployable => {
    const rollup: IDeployableRollup = { deployable, entries: [], missing: [], mixed: false };
    for (const pr of prs.filter(p => p.touched.includes(deployable))) {
      const entries = pr.timing.entries.filter(e => e.deployable === deployable);
      const problem: MissingTimingProblem | undefined = entries.length === 0 ? "no entry"
        : entries.length > 1 ? "duplicate entries"
        : !entries[0].rationale ? "no reason given"
        : pr.timing.invalid.length ? "unreadable entry"
        : undefined;
      if (problem) {
        rollup.missing.push({ number: pr.number, author: pr.author, title: pr.title, problem });
      } else {
        const [entry] = entries;
        rollup.entries.push({ number: pr.number, author: pr.author, timing: entry.timing, rationale: entry.rationale });
      }
    }
    const timings = rollup.entries.map(entry => kTimings.indexOf(entry.timing));
    if (timings.length) rollup.timing = kTimings[Math.max(...timings)];
    rollup.mixed = new Set(timings).size > 1;
    return rollup;
  }).filter(rollup => rollup.entries.length || rollup.missing.length);
}

export function deployTimingPasses(check: IDeployTimingCheck) {
  if (check.touched.length === 0) return true;
  return check.found && !check.missing.length && !check.noRationale.length &&
    !check.duplicated.length && !check.invalid.length;
}
