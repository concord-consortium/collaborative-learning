# Firebase functions

The functions are split into two folders `functions-v1` and `functions-v2`. This folder `functions-v2` contains the newer functions. We are hoping to incrementally migrate the legacy functions from `functions-v1` into this folder.

## Available Functions

Named below by their implementation name. Five of them are deployed under a `_v2` suffix — see the
re-exports at the bottom of `src/index.ts` — and the suffixed name is what clients invoke and what
the `deploy:` scripts target, so `getAiContent` is called as `getAiContent_v2`.

|Function|Purpose|
|--------|-------|
|_onUserDocWritten_|Monitors Firestore user documents for changes and updates the Firestore class documents with the networks of all of the teachers in these classes|
|_onAnalyzableTestDocWritten_, _onAnalyzableProdDocWritten_|Monitor Firestore user metadata for updates to documents that request AI analysis, and put them into the analysis queue. One each for the test and prod roots.|
|_onAnalysisDocumentPending_|Monitors the queue for documents to analyze, summarizes their text, and sends them to Shutterbug to create a screenshot of the document|
|_onAnalysisDocumentImaged_|Sends what the previous step produced to ChatGPT for analysis, records the summary it evaluated in `summaries/`, and creates a comment on the original document|
|_atMidnight_|Clears old Firebase roots for dev and qa instances|
|_onDocumentTagged_|Updates metadata documents with strategies as needed whenever a comment is made|
|_onCommentRated_|Records what people said about a document's comments on that document's summary, whenever a comment's ratings change or a rated comment is deleted. Never creates or deletes a summary; the analysis pipeline owns those|
|_postDocumentComment_|Posts a comment to a document in firestore, adding metadata for the document to firestore if necessary.|
|_postExemplarComment_|Posts a comment to a document in firestore that is labeled as being from the "exemplar user" (Ivan Idea).|
|_createFirestoreMetadataDocument_|Checks whether a specific commentable document exists in firestore and creates it if necessary.|
|_onClassDataDocWritten_|Summarizes a class's collected student and teacher work with an LLM whenever the scheduled task updates its document under `/aicontent`|
|_generateClassData_|Callable. Rebuilds a class-and-unit data doc on demand, which in turn triggers _onClassDataDocWritten_. The daily scheduled task normally does this; the callable exists so development and testing don't have to wait for it|
|_getAiContent_|Callable. Generates tile content from an LLM, given a client-supplied prompt plus the current summary of the class's work. Caches the response until the prompt or the summary changes|
|_chatTutorOnWrite_|Answers the AI chat tutor. Watches each conversation's `messages` subcollection, and on a student message assembles the context, calls OpenAI, and writes the assistant's reply back|
|_clueExport_|HTTPS. Serves CLUE documents, their history and their content to report-server's CLUE document export, one page per POST. Read-only and gated by a bearer; see [clueExport](#clueexport)|

## clueExport

report-server's CLUE document export (`/api/v1/reports/:id/clue/documents`, `/clue/history` and
`/clue/content`) reads CLUE's stores through this function, since report-server has no access to
them. report-server decides which owners a run covers; the function only walks the owners it is
sent, one page per POST, and answers `owners` with the group owners of a class's offerings.

- **Bearer.** Every request carries `Authorization: Bearer <token>`, checked against the
  `CLUE_EXPORT_BEARER` secret in constant time. A bearer sent as a query or body value is refused.
  The secret is shared with report-server's `CLUE_EXPORT_TOKEN` (the stack's `ClueExportToken`
  parameter) and nothing else. The function is deployed with a public invoker, so the bearer is the
  only gate.
- **Portals.** `CLUE_EXPORT_PORTALS` lists the portal hosts each project answers for (see
  `.env.example`). A request for any other portal is refused.
- **Read-only.** It runs as the service account `clue-export-reader@<project>.iam.gserviceaccount.com`,
  which holds only `roles/datastore.viewer`, `roles/firebasedatabase.viewer` and
  `roles/secretmanager.secretAccessor` on `CLUE_EXPORT_BEARER`, so a write is refused by IAM.

