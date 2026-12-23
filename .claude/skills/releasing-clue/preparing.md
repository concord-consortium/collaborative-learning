# Phase 1: Preparing the release

Gated actions are marked **[approve]**; see "Approval gates" in SKILL.md.

## Parameters

Agree on these with the developer first and put them at the top of the release record:

| | Example |
|---|---|
| New version | `7.6.0` |
| Previous tag | `v7.5.0` (confirm with `deployed-version.ts`) |
| Jira fix version | `7.6.0`: bare version, no "CLUE " prefix |
| Jira release story | "Release 7.6.0", issue type `Release` |
| Release branch | `v7.6.x` |
| Target release day and time | from the developer |
| dev-templates checkout | `~/Development/dev-templates` (see Preflight) |

## Preflight

- **dev-templates checkout:** the triage and release-notes scripts live in the developer's
  checkout of https://github.com/concord-consortium/dev-templates; `<dev-templates>` below is its
  path. Ask where it is, and record it. If they don't have one, offer to set it up:
  1. Clone it where they want it: `git clone https://github.com/concord-consortium/dev-templates.git
     <dev-templates>`.
  2. Check out the right branch. The features this skill uses (`--details`, `--json`, the `gh`
     token fallback, epic subheadings, `slack` output without a quote prefix) are on dev-templates
     PR #22 (branch `DEV-192-unlinked-prs-release-review`). Until it merges, use that branch; once
     it has merged, use master. An existing checkout needs the same check, and a `git pull`.
  3. Install: `npm --prefix <dev-templates>/scripts ci`.
  4. The `.env`: the scripts read `JIRA_USER` (the developer's Atlassian email) and `JIRA_TOKEN`
     (an Atlassian API token, made at
     https://id.atlassian.com/manage-profile/security/api-tokens) from
     `<dev-templates>/scripts/.env`. The developer writes that file themselves; never read it or
     ask for the token. To check it without reading values, list its key names:
     `grep -o '^[A-Z_]*=' <dev-templates>/scripts/.env`. No GitHub token is needed (see below).
  5. Confirm the Jira token first with `GET /rest/api/3/myself` (see "Jira REST" below), then run
     the triage report. Atlassian tokens expire, so an existing setup may need a new token. An
     expired token makes other endpoints, such as the versions list, return 404 rather than 401,
     which looks like a missing project. A token can also expire partway through a release. Until
     the developer makes a new one, anything that runs the dev-templates scripts or Jira REST
     stops: the triage report, the versions list, blurb edits, the release notes and the version
     release. Triage can go on with the Atlassian connection (the fix version's stories) and `gh`
     (the PRs), and the deploy report can take the PR numbers with `--prs <n,n,...>` in place of
     `--unlinked-prs`.
- **Release scripts:** `npm --prefix scripts ci` in each checkout that runs `scripts/` (this one,
  and later the release worktree). The scripts import packages from `scripts/node_modules`.
- **Release story and next version:** check that Jira has the release story for this version, and
  a fix version for the next one to move stories into. The Atlassian connection has no version
  tools, and a JQL `fixVersion` query can't tell a missing version from one with no issues yet,
  so list versions with REST (`GET /rest/api/3/project/CLUE/versions`, see "Jira REST" below).
  The developer creates a missing version in the Jira UI; propose creating a missing release
  story **[approve]**. Jira automation may create both (in 7.8.0 it made the 7.9.0 version and
  release story partway through), so list them again just before proposing either.
- **Start the release story [approve]:** once the parameters are agreed and the release story
  exists, assign it to the developer, put it in the active sprint, and move it to In Progress
  ("Start work"). The sprint is on the "Dev Team Sprints" board, id 475: the Atlassian
  connection's `listJiraBoardSprints` operation, run with `executeRead` (board 475, state active),
  finds it, and
  `transitionJiraIssue` with `sprintId` moves the story, so neither needs the Jira token
  (`GET /rest/agile/1.0/board/475/sprint?state=active` is the REST form). Read the story first and
  propose only what differs, with the parameters, then read it back afterward.
- **Previous version:** check it's marked released in Jira; if not, include it in the wrap-up.
- **Deployed versions:** `npx --prefix scripts tsx scripts/deployed-version.ts` after
  `git fetch --tags`. It checks every page a release deploys, on production and staging.
- **GitHub token:** run the dev-templates scripts with `GITHUB_TOKEN=` blanked, so they fall back
  to `gh auth token`. A `GITHUB_TOKEN` in their `.env` is often stale.
- **Other logins:** `gh auth status`; `gcloud auth print-access-token` (for reading deployed rules;
  `gcloud auth login` if it fails); `npx firebase projects:list`; the Atlassian and Slack
  connections in this session. If a connection drops, it takes a new session or `/mcp`. gcloud
  logins can expire partway through a release, so check it again at the start of each session. If a
  Slack post fails, read the channel before retrying, so a post that went through isn't sent twice.
- **Slack IDs:** channel and user IDs aren't recorded here because the repository is public. Look
  up #clue-dev, #clue, #releases and each person you'll mention with the Slack search tools.

## Triage (repeat until the version is ready)

Run the combined Jira and PR report from the dev-templates scripts:

```bash
GITHUB_TOKEN= npm --prefix <dev-templates>/scripts run -s unlinked-prs -- \
  CLUE <version> collaborative-learning <previous tag> master --details
```

For the deploy report below, save the `--json` form to a file in the scratchpad (`... --json >
<scratchpad>/unlinked-prs.json`). Use `master`, not `origin/master`, as the ref: it goes to the
GitHub compare API, not local git.

Sort each story into one of these, and propose an action for each:

| Situation | Proposed action |
|---|---|
| Code merged, story not Done | Ask the assignee or approver whether it can be marked Done (in the status post **[approve]**); transition it when they agree **[approve]** |
| Story is done once something is deployed (e.g. a backend) | Check the deployed state; propose Done, and removing any blocker link, once it's deployed **[approve]** |
| Waiting on code or project-team review | Name the people it's waiting on, for the status post |
| Merged PR with no story | Create an issue **[approve]**: fix version, current sprint, assignee = PR author, a remote link to the PR, "relates to" any other Jira key the PR names, then Done. Read the PR description before proposing the type: usually a Chore, but a Bug if the PR fixes a real problem in the app, even one first seen as a flaky test |
| Story has the fix version but isn't ready (no PR, or PR open) | Ask its owner whether it can wait for the next release; remove the fix version when they agree **[approve]** |
| PR and story connected, but the script missed it | Add a remote link to the PR on the story **[approve]** |
| Story Done, PR still open, PR not needed for the release | Keep the story Done, and move the PR to its own story **[approve]**: no fix version, a remote link to the PR, "relates to" the old story, the new key in the PR title, the old key reworded in the PR body, a comment on the old story, and a note in the release-status thread |
| Missing fix version | Ask; add it **[approve]**. A story with a merged PR in range belongs in the release unless there's a reason it shouldn't |
| Sprint suggests another release | Show the sprint; never move a story because of it |
| Script output looks wrong | Note it in the record, as a dev-templates fix |

Other rules:
- **"Docs only" PRs:** before calling a PR docs only, grep for how the changed files are used (env
  params, pinned shas, URLs), not just imports.
- **Stories with a functions, rules or index change:** check that the change was deployed where
  the story was tested before the story was approved. Compare the story's move to Done (from the
  Jira changelog) with when the change was first deployed. "Firebase deployables" gives only the
  latest deploy, which a later redeploy replaces, so a deploy time after the approval proves
  nothing either way. Find the first deploy from the deploy reports in Slack, the Cloud audit logs
  (`gcloud logging read` on the functions' UpdateFunction and CreateFunction calls), or the PR's
  author. A story approved before its change was deployed where it was tested wasn't tested: ask its tester
  to test it again once staging has it, with `firebaseEnv=staging` **[approve]**, in the status
  post.
- **Other repositories:** a story can have PRs in other repositories; the script labels them
  "(other repo)".
- **Jira keys in other repositories:** a key written in a PR in another repository links that PR to
  the story, which then shows up in triage. When writing PRs or comments elsewhere, avoid CLUE keys
  unless the link is wanted.
- **Codecov:** `codecov.yml` splits coverage into `client` and `scripts` checks. The `client`
  checks post only once every CI Regression upload has arrived, so they are missing on a PR
  without `run regression` or with a failed container; the Regression Label Check flags a client,
  Cypress, build or dependency change that has neither `run regression` nor `skip regression`. A
  red Codecov check is worth a look before calling a PR ready.
- **Jira REST:** the Atlassian connection covers issues but not versions. For anything else, write
  a small script in `scripts/local/` that reads the dev-templates `.env`.

**Status post in #clue-dev [approve]:** a new top-level message per round. It lists what's done
since the last post, then each open item with what it's waiting on and who. Show the draft, and
let the developer edit it. Updates between rounds, replies and nudges go in the latest status
post's thread.

Work the deadlines back from the release time. The project team's smoke test of the tag takes
half a day to a full day, and before it come the branch, its smoke test and the tag. So aim for
every story to be Done, reviews included, before the branch is cut, and ask for reviews by a time
that leaves room for that, not "by tomorrow afternoon" for a release that evening. This is a
planning target, not a gate: a story that isn't Done doesn't block the cut if its code is merged
(cutting.md). Some testers prefer to review on the branch or the tag; ask, and count that time
before the tag.

When the release needs other people's time soon (a same-day release that waits on reviews and a
smoke test), a full list buries the question. Make the first post ask only whether the people
whose time it needs can give it today, naming each and what's asked of them. A merge freeze can
go in it too. Once they've answered, the rest goes in the thread as its own post, previewed and
approved like any other **[approve]**.

Mention whoever has the next move:
- A PR whose author answered a review but hasn't re-requested it waits on the author, not the
  reviewer. The PR timeline (`gh api repos/{owner}/{repo}/issues/<n>/timeline`: `reviewed`,
  `committed` and `review_requested` events) shows this; "changes requested by" alone doesn't.
- A merged story that needs project team review and isn't there yet: ask the PR author to move it
  there, rather than tagging the reviewers. Chores and other internal work usually skip project
  team review; ask whether they can be marked Done (the triage table).
- A story already in project team review: tag its Project Team Approver. If none is set, ask the
  developer whom to tag.

Things change between drafting and posting, sometimes within minutes. Before drafting, read the
replies in the previous status thread, re-run the triage report, or at least list the fix
version's stories (people add stories to the version between rounds), and re-read the deployed
Firebase state ("Firebase deployables"). Right before posting, read the thread again, and re-read
in Jira the status of every story the post lists. If a post waits on an event (a merge, a branch), agree with the developer beforehand what to do
with stories that have moved on (for example, drop ones now Done without another preview); any
other change means a new preview.

**Merge freeze [approve]:** once the remaining work is known, propose to the developer a freeze in
the status post: no merges to master without checking with them until the release branch exists.
Others can still merge, so check merges since the last triage before cutting anyway (cutting.md).
The post that says the branch exists lifts the freeze.

When the next step waits on someone's reply, make sure something brings the work back: a
background timer within the session, or a reminder in the developer's self-DM for a later one.

## Deploy timing

Every PR that touches functions, rules, indexes or migration scripts (`scripts/migrations/`) should
carry a Deploy timing callout (see "Deploy timing" in `docs/deploy.md`). For a migration, the
timing is when to run it. Roll them up:

```bash
npx --prefix scripts tsx scripts/release-deploy-report.ts --unlinked-prs <scratchpad>/unlinked-prs.json
```

Run it from a checkout of the commit being released (master before the cut, the release worktree
after): which `shared/` files count as functions code comes from the current checkout. It gives
the strictest timing per part (`before`, `with` or `after` the client, or `none` for a migration
that needn't run), flags a part whose PRs
disagree, and gives a "to ask" list of PR authors missing a usable callout. When a part is mixed,
read each PR's reason before planning. Ask the authors **[approve]** for Slack or PR comments;
never fill in a timing yourself.

A timing can change after the PR merges, when the developer or the author decides the callout was
wrong. Edit the PR's callout **[approve]** so the deploy report picks up the new timing, record why
in the release record, and mention the change in the next status post. If someone other than the
developer wrote the PR, tell them too (a PR comment or a Slack reply), as part of the same
approval.

## Firebase deployables

What changed (after `git fetch`): `git diff --name-status <previous tag> origin/master -- firestore.rules database.rules.json
firestore.indexes.json firebase.json functions-v1 functions-v2 authoring-api shared`.

What's deployed (read-only; projects are `staging` = collaborative-learning-staging and
`production` = collaborative-learning-ec215):
- **Functions:** `npx firebase functions:list --project <project> --json`.
  `source.storageSource.generation` is the deploy time in microseconds, and
  `environmentVariables` shows each function's non-secret params. 1st-gen functions have no
  `storageSource.generation`; besides the v1 codebase, they include `chatTutorOnWrite` in
  functions-v2 and authoring-api's `api`. For those use
  `gcloud functions describe <fn> --project <project> --region us-central1 --format='value(updateTime)'`.
  Compare deploy times with `git log --first-parent <range> -- functions-v2 shared` to see which
  merges each project is missing. This compares times, not code, so a function deployed from an
  unmerged branch looks current; ask whoever deployed it when one is newer than you expect.
  A function that's deployed but isn't in the code being released, such as a new one deployed
  from an unmerged PR, stops a whole-codebase deploy from the release. With `--non-interactive`
  the deploy aborts before updating anything, and its error suggests `firebase functions:delete`
  commands; running one is a Google Cloud delete **[approve]**. Ask the function's author, and let
  the developer choose: wait for the PR to merge, or deploy the release's changed functions by
  name (cutting.md). Don't ask the author to deploy their whole branch instead: it may lack
  functions changes the release has.
  Production's 1st-gen functions are in codebase `default` on nodejs16, while staging's are in
  `functions-v1`; a `functions-v1` deploy to production needs a decision about that first.
- **Indexes:** `npx firebase firestore:indexes --project <project>`. Strip the implicit `__name__`
  field before comparing with `firestore.indexes.json`.
- **Firestore rules:** the Firebase Rules API (`releases/cloud.firestore`) with a gcloud token
  and the header `x-goog-user-project: <project>`; without the header it returns 403 asking for a
  quota project. A diff with only comment changes doesn't need a deploy.
- **RTDB rules:** `https://<instance>.firebaseio.com/.settings/rules.json`, with instances
  `collaborative-learning-staging-default-rtdb` (staging) and `collaborative-learning-ec215`
  (production). Deployed RTDB rules can include console-only rules that aren't in
  `database.rules.json`, so deploying from the repo would silently delete them. Compare first, and don't deploy RTDB rules unless the developer decides to.
- **Secrets:** `npx firebase functions:secrets:get <NAME> --project <project>` shows metadata only.

Look ahead too: list the open PRs (`gh pr list --state open`, then each one's changed files) and
recently pushed branches (`git for-each-ref --sort=-committerdate refs/remotes/origin`, then
`git diff --name-only origin/master...<branch>`) that change functions, rules, indexes, `shared/`
or migrations. Whoever tests one of them may deploy it to staging, and a feature branch that left
master before the release's own functions changes merged would put staging's functions back to
older code than the release needs. Tell their authors what the release has deployed, so they merge
master into the branch first **[approve]**, in a PR comment or the status post's thread.

Read the deployed state again every triage round, even when no Firebase files have changed:
other developers deploy too, for their own PRs. They don't always report it in #clue-dev, so also
search Slack, including DMs the developer is in, for deploy reports from the authors of PRs that
touch these parts.

Per part, work out: must it deploy, has it already, and when relative to the client. Check both
directions: the new client against the deployed part, and the *released* client against the new
part. Decisions come from the PR authors and the developer. An index deploy offers to delete
indexes that aren't in the file, and `--force` deletes them without asking, so never pass it.

A part whose strictest timing is `before` doesn't need to wait for release day, and has often gone
out already. Unless the deployed state above shows it is already live, deploy it while the release
is being prepared:
- to staging, then production, each part and project its own **[approve]**;
- from a separate worktree detached at `origin/master` (`git worktree add --detach ../<dir>
  origin/master` after a fetch), never the developer's checkout or a local branch that may hold
  unpushed or unmerged work;
- with the commands in "Staging Firebase" (cutting.md), using that checkout as `<worktree>`;
- then read each one back, as above, and compare it with that checkout;
- remove the worktree (`git worktree remove ../<dir>`) once nothing more deploys or runs from it.

A migration script marked `before` runs now too, but not with those commands: "Migration scripts"
in shipping.md says how, and what each timing means for a script.

That leaves only `with` and `after` parts for release time.

Also record the deploy **order**. The default is indexes (wait until they show Enabled), then
rules, then functions, then the client, and a part marked `after` deploys only once Release
Production has succeeded. Read each touching PR for its own order (a PR can ask for one function
to deploy before the rest).

## External dependencies

Check, and note in the record: portal launch parameters, token-service, report-service,
ForeverLearning, and curriculum units. For units, read the curriculum on GitHub `main` (what
production loads, `models-resources.concord.org/clue-curriculum/branch/main/<unit>/content.json`),
not a local clone.

For rules changes, write a UI test plan: rules only apply to portal launches, so name the units
that turn the feature on.

## Release notes

These and the pre-announcement can be finished after the release branch is made, while it's
tested; both must be done before the tag (cutting.md).

```bash
npm --prefix <dev-templates>/scripts run -s release-notes-jira CLUE <version>
```

Add `slack` for the Slack form, which already writes keys as links. Sections: Story → Features,
Bug → Bug Fixes, Chore/Task or label `under-the-hood` → Under the Hood.

Show the developer the full notes first and ask what they'd change, so every item gets a human
look, not just the ones you flag. Then review for jargon titles (`SPIKE:`, code identifiers),
near-duplicates, items in the wrong section, internal stories that belong under the hood, and
stories not yet Done. Propose fixes:
- **A blurb:** a `Blurb: …` paragraph at the end of the description replaces the title in the
  notes. A bug's blurb describes the fix; a story's describes the new capability. The script
  takes the first top-level paragraph that starts with `Blurb:`, wherever it is, so check the
  description doesn't already have one. Don't name a Jira key in a blurb: it isn't linked in the
  Slack notes, so the Jira bot posts a preview card for it. Describe the other story instead.
- **The `under-the-hood` label.**
- **The issue type:** the section comes from the type, so moving an item between Features and Bug
  Fixes means changing its type in Jira (a story logged as a bug, or the reverse).
- **Epic subheadings:** the script groups every section by epic. A subheading helps only when its
  epic has several stories, so ask the developer which sections to flatten (usually Bug Fixes and
  Under the Hood, where most epics have one or two). The script has no option for this, so remove
  those sections' epic lines by hand in the Slack posts and the GitHub release body.

The only way to leave an item out of the notes is to remove its fix version, which also changes
Jira's record of what shipped. Say so if the developer wants an item left out.

Apply the ones the developer approves **[approve]**, and read each one back. To add a blurb
without disturbing the description, use REST: get the description (ADF), append a paragraph, put
it back, then check the node count went up by one and the last node is the blurb. Don't rewrite
the whole description.

## Pre-announce in #clue [approve]

A top-level post, so projects running CLUE can prepare:
1. An intro line with the planned timing (day, and morning, afternoon or evening), and a
   one-sentence summary.
2. The `slack` release notes, with the sections the developer chose flattened.
3. "The GitHub release link will be added here when <version> is released."

Preview it in the developer's self-DM first. The Slack tool takes standard markdown, so convert the
script's Slack formatting: `*bold*` becomes `**bold**` and `_italic_` becomes `*italic*`. At
release, reply in this post's thread; Claude can't edit it.
