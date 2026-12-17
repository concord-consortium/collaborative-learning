import fs from "fs";
import path from "path";
import {
  cannotTouchFunctions, checkDeployTiming, deployablesTouched, deployTimingPasses, isNotDeployed, kFunctionsCodebases,
  parseDeployTiming, rollupDeployTiming
} from "./deploy-timing";

const kRepoRoot = path.resolve(__dirname, "../..");

describe("kFunctionsCodebases", () => {
  it("lists every functions codebase firebase.json deploys, with a tsconfig that exists", () => {
    const firebase = JSON.parse(fs.readFileSync(path.join(kRepoRoot, "firebase.json"), "utf8"));
    const deployed = firebase.functions.map((codebase: { source: string }) => codebase.source).sort();
    expect(kFunctionsCodebases.map(({ dir }) => dir).sort()).toEqual(deployed);
    for (const { tsconfig } of kFunctionsCodebases) {
      expect(fs.existsSync(path.join(kRepoRoot, tsconfig))).toBe(true);
    }
  });
});

const kFunctionsSources = new Set([
  "functions-v2/src/index.ts",
  "shared/ai-summarizer/ai-summarizer.ts"
]);

describe("isNotDeployed", () => {
  it("recognizes tests and docs", () => {
    expect(isNotDeployed("functions-v2/test/utils.test.ts")).toBe(true);
    expect(isNotDeployed("shared/fl-packet/packet.test.ts")).toBe(true);
    expect(isNotDeployed("shared/__snapshots__/render-page.test.ts.snap")).toBe(true);
    expect(isNotDeployed("functions-v2/README.md")).toBe(true);
    expect(isNotDeployed("functions-v2/src/index.ts")).toBe(false);
  });
});

describe("deployablesTouched", () => {
  it("finds rules and indexes by file name", () => {
    expect(deployablesTouched(["firestore.rules"], kFunctionsSources)).toEqual(["rules"]);
    expect(deployablesTouched(["database.rules.json"], kFunctionsSources)).toEqual(["rules"]);
    expect(deployablesTouched(["firestore.indexes.json"], kFunctionsSources)).toEqual(["indexes"]);
  });
  it("counts any deployed file in a functions codebase", () => {
    expect(deployablesTouched(["functions-v2/package.json"], kFunctionsSources)).toEqual(["functions"]);
    expect(deployablesTouched(["functions-v1/src/get-image-data.ts"], kFunctionsSources)).toEqual(["functions"]);
    expect(deployablesTouched(["authoring-api/src/app.ts"], kFunctionsSources)).toEqual(["functions"]);
  });
  it("counts a shared file only when the functions compile it", () => {
    expect(deployablesTouched(["shared/ai-summarizer/ai-summarizer.ts"], kFunctionsSources)).toEqual(["functions"]);
    expect(deployablesTouched(["shared/client-only.ts"], kFunctionsSources)).toEqual([]);
    expect(deployablesTouched(["shared/package-lock.json"], kFunctionsSources)).toEqual(["functions"]);
  });
  it("counts a migration script, but not its tests or docs, or other scripts", () => {
    expect(deployablesTouched(["scripts/migrations/fix-history.ts"], kFunctionsSources)).toEqual(["migrations"]);
    expect(deployablesTouched(["scripts/migrations/lib/batch.ts"], kFunctionsSources)).toEqual(["migrations"]);
    const files = [
      "scripts/migrations/fix-history.test.ts", "scripts/migrations/README.md", "scripts/report.ts",
      "scripts/migrations-old/fix.ts"
    ];
    expect(deployablesTouched(files, kFunctionsSources)).toEqual([]);
  });
  it("ignores tests, docs and client code", () => {
    const files = ["functions-v2/test/utils.test.ts", "functions-v2/README.md", "src/components/app.tsx"];
    expect(deployablesTouched(files, kFunctionsSources)).toEqual([]);
  });
  it("reports several deployables in a fixed order", () => {
    const files = ["scripts/migrations/a.ts", "firestore.indexes.json", "functions-v2/src/index.ts", "firestore.rules"];
    expect(deployablesTouched(files, kFunctionsSources)).toEqual(["functions", "rules", "indexes", "migrations"]);
  });
});