Before the first deploy to a project, create the service account with `roles/datastore.viewer` and
`roles/firebasedatabase.viewer`, create the secret with a fresh random value, a different one in
each project (`npx firebase functions:secrets:set CLUE_EXPORT_BEARER --project <project>`), and
grant the account `roles/secretmanager.secretAccessor` on it. After deploying, check that the
function runs as `clue-export-reader`.

To call it under the functions emulator, add `CLUE_EXPORT_BEARER=<any value>` to `.secret.local` and
set `CLUE_EXPORT_PORTALS` in `.env.local` (see `.env.example`).

The request checks run without the emulator (`test/clue-export-request.test.ts`); the walk runs
against it (`test/clue-export-emulator.test.ts`).

## Operations

Here are the basic development operations you can do after you cd into the `functions-v2` directory:

```shell
$ cd functions-v2
$ nvm use 22      # Recent version of node is required for these functions
$ npm install     # install local dependencies
$ npm --prefix ../shared ci   # ../shared has its own openai/zod; the build needs them
$ npm run lint    # lint the functions code
$ npm run test    # runs jest (unit) tests for the functions code (requires emulator, see below)
$ npm run build   # build the functions code (transpile TypeScript)
```

There is also a script, `src/categorize-docs.ts`, that uses the same procedure as _onAnalysisDocumentImaged_ to categorize a directory full of screenshots using ChatGPT. In order to use this, you would need to set an environment variable with the API key, as described in the comment at the top of that script.

## Runtime settings

Some behavior is read from Firestore when it is needed rather than from a Firebase parameter,
because parameters are read at deploy time and changing one means another `firebase deploy`.

|Document|Field|Effect|
|--------|-----|------|
|`analysis/settings`|`imagesEnabled`|`false` stops _onAnalysisDocumentPending_ calling Shutterbug. Any other value, a missing field, or a missing document means screenshots are taken as usual — the switch only ever turns them off.|
|`settings/chatTutor`|`learnNewSessions`|`true` starts each new ForeverLearning conversation on the Learn-based tutor, when `FL_LEARN_ASSIGNMENT_ID` is set. Any other value, a missing field or document, or a failed read keeps new conversations on the legacy tutor. A conversation with a legacy session stays on the legacy tutor; one pinned to Learn stays on its target until Learn closes its session, and is then routed like a new conversation.|

Flip them in the Firestore console; no deploy or redeploy is needed. `imagesEnabled` takes effect on
the next document analyzed, and is there for a Shutterbug that is failing or overloaded.
`learnNewSessions` takes effect on the next new conversation. Firestore rules deny clients
everything under `analysis` and `settings`, so only the functions can read or write them.

## Testing cloud functions

### Running tests locally (without running functions in the emulator)

```shell
$ npm run test:emulator         # start the firestore and database emulators
$ npm run test                  # run all tests in `functions` directory
```

To run `on-analysis-document-imaged.test.ts` you also need to create a `functions-v2/.secret.local` file with `OPENAI_API_KEY=[secret_key]`. You can get the key from 1password.

The chat tutor (`chatTutorOnWrite`) uses its own `OPENAI_TUTOR_API_KEY` secret — a separate key under its own OpenAI project so tutor usage is tracked apart from the comments/analysis functions. It does **not** read `OPENAI_API_KEY`, so having that one set is not enough. To exercise the tutor against the local emulator, add `OPENAI_TUTOR_API_KEY=[secret_key]` to `.secret.local` as well.

The tutor also reads its model from an `OPENAI_MODEL` param, which every other function hard-codes instead. It is a `defineString` with **no default**, so if you don't supply one the function sends `model: ""`, OpenAI rejects the request, and the conversation document ends up with `status: "error"`. Copy `.env.example` to `functions-v2/.env.local` and set a model there. It is config rather than a secret, so it is separate from `.secret.local`; both are gitignored by the `*.local` rule.

**Use `.env.local`, not `.env`.** `.env.local` is the one Firebase reserves for emulation and never deploys. The Firebase CLI also reads `.env` at deploy time, for whichever project is selected. The committed project file overrides it key by key, but any key that only `.env` sets is still deployed, to every function.

The deployed values are in the committed per-project files; see [Deploy-time params](#deploy-time-params).

**`AI_PROMPT_TEXT_LOGGING` — for the emulator, and off everywhere else.** The analysis pipeline always logs how many agreement entries and peer comments each related summary contributed; those are counts, with no text and nobody's id, and they are on everywhere. This param additionally logs the related-summary text *as it was sent to OpenAI* — the stored summary, the agreement counts sentence and the fenced peer comments together — so that a person can confirm that rated human comments arrive intact and separate from the counts. It writes what people in the class wrote about each other's work, so:

- Turn it `on` in `.env.local`, which the emulator reads and Firebase never deploys. **It must never be `on` in `.env` or in any `.env.collaborative-learning-*` file.** The project files set it to `off` only because the Firebase CLI asks for any param they leave out (see [Deploy-time params](#deploy-time-params)). No deployed environment needs it: the emulator runs the whole read path, and the one thing the emulator cannot check — that a composite index exists — shows in the count-only log line, not in the text.
- **It has no effect outside the functions emulator.** The code requires `FUNCTIONS_EMULATOR=true`, which the emulator sets itself, as well as the param. So setting the variable on a deployed project logs nothing; enabling it there would take a code change.
- It is read as exactly `on`. Absent, `off`, `true`, `ON` and everything else leave the text out. An unset param reads back as `""` at runtime rather than as its declared default, so absent is off by construction.
- Set it back to `off` in `.env.local` when the check is done, so the next emulator run is quiet.

In this approach the functions are running inside of Jest and they connect to the emulated Firestore and Realtime database services.

The tests use `firebase-functions-test`. This package does a little setup of environment variables so when the functions run they will connect to the emulator. This package also provides a way to mock some standard events and wraps the calls to the functions to emulate how they would be called in the cloud.  This is a simple and efficient way of testing the basic functionality without loading the function code into the emulator itself. The downside is that the functions are not responding to real events in Firestore or realtime database. If they are http functions they are not receiving the actual request event.

### ForeverLearning tutor backend

The tutor can route a conversation to ForeverLearning instead of OpenAI (`chatTutorProvider` in the
unit config, or the `chatProvider` URL param). ForeverLearning answers with one of two tutors: the
legacy tutor, and the Learn-based tutor of its "Concord CLUE" product, which new conversations
start on when the runtime switch `settings/chatTutor.learnNewSessions` is `true` (see "Runtime
settings" above). Between them they need three secrets and nine params, none of which the OpenAI
path reads:

| Tutor | Where | Name |
|---|---|---|
| Legacy | `.secret.local` | `FL_CONCORDCLUE_API_KEY` |
| Legacy | `.env.local` (emulator), the per-project files (deployed) | `FL_BASE_URL`, `FL_SOLUTION_ID` |
| Both | `.env.local` (emulator), the per-project files (deployed) | `FL_CATALOG_COMMIT`, `FL_PROTECTION_CLASSES`, `FL_PROTECTION_PATTERN_REFS` |
| Learn | `.secret.local` | `FL_LEARN_API_KEY`, `FL_LEARN_RETAINED_CREDENTIALS` (`[]` when no earlier target has pinned conversations or saved requests) |
| Learn | `.env.local` (emulator), the per-project files (deployed) | `FL_LEARN_BASE_URL`, `FL_LEARN_ASSIGNMENT_ID`, `FL_LEARN_MODE`, `FL_LEARN_COMPOSITION_HASH` |

A conversation that already has a legacy session stays on the legacy tutor, and new conversations
fall back to it whenever the switch is off or unreadable, so its settings stay in place. Both tutors
build their context from the same packet, so the catalog and protection params stay in place for
good. See `.env.example` for what each one means and a working set of values. An FL turn with
`FL_CATALOG_COMMIT` or the protection params unset fails the turn rather than sending an unprotected
packet (`buildEnvelope` refuses an empty answer-protection policy), so the failure is loud rather
than silent. With `FL_LEARN_ASSIGNMENT_ID` blank, new conversations stay on the legacy tutor, and
conversations already pinned to a Learn target, or with an unanswered request saved for one, cannot
continue unless that target's key is in `FL_LEARN_RETAINED_CREDENTIALS`; use `learnNewSessions` to
stop new Learn conversations instead. An OpenAI conversation is unaffected either way: the backends
are built as factories, so only the one a conversation is routed to is constructed, and a missing FL
key cannot break an OpenAI turn.

Every secret the tutor reads is declared in the trigger's `runWith({secrets: [...]})`, so each must
exist in a project before a deploy to it, or the deploy fails.

Conversation ownership, durable FL requests, the two tutors, delivery recovery and how to clear a
delivery that needs support are in [docs/fl-integration.md](../docs/fl-integration.md).

#### Notes

In the tests, the function cannot be imported normally. This is because the `firebase-functions-test`'s initialize function has to be called before the function code calls `initializeApp`. The standard practice for Firebase functions seems to be calling `initializeApp` at the module level not inside of the function body, so it will be called when the module is imported. The work around is to dynamically import the function. The docs for the `firebase-functions-test` use `require` to import the function, but we are trying to stick with the `import` syntax. The dynamic `import` syntax is asynchronous so it requires waiting, which means it can't be at the top level of the module. So the dynamic import of the function is inside of the test body. Typescript is able to track down the types for these dynamic imports. There is info about this approach in the code.

Because the tested functions are not responding to actual changes in the databases, it is necessary for the test to construct an event object that is then passed to the wrapped function. Additionally the database needs to be setup with documents before the test. The test has to make sure the event object is in sync with what is in the database.

`npm run emulator` and `npm run test:emulator` use a project name of `demo-test`. The `demo-` prefix is special and tells the emulator not to allow connections outside of itself. Without this project name being specified the emulator will use the project defined in `.firebaserc`, and will connect to the real version of any service that isn't being emulated.

That isolation is what you want for jest tests and for poking at documents in the emulator UI. It is the one thing you cannot have when a **browser** is driving the functions — see "Driving the functions from a browser" below.

### Running the functions in the emulator

```shell
npm run build
npm run emulator
```

This will load the built function code into the emulator. The only function we have so far is one that monitors Firestore docs for changes. So with the function running in the emulator you can manually change some docs and see if the function responds correctly.

To persist state between emulator runs, `npm run emulator` loads data from `functions-v2/emulator-data` when it starts, and saves data to the same location when it stops. It does this using the `--import` and `--export-on-exit` flags like so:

```
firebase emulators:start --project demo-test --import=./emulator-data --export-on-exit=./emulator-data
```

### Driving the functions from a browser

Some functions can only really be exercised by the app: `chatTutorOnWrite` answers a message that the chat tutor UI writes, and you want to see the reply arrive in the sidebar.

**`npm run emulator` does not work for this.** Start the emulator on the real project id instead:

```shell
npm run build
npx firebase emulators:start --project collaborative-learning-ec215 \
  --import=./emulator-data --export-on-exit=./emulator-data
```

Then load CLUE — from a dev server on the usual port — with the emulator params:

```
?appMode=qa&fakeClass=1&fakeUser=student:1&firestore=emulator&firebase=emulator&auth=emulator
```

For the chat tutor, add `&chatTutor` — units that don't set `chatTutorEnabled` show the launcher only when that param is present, and only for a student. Under `fakeClass=1` you also have to pick a group in the Join Group dialog before there is a document for the tutor to attach to.

**Why the project id has to match.** The client always initializes Firebase with the production project id; `useEmulator()` redirects the *host* it talks to, not the project it talks about. The functions emulator registers its triggers per project, so under `--project demo-test` the browser's write lands in a namespace where no trigger is watching. Nothing errors — the write succeeds, and the function simply never runs.

That failure is quiet and easy to misread: no console error, no functions log line, no change to the document. For the chat tutor it shows up as a typing indicator that spins forever, which looks exactly like a stale `lib/` from a skipped `npm run build`. If a browser-driven function seems dead, check the project id before you debug anything else.

The trade-off is the one the `demo-test` note above describes: on the real project id, any service you are not emulating will be the real one. Emulate all of them (the command above starts the full suite) and keep `appMode=qa` so nothing you create lands in production data.

## To deploy firebase functions

For a release, follow the `releasing-clue` skill (`.claude/skills/releasing-clue/`). It deploys
from a worktree at the release tag, which has the committed env files and nothing else.

To deploy from your own checkout, run `npx firebase use [project]` to select which firebase project
to deploy the functions to. There are two project aliases configured in `.firebaserc`: `production`
and `staging`.

Then run:
```shell
$ npm run deploy                        # deploy all functions
```

Before you deploy from your own checkout, make sure `functions-v2/` has neither of these:

- **`.env`.** The CLI loads it as well as the project file, so any key that only `.env` sets is
  deployed to every function.
- **An alias file such as `.env.staging` or `.env.production`.** The CLI refuses to deploy when both
  `.env.<projectId>` and `.env.<alias>` exist.

Deploy all of `functions-v2`, not a subset. Each function keeps the values it was last deployed
with, so a subset deploy leaves the other functions on older values.

### Deploy-time params

A `defineString` param (such as `OPENAI_MODEL`) gets its value when the functions are deployed, not
when they run. The Firebase CLI reads it from the `.env` files in this folder:

|File|Committed|Read by|
|----|---------|-------|
|`.env.collaborative-learning-ec215`|yes|deploys to production|
|`.env.collaborative-learning-staging`|yes|deploys to staging|
|`.env.local`|no (`*.local`)|the emulator only; never deployed|
|`.env`|no|every deploy, to any project — do not create it|

The emulator also loads the project file for the `--project` it runs under. Under
`--project collaborative-learning-ec215` (see "Driving the functions from a browser"), production's
values apply unless `.env.local` overrides them. Under `demo-test`, no project file is loaded.

The two project files are the record of what each project runs. To find out which model the tutor
uses in production, read `.env.collaborative-learning-ec215`. The project ids come from
`.firebaserc`.

The rules:

- A new deploy-time param goes into **both** project files, in the same commit as the code that
  reads it. `test/deploy-env-files.test.ts` fails until it does. Then a deploy never depends on what the developer has on their machine. If a file
  leaves a param out, the Firebase CLI asks for a value during the deploy, even when the param has
  a default; a non-interactive deploy fails instead. The CLI then writes the answer into the
  project file. Pressing Enter accepts the default, which for the `FL_*` params is `""`: it breaks
  ForeverLearning turns, or for `FL_LEARN_ASSIGNMENT_ID` silently stops new Learn conversations and
  strands pinned conversations, and unanswered first questions, that have no retained key.
- To change a deployed value, edit the project file, commit it, and deploy from that commit.
- Secrets never go in these files. They use `defineSecret` and Secret Manager (`.secret.local` for
  the emulator).
- What each param means is documented once, in `.env.example`. The project files carry only
  values. The test also checks that `.env.example` lists every param.
- `AI_PROMPT_TEXT_LOGGING` is `off` in both project files, which the test checks. Turn it `on` only
  in `.env.local`.

### Deploy Firestore indexes before the functions that query them

A query whose composite index is missing fails with `FAILED_PRECONDITION`. Callers here catch that
and carry on — the related-summaries lookup, for one, returns nothing and logs a warning — so
deploying in the wrong order does not break anything visibly. It quietly drops whatever the query
was for, one log line per run.

So when a change adds or alters an index in `firestore.indexes.json`, deploy the index first, wait
for it to finish building, and only then deploy the functions:

```shell
$ npm run deploy:firestore:indexes      # from the repo root
```

Two things about that command:

- **It deploys the whole file**, not the index you changed. Run
  `npx firebase firestore:indexes --project [project]` first and compare, so you know whether it is
  about to build an index over a large collection.
- **It asks whether to delete indexes that exist in the project but not in the file, and the answer
  is normally no.** One of them is usually the index serving the functions that are still deployed.
  Deleting an index is quick; rebuilding one is not, and every query needing it fails meanwhile.
  Never pass `--force` to it without first reading what it would remove.

"deployed indexes successfully" means the request was accepted, not that the index is ready —
creation is asynchronous and is logged only at debug level. Check the Firebase console, or run a
query that needs it: while it builds, Firestore says so in the error text.

**`summaries` currently carries two composite indexes on purpose.** They differ in one field: the
older one ends `numAiAgreements`, the newer one `numAgreements`. The related-summaries lookup moved
to `numAgreements` so a document can be found on ratings of human comments alone (CLUE-660), and the
older index is kept only so the functions already deployed keep working until the new one has been
built and the new functions verified. **Remove the `numAiAgreements` one in a follow-up, once that
is done** — it is the case the second bullet above warns about, where the index the deployed
functions depend on is the one the delete prompt offers to remove.

## Differences with functions-v1

- in `v2` the firebase-tools are a devDependency: it is not necessary to install them globally