describe("cannotTouchFunctions", () => {
  it("is true only when nothing could reach the functions", () => {
    expect(cannotTouchFunctions(["src/app.tsx", "firestore.rules", "functions-v2/test/a.test.ts"])).toBe(true);
    expect(cannotTouchFunctions(["shared/anything.ts"])).toBe(false);
    expect(cannotTouchFunctions(["functions-v2/src/index.ts"])).toBe(false);
  });
});

const kBody = [
  "Implements the empty-document skip.",
  "",
  "> [!IMPORTANT]",
  "> **Deploy timing**",
  "> - **functions: with** — the released client waits for a comment that is never posted,",
  ">   so Ideas on an empty document looks frozen.",
  "> - **rules: before** — only widens what chat messages may contain.",
  "",
  "## Testing"
].join("\r\n");

describe("parseDeployTiming", () => {
  it("reads entries and multi-line rationales from the callout", () => {
    expect(parseDeployTiming(kBody)).toEqual({
      found: true,
      invalid: [],
      entries: [
        {
          deployable: "functions", timing: "with",
          rationale: "the released client waits for a comment that is never posted, " +
            "so Ideas on an empty document looks frozen."
        },
        { deployable: "rules", timing: "before", rationale: "only widens what chat messages may contain." }
      ]
    });
  });
  it("accepts any GitHub alert type and other separators", () => {
    const body = "> [!WARNING]\n> **Deploy timing**\n> - **indexes: after** - the old index is still queried";
    expect(parseDeployTiming(body).entries)
      .toEqual([{ deployable: "indexes", timing: "after", rationale: "the old index is still queried" }]);
  });
  it("ignores entry-like lines outside the callout", () => {
    const body = "- **functions: before** — not in a callout\n\n> **functions: before** — a plain quote";
    expect(parseDeployTiming(body)).toEqual({ found: false, entries: [], invalid: [] });
  });
  it("requires the heading to be the callout's first line", () => {
    const body = "> [!IMPORTANT]\n> Some other note\n> **Deploy timing**\n> - **functions: with** — why";
    expect(parseDeployTiming(body).found).toBe(false);
  });
  it("reads a migrations entry", () => {
    const body = "> [!WARNING]\n> **Deploy timing**\n> - **migrations: after** — needs the new client first";
    expect(parseDeployTiming(body).entries).toEqual(
      [{ deployable: "migrations", timing: "after", rationale: "needs the new client first" }]);
  });
  it("stops at the end of the callout", () => {
    const body = "> [!NOTE]\n> **Deploy timing**\n> - **rules: before** — why\n\n> - **functions: with** — later quote";
    expect(parseDeployTiming(body).entries.map(entry => entry.deployable)).toEqual(["rules"]);
  });
  it("reports entries with an unknown part or timing", () => {
    const body = "> [!IMPORTANT]\n> **Deploy timing**\n> - **function: soon** — typo";
    expect(parseDeployTiming(body)).toEqual({
      found: true, entries: [], invalid: ["> - **function: soon** — typo"]
    });
  });
  it("reports an entry-like line it can't read instead of adding it to the rationale above", () => {
    const body = "> [!IMPORTANT]\n> **Deploy timing**\n> - **functions: with** — why\n> - **rules before** — typo";
    expect(parseDeployTiming(body)).toEqual({
      found: true,
      entries: [{ deployable: "functions", timing: "with", rationale: "why" }],
      invalid: ["> - **rules before** — typo"]
    });
  });
  it("reports a numbered or + list item it can't read", () => {
    const body = "> [!IMPORTANT]\n> **Deploy timing**\n> - **functions: with** — why\n" +
      "> 1. **rules before** — a\n> + **indexes** — b";
    expect(parseDeployTiming(body).invalid).toEqual(["> 1. **rules before** — a", "> + **indexes** — b"]);
  });
  it("ignores a callout inside an HTML comment or a code fence", () => {
    const callout = "> [!IMPORTANT]\n> **Deploy timing**\n> - **rules: before** — example";
    expect(parseDeployTiming(`<!--\n${callout}\n-->`)).toEqual({ found: false, entries: [], invalid: [] });
    expect(parseDeployTiming(`\`\`\`markdown\n${callout}\n\`\`\``)).toEqual({ found: false, entries: [], invalid: [] });
    expect(parseDeployTiming(`~~~\n${callout}\n~~~\n\n${callout.replace("example", "real")}`).entries)
      .toEqual([{ deployable: "rules", timing: "before", rationale: "real" }]);
  });
  it("reports a second callout instead of skipping it", () => {
    const callout = "> [!IMPORTANT]\n> **Deploy timing**\n> - **rules: before** — why";
    const timing = parseDeployTiming(`${callout}\n\n${callout.replace("before", "after")}`);
    expect(timing.entries).toEqual([{ deployable: "rules", timing: "before", rationale: "why" }]);
    expect(timing.invalid).toEqual(["a second Deploy timing callout: > **Deploy timing**"]);
  });
  it("reads none for migrations and rejects it for the other parts", () => {
    const body = "> [!IMPORTANT]\n> **Deploy timing**\n> - **migrations: none** — only the report changes\n" +
      "> - **functions: none** — no behavior change";
    expect(parseDeployTiming(body)).toMatchObject({
      entries: [{ deployable: "migrations", timing: "none", rationale: "only the report changes" }],
      invalid: ["> - **functions: none** — no behavior change"]
    });
  });
  it("records an entry with no rationale", () => {
    const body = "> [!IMPORTANT]\n> **Deploy timing**\n> - **rules: before**";
    expect(parseDeployTiming(body).entries).toEqual([{ deployable: "rules", timing: "before", rationale: "" }]);
  });
});

describe("checkDeployTiming", () => {
  it("passes when each touched part has one entry with a rationale", () => {
    const check = checkDeployTiming(["functions", "rules"], parseDeployTiming(kBody));
    expect(check).toMatchObject({ missing: [], noRationale: [], duplicated: [], invalid: [], unneeded: [] });
    expect(deployTimingPasses(check)).toBe(true);
  });
  it("passes a change that touches nothing, with or without a callout", () => {
    expect(deployTimingPasses(checkDeployTiming([], parseDeployTiming("")))).toBe(true);
  });
  it("fails without a callout", () => {
    const check = checkDeployTiming(["rules"], parseDeployTiming("- **rules: before** — why"));
    expect(check.found).toBe(false);
    expect(deployTimingPasses(check)).toBe(false);
  });
  it("reports a missing part", () => {
    const check = checkDeployTiming(["functions", "indexes"], parseDeployTiming(kBody));
    expect(check.missing).toEqual(["indexes"]);
    expect(deployTimingPasses(check)).toBe(false);
  });
  it("reports a missing rationale", () => {
    const body = "> [!NOTE]\n> **Deploy timing**\n> - **rules: with**";
    const check = checkDeployTiming(["rules"], parseDeployTiming(body));
    expect(check.noRationale).toEqual(["rules"]);
    expect(deployTimingPasses(check)).toBe(false);
  });
  it("reports a part given twice", () => {
    const body = "> [!NOTE]\n> **Deploy timing**\n> - **rules: before** — a\n> - **rules: after** — b";
    const check = checkDeployTiming(["rules"], parseDeployTiming(body));
    expect(check.duplicated).toEqual(["rules"]);
    expect(deployTimingPasses(check)).toBe(false);
  });
  it("fails on an invalid entry and notes entries for untouched parts", () => {
    const body = "> [!NOTE]\n> **Deploy timing**\n> - **rules: before** — a\n> - **indexes: soon** — b";
    const check = checkDeployTiming(["rules"], parseDeployTiming(body));
    expect(check.invalid).toEqual(["> - **indexes: soon** — b"]);
    expect(deployTimingPasses(check)).toBe(false);
    const extra = checkDeployTiming(["functions"], parseDeployTiming(kBody));
    expect(extra.unneeded).toEqual(["rules"]);
    expect(deployTimingPasses(extra)).toBe(true);
  });
});

describe("rollupDeployTiming", () => {
  const callout = (...entries: string[]) =>
    parseDeployTiming(["> [!IMPORTANT]", "> **Deploy timing**", ...entries.map(e => `> - ${e}`)].join("\n"));

  it("takes the strictest timing per part and lists PRs without an entry", () => {
    const rollup = rollupDeployTiming([
      { number: 1, author: "a", title: "one", touched: ["functions", "rules"],
        timing: callout("**functions: before** — safe", "**rules: before** — widens only") },
      { number: 2, author: "b", title: "two", touched: ["functions"],
        timing: callout("**functions: with** — released client looks frozen") },
      { number: 3, author: "c", title: "three", touched: ["functions"], timing: callout() }
    ]);
    expect(rollup).toEqual([
      {
        deployable: "functions", timing: "with",
        entries: [
          { number: 1, author: "a", timing: "before", rationale: "safe" },
          { number: 2, author: "b", timing: "with", rationale: "released client looks frozen" }
        ],
        missing: [{ number: 3, author: "c", title: "three", problem: "no entry" }],
        mixed: true
      },
      {
        deployable: "rules", timing: "before",
        entries: [{ number: 1, author: "a", timing: "before", rationale: "widens only" }],
        missing: [],
        mixed: false
      }
    ]);
  });
  it("leaves the timing undecided when no PR gave one, and omits untouched parts", () => {
    const rollup = rollupDeployTiming([
      { number: 4, author: "d", title: "four", touched: ["indexes"], timing: callout() }
    ]);
    expect(rollup).toEqual([
      {
        deployable: "indexes", entries: [], mixed: false,
        missing: [{ number: 4, author: "d", title: "four", problem: "no entry" }]
      }
    ]);
  });
  it("leaves a part undecided for a PR whose entries the check would reject", () => {
    const rollup = rollupDeployTiming([
      { number: 5, author: "e", title: "five", touched: ["rules", "indexes"],
        timing: callout("**rules: before** — a", "**rules: after** — b", "**indexes: before**") }
    ]);
    const pr = { number: 5, author: "e", title: "five" };
    expect(rollup).toEqual([
      { deployable: "rules", entries: [], missing: [{ ...pr, problem: "duplicate entries" }], mixed: false },
      { deployable: "indexes", entries: [], missing: [{ ...pr, problem: "no reason given" }], mixed: false }
    ]);
  });
  it("lets after win over with and before", () => {
    const rollup = rollupDeployTiming([
      { number: 6, author: "f", title: "six", touched: ["functions"], timing: callout("**functions: after** — a") },
      { number: 7, author: "g", title: "seven", touched: ["functions"], timing: callout("**functions: with** — b") },
      { number: 8, author: "h", title: "eight", touched: ["functions"], timing: callout("**functions: before** — c") }
    ]);
    expect(rollup[0]).toMatchObject({ deployable: "functions", timing: "after", mixed: true });
  });
  it("settles on none only when every PR gives none", () => {
    const none = (number: number) => ({ number, author: "j", title: `#${number}`, touched: ["migrations" as const],
      timing: callout("**migrations: none** — only the report changes") });
    expect(rollupDeployTiming([none(10), none(11)])[0]).toMatchObject({ timing: "none", mixed: false });
    const withAfter = rollupDeployTiming([none(10), { number: 12, author: "k", title: "twelve",
      touched: ["migrations"], timing: callout("**migrations: after** — repairs what the old client wrote") }]);
    expect(withAfter[0]).toMatchObject({ timing: "after", mixed: true });
    const withBefore = rollupDeployTiming([none(10), { number: 13, author: "l", title: "thirteen",
      touched: ["migrations"], timing: callout("**migrations: before** — the new client needs it") }]);
    expect(withBefore[0]).toMatchObject({ timing: "before", mixed: true });
  });
  it("doesn't count a PR whose callout also has an unreadable entry", () => {
    const rollup = rollupDeployTiming([
      { number: 9, author: "i", title: "nine", touched: ["functions"],
        timing: callout("**functions: before** — a", "**rules befor** — typo") }
    ]);
    expect(rollup).toEqual([
      {
        deployable: "functions", entries: [], mixed: false,
        missing: [{ number: 9, author: "i", title: "nine", problem: "unreadable entry" }]
      }
    ]);
  });
});
