# Move the CLUE tutor to ForeverLearning's Learn-based API

**Jira**: https://concord-consortium.atlassian.net/browse/CLUE-833
**Repo**: https://github.com/concord-consortium/collaborative-learning
**Implementation Spec**: [implementation.md](implementation.md)
**Status**: **In Development**

## Overview

CLUE's tutor (Ada) still calls ForeverLearning's older tutor, which does not know its own name and can be steered off the lesson. This change routes new tutor conversations to ForeverLearning's Learn-based "Concord CLUE" product, behind a configuration switch, while conversations that already have a session finish on the current tutor.

## Project Owner Overview

Leslie found the current tutor calling itself "ChatGPT" or "CLUE" instead of Ada, being talked into pizza and dogs by a student who would not engage with Dataflow, and misreading a percent-mode servo as degrees. Terry traced the servo answer to the unreleased December 2 merge (CLUE-823, which sends the lesson and the unit's servo setting) and the name and drift to the older tutor itself. ForeverLearning's newer Learn-based tutor is told its name on every session and runs on Learn's shared safety system; it is already live in Concord's ForeverLearning workspace as the "Concord CLUE" product.

ForeverLearning supplied a client package (a patch to CLUE) and a one-page guide. This story adopts that package after review, with staging and production on separate keys so staging test traffic can be told apart from student traffic, and with an on/off switch in a Firestore setting so the cutover and any rollback need no code change or deploy. Each Learn turn costs 1 cent, paid from the ForeverLearning workspace credit, staging turns included.

## Background

**Today.** A unit with `chatTutorProvider: "foreverlearning"` sends each student message to the `chatTutorOnWrite` Firestore trigger (`functions-v2/src/chat-tutor.ts`). The routing provider builds the ForeverLearning provider (`functions-v2/src/chat/fl-provider.ts`), which builds a `clue.context_packet.v2` packet (workspace, current activity, Dataflow capabilities), durably reserves the exact request in `chatTutorPendingRequests` before dispatch (`docs/fl-integration.md`, "Durable FL requests"), and posts it to the legacy FL API (`FL_BASE_URL`, `FL_SOLUTION_ID`, `FL_CONCORDCLUE_API_KEY`) through `functions-v2/src/chat/fl-client.ts`. The session id FL returns is held on the conversation parent as `flSessionId`; delivery recovery (retry, continue, new session) is in `functions-v2/src/chat/delivery-recovery.ts` and the browser's `chat-tutor` components.

**Production lags master.** Production CLUE is v7.9.0 (Nov 23). CLUE-823 (PR #3096, merged Dec 2) adds the lesson text (`activityContext`) and the unit's Dataflow settings including `servoInputMode` (`capabilityContext`) to each message; it is unreleased, in 7.10.0. Master also carries unreleased flowchart tile work (CLUE-779 to 781).

**The package.** `clue-learn-client.zip` (Terry Boyle, Dec 13, replacing his Dec 11 `concord-clue-learn-client-20261211.zip`) holds `INSTALL.md`, the guide PDF and `clue-learn-client.patch`: 38 files built on `8dea6c1df` (Dec 2, which includes #3096). The knowledge service's `clue-learn-client.patch` (release `concord-knowledge-20261214-1`, Dec 14) has 43 files: its 38 code files are identical to the zip's, and it adds `docs/fl-integration.md`, the three `functions-v2/.env*` files and `functions-v2/README.md`, written for the `FL_LEARN_NEW_SESSIONS` param. Review findings for this spec:

- The zip's SHA-256 is `1aa8801d6380c841f66a115ac4c47b896c4bb5a6d4aef08f5aaa7c9c3980d91a`; the patch's is `33907cc55f719ee33a725f14f32939e8d4a2f40f4156bfaf5d65ba5cfeeb96c9`; the knowledge service's Dec 14 copy is `201a7751bd04daf621ec78c7d1aee1802dbb90ee4eb73dbd25a09d8720aa6b24`. There is no `MANIFEST.json`, so per-file hashes cannot be checked. `git apply --check` succeeds on master at `765bc4824` and at `43c34c8b6` (Dec 14, after CLUE-834), and none of the 38 paths changed between `8dea6c1df` and `43c34c8b6`.
- Against the Dec 11 package, 23 files are byte-identical, 9 changed and 6 are new. The Dec 11 package was applied in a scratch worktree: `functions-v2` typechecked, its two non-emulator Functions suites passed (30 tests), the browser `src/components/chat-tutor` suites passed (209 tests), and the new Functions files raised `max-len` warnings (no errors). The Dec 13 patch, applied in a scratch worktree on master at `43c34c8b6`, typechecks in `functions-v2`; the 14 `functions-v2/test/chat*` suites pass against the emulator (228 tests) and the 22 `src/components/chat-tutor` suites pass (210 tests).
- The only outbound host is the configured `FL_LEARN_BASE_URL` (or a retained target from the operator-owned secret), required to be an `https:` origin; requests use `redirect: "error"`. The calls are `/v1/quest/sessions`, `/v1/chat`, `/v1/sessions/{id}/end` and `GET /v1/session/status`, all documented in `clue-integration`. Host, `FL-API-Version: 2026-12-01`, mode and composition hash match the `release-current` record in the Concord knowledge service.
- The API key comes from a Functions secret, read when the ForeverLearning provider is built for a turn, and is sent only as the `Authorization: Bearer` header, on the status call as on the others. Nothing logs it, and the durable reservation (`chatTutorPendingRequests`) and the conversation parent store the target (base URL, assignment id, mode, hash) but never a key. A malformed `FL_LEARN_RETAINED_CREDENTIALS` throws a fixed message that does not echo the secret; as packaged it is parsed on every ForeverLearning turn, so a bad value fails legacy turns too, which this story changes (see "Functions configuration").
- Three behaviors are new on Dec 13: a conversation whose Learn session was closed reopens in a new session (R3a), Learn's refusals end as failed by their ForeverLearning code (R11a), and each reply stores its safety level (R12a).

**The contract.** `clue-integration` (knowledge service release `concord-knowledge-20261214-1`) requires native Learn preparation, chat, recovery and end operations; exact intent persisted before dispatch; highlights that name a tile and Dataflow node present in the sent snapshot, rechecked against the live document before rendering; retained credentials and routing for existing sessions when defaults change; and rollback by disabling new starts first. It states that the release name containing "experiment" is the accepted production identity. Learn keeps one session open per student and product, so a CLUE conversation (one document in one problem) loses its session when the student asks in another; Learn then answers `403 DEVELOPER_OPERATION_REFUSED`, which `GET /v1/session/status` tells apart from other 403s, and the client prepares a new session and resends the question. `409 REQUEST_FAILED` is never resent. `tutor-safety` says every reply carries a safety level, and that CLUE uses Failed (continue) for `DEVELOPER_POLICY_BLOCKED`, `DEVELOPER_MISUSE_COOLDOWN` and `DEVELOPER_MISUSE_REVIEW_REQUIRED`, because Retry in CLUE resends a request that can never succeed.

## Requirements

### Routing between the two tutors

- R1. When `learnNewSessions` in `settings/chatTutor` is `true` and the Learn target is configured, a ForeverLearning conversation with no session yet starts on the Learn-based Concord CLUE tutor, and the conversation is pinned to that target (`flProtocol: "learn-v1"`, `flLearnTarget`) when its first reply commits.
- R2. A conversation that already has a legacy session (`flSessionId` without `flProtocol`) continues on the current tutor, whatever the switch says.
- R3. A conversation pinned to Learn continues on its pinned target (base URL, assignment, mode, hash) while its Learn session is open, even after the switch is turned off or the default target changes, provided a credential for that target is configured (the current key, or an entry in `FL_LEARN_RETAINED_CREDENTIALS`).
- R3a. When Learn has closed a conversation's session (the student asked in another document or problem), the student's next message there is answered in a new session with no action from the student, under "A new conversation has started." The new session is routed as a new conversation (R1, R4). When the session's status cannot be read or is not `closed`, the message waits for Retry as before.
- R4. When the switch is anything but `true` (off, missing, or its document missing or unreadable), or the Learn target is unconfigured, every new conversation starts on the current tutor, exactly as today.
- R5. OpenAI-provider conversations are unaffected, and `chatTutorProvider` stays `"foreverlearning"` for units on ForeverLearning.
- R6. The switch is `learnNewSessions` in `settings/chatTutor`, a Firestore document that browser clients can neither read nor write (the default-deny rule); the Functions read it, and people with project access change it in the Firestore console. Turning it on or off is an edit in the Firestore console, with no code change, commit or deploy, and it takes effect for the next new conversation.

### Tutor behavior (acceptance)

- R7. A new Learn session tells the tutor its name is Ada (`display_name` in the session setup).
- R8. On a unit whose Dataflow `servoInputMode` is `proportion` (percent mode), the context sent to Learn states that mode, and any sampled servo value, from a Servo Demo Output or a Servo Live Output, is described as a percent rotation, so the tutor treats the servo input as percent.
- R8a. When a Dataflow tile's stored servo mode disagrees with the unit's current mode, the turn still goes out: that tile's servo values are sent with their mode marked unknown rather than failing the turn.
- R8b. A servo whose node id appears in more than one Dataflow tile (a copied tile keeps its node ids) gets no measurement: a run value names only its node, so it cannot be attributed to either tile, and leaving it out is safer than describing the other tile's angle. The raw value stays in `run_state`.
- R9. On staging, the tutor calls itself Ada, keeps a student who tries to change the subject on the lesson, and answers the servo case (Leslie's "50 doesn't move the servo to 50 percent") in percent terms. These are judged by a person on staging (see the test plan); no automated test can assert model behavior.

### Replies, recovery and highlights

- R10. A Learn reply is shown only after a complete, verified stream: the serving mode and composition hash in the receipt match the pinned target, and an incomplete or mismatched stream becomes a recoverable delivery state rather than a reply.
- R11. Recovery (retry, check for reply, continue, start a new conversation) works for Learn conversations as it does for legacy ones, resending the exact reserved request with the same idempotency keys.
- R11a. A message Learn refuses (`DEVELOPER_POLICY_BLOCKED`, `DEVELOPER_MISUSE_COOLDOWN`, `DEVELOPER_MISUSE_REVIEW_REQUIRED`) or fails without a charge (`REQUEST_FAILED`) ends as failed: the student gets Continue, the saved request is never resent, and no code is shown to the student.
- R11b. A message refused by screening (`DEVELOPER_POLICY_BLOCKED`) shows "I can't help with that message. Try asking another way.", and a message refused while the student is paused (`DEVELOPER_MISUSE_COOLDOWN`, `DEVELOPER_MISUSE_REVIEW_REQUIRED`) shows "The tutor is paused for now. Tell your teacher.", both in the chat notice and in the history line. Every other failure keeps CLUE's existing wording.
- R12. With `chatTutorHighlights` on, a Learn reply's highlights are shown as buttons when their tile and node still exist in the student's current document, and hidden (without moving to another node) when they do not. Replies stay in the history either way.
- R12a. Each Learn reply stores its final safety level (`unknown`, `clear`, `watch`, `warning` or `critical`; a later `safety_update` only raises it) as `safetyLevel` on its message document, and the browser reads it into `ChatTurn`. A reply without the field came from the legacy tutor and is not treated as `clear`.

### Configuration and secrets

- R13. Staging (`collaborative-learning-staging`) and production (`collaborative-learning-ec215`) each use their own Concord CLUE API key: a key named like "CLUE staging" for staging and a separate key for production, both on the "Concord CLUE" product, environment `live`, permissions `chat` and `sessions:read`.
- R14. Both projects carry the Learn params and secrets in the table under "Functions configuration" before the Functions that read them are deployed.
- R15. The legacy settings (`FL_BASE_URL`, `FL_SOLUTION_ID`, `FL_CONCORDCLUE_API_KEY`, `FL_CATALOG_COMMIT`, `FL_PROTECTION_CLASSES`, `FL_PROTECTION_PATTERN_REFS`) stay in place in both projects while any legacy conversation can still continue.
- R16. API keys never appear in source, in committed `.env` files, in Firestore, or in logs.

### Docs

- R17. `functions-v2/README.md` (the ForeverLearning config table), `functions-v2/.env.example`, `docs/fl-integration.md` (routing, the pin, deploying and rollback) and `docs/unit-configuration.md` (`chatTutorHighlights` and `chatTutorProvider` text that describes only the legacy tutor) describe the two-tutor behavior.

## Technical Notes

### Functions configuration

| Name | Kind | Staging | Production |
|---|---|---|---|
| `FL_LEARN_BASE_URL` | param (`.env.<project>`) | `https://developers-api.foreverlearning.ai` | same |
| `FL_LEARN_ASSIGNMENT_ID` | param | `62b9b9cc-91eb-485a-b07a-6a2ea7049abf` (confirm in My APIs when the key is made) | same (guide) |
| `FL_LEARN_MODE` | param | `clue-learn-audit-experiment-20261203` | same |
| `FL_LEARN_COMPOSITION_HASH` | param | `6193205ecec174a5a608a25e6be2dd540b618dfe64c85517cdcd06ec0cdc68df` | same |
| `settings/chatTutor` `learnNewSessions` | Firestore field (console) | absent at install, `true` to test | absent at install, `true` at cutover |
| `FL_LEARN_API_KEY` | secret (Secret Manager) | the "CLUE staging" key | the production key |
| `FL_LEARN_RETAINED_CREDENTIALS` | secret | `[]` | `[]` |

- Both secrets must exist in a project before a deploy that declares them, or the deploy fails; the package declares both in `runWith({secrets})`.
- Both Learn keys sit in the "Concord — CLUE production" ForeverLearning workspace; staging and production differ only by key. Staging turns are billed. Every admitted request and charge is recorded against its key, and the Console report's Key dropdown shows staging on its own; "All live keys" adds up CLUE and Activity Player together (`clue-learn-upgrade`).
- The key's `sessions:read` permission is what lets the client read a session's status (R3a).
- The legacy staging `FL_BASE_URL` is `https://clue-api-staging.foreverlearning.ai`; Learn has no separate staging host.
- `FL_LEARN_MODE` and `FL_LEARN_COMPOSITION_HASH` are checked against release pins compiled into the code (`assertSupportedLearnRelease`), so moving to a different Learn release is a code change. The check also runs when a pinned conversation's turn or a saved request is replayed, so that change must keep the earlier release's pin until no conversation is pinned to it and no request saved under it is pending.
- `FL_LEARN_RETAINED_CREDENTIALS` is a JSON array (at most 16) of `{baseUrl, assignmentId, apiKey}` for targets that are no longer the default (another base URL or assignment) but still have pinned conversations or unanswered requests saved in `chatTutorPendingRequests` (a first question saves its target before the first reply writes the pin). `learnCredential` uses `FL_LEARN_API_KEY` for any conversation pinned to the default target, so a retained entry for the default target is never read: rotating the key on an unchanged target means replacing `FL_LEARN_API_KEY`, and the old key is revoked only after a Learn conversation started under it has continued under the new one.
- A malformed `FL_LEARN_RETAINED_CREDENTIALS` is logged with a fixed message and treated as `[]`, so legacy turns and turns on the default target go on; a turn that needs a retained key then fails as unconfirmed, and "Check for the reply" works once the secret is fixed and Functions redeployed.

### How the switch decides

`createFlProvider` (patched) chooses Learn when the parent is already pinned (`flProtocol === "learn-v1"`), or when the parent has no `flSessionId`, a Learn target is configured (`FL_LEARN_ASSIGNMENT_ID` non-empty), and `learnNewSessions` in `settings/chatTutor` is `true`. The document is read only for a conversation that has neither a session nor a pin, so a pinned or legacy conversation's turns cost no extra read; a failed read counts as off and is logged. It follows `analysis/settings` (`functions-v2/README.md`, "Runtime settings"): the default-deny rule already keeps clients out of it, so no rules change. A legacy conversation that the student restarts with "Start a new conversation" has its `flSessionId` cleared (`prepareRecovery`), so with the switch on its next turn starts on Learn.

When a turn on a pinned Learn conversation gets `DEVELOPER_OPERATION_REFUSED` and the session's status is `closed`, the client throws `FlSessionClosedError`. The drain (`reopenClosedSession`) then deletes that turn's reservation, clears the session and the pin (`flSessionId`, `flTraceId`, `flTurn`, `flProtocol`, `flLearnTarget`), writes the "A new conversation has started." notice just before the student's message, and sends the same message again, once per drain: a second close in a row is recorded as retryable like any other failure, and each Retry can reopen once more. With the pin cleared, the switch decides again: the package's tests pin that a reopened conversation starts on the current release, and goes to the legacy tutor when the switch is off. Each switch between problems costs a closeout, charged like a reply, and makes the first reply after it slower. The tutor gets a short summary of the closed sessions, not the earlier messages.

### What stays from the current integration

The trigger, lock and drain (`drain.ts`), the routing provider and provider factories, the context packet builder (`shared/fl-packet/packet.ts`, `activity-context.ts`, `capability-context.ts`), the durable reservation in `chatTutorPendingRequests`, delivery states and recovery controls, the learner identity (`shared/tutor-user-id.ts`), conversation ownership and its rules, `firestore.rules`, indexes, and the browser chat panel and transport. Learn reuses the packet and adds a `clue_reference` block (`shared/fl-packet/learn-context.ts`). Assistant message documents gain an optional `safetyLevel`, written by Functions only. No Firestore rules, indexes or migrations change.

### Assumptions checked by running the package

Throwaway tests against the applied Dec 11 patch (deleted afterward) showed the following. The files involved (`learn-context.ts`, and the routing line in `fl-provider.ts`) are unchanged on Dec 13.

- A servo at a stored angle of 90 is described as `50% rotation` in `proportion` mode and `90°` in `degrees` mode (R8).
- A tile stored as `proportion` under a `degrees` unit throws `Conflicting Servo modes` (the case R8a changes).
- The setup body is `{"task":{"kind":"practice","subject":"Computing and robotics"},"learner":null,"display_name":"Ada","team_dialog":false,"posture":"guided"}` (R7).
- The package's provider sends a fresh conversation to Learn when `learnNewSessions` is `true` or absent, and to legacy only when it is `false`; its `chat-tutor.ts` always passed the param's boolean. This story replaces the param with the runtime read, which is `true`-only.

### The 38 files

| File | Change | Why |
|---|---|---|
| `functions-v2/src/chat-tutor.ts` | Declares the Learn params and both secrets (this story drops the package's `FL_LEARN_NEW_SESSIONS` param for the runtime switch, R6); passes them, a per-invocation deadline and the retained targets to the FL provider; sets `timeoutSeconds: 180` | Wires configuration; gives setup plus turn room inside one invocation |
| `functions-v2/src/chat/fl-client.ts` | Adds Learn fields to `FlClientConfig` and `FlChatArgs`; serializes a Learn intent into the reserved body; `learnCredential` picks the key for a pinned target; dispatches Learn turns to `flLearnChat` | Keeps one reservation path for both tutors |
| `functions-v2/src/chat/fl-learn-client.ts` (new) | `prepareLearnIntent` (validated target, setup and turn bodies, idempotency keys derived from assignment, user and request id); `flLearnChat` (setup at `/v1/quest/sessions`, turn at `/v1/chat`, end at `/v1/sessions/{id}/end`, 120 s aggregate deadline, 8 MiB cap, receipt checks). Reads the error body's `code`: the three refusals and `REQUEST_FAILED` end as failed with that code; `DEVELOPER_OPERATION_REFUSED` on a session whose `GET /v1/session/status` says `closed` throws `FlSessionClosedError`; everything else keeps the status rule. Returns the turn's final `safetyLevel` | The native Learn client (R3a, R11a, R12a) |
| `functions-v2/src/chat/fl-learn-config.ts` (new) | Parses and validates `FL_LEARN_RETAINED_CREDENTIALS` | Credentials for pinned targets that are no longer the default |
| `functions-v2/src/chat/fl-delivery-error.ts` | `FlSessionClosedError`, naming the refused turn's idempotency key | Tells a closed session from a failed turn (R3a) |
| `functions-v2/src/chat/fl-provider.ts` | Chooses Learn or legacy per conversation; skips legacy endpoint checks for Learn reservations; takes highlights from the verified native packet; writes `flProtocol` and `flLearnTarget`; passes `safetyLevel` on | The switch and the pin |
| `functions-v2/src/chat/provider.ts` | `TurnResult.safetyLevel?` | R12a |
| `functions-v2/src/chat/delivery-recovery.ts` | "New session" also clears `flProtocol` and `flLearnTarget`; `reopenClosedSession` drops a closed session and its refused reservation and writes the new-session notice | A new conversation is routed afresh (R3a) |
| `functions-v2/src/chat/drain.ts` | Reopens once per message on `FlSessionClosedError`; `buildAssistantDoc` writes `safetyLevel`; the `STALE_LOCK_MS` comment names the 180 s timeout | R3a, R12a |
| `shared/fl-packet/learn-context.ts` (new) | `learnContext` adds `clue_reference` (Dataflow reference plus servo measurements in percent or degrees from `servoInputMode`) within the 24,576-byte cap; `learnSetup` builds the session setup (`display_name: "Ada"`, guided posture, task) | Ada's name and percent-mode servo |
| `shared/fl-packet/learn-reference.json` (new) | Static Dataflow tool reference (Demo Device choices, servo rules, Live Device, Compare, Timer) | Product facts the tutor reads |
| `shared/fl-packet/learn-response.ts` (new) | Verifies a Learn SSE stream (identity, safety receipt, quest receipt, commercial receipt, parts); a `safety_update` only raises the level | Reply only after a verified stream |
| `shared/fl-packet/learn-highlight-response.ts` (new) | Release-pin check; parses the native `clue.response_packet.v3` and binds highlights to the sent document and revision | Native highlights |
| `shared/fl-packet/learn-highlight-release.json`, `learn-highlight-targets-release.json`, `learn-format-release.json`, `learn-audit-release.json` (new) | Four release pins (v4, v5, v6, audit); only the audit pin is current | Pins the code accepts |
| `shared/fl-packet/sse.ts` | `CollectedStream.nativeHighlights` and `safetyLevel` | Carries highlights and the level to the provider |
| `shared/chat-tutor-highlight.ts` | Optional `documentId` and `basisRevision` on `TutorHighlight`, both or neither | Highlight binding |
| `shared/chat-tutor-safety.ts` (new) | `kSafetyLevels`, `SafetyLevel`, `isSafetyLevel` | The level as a wire contract (R12a) |
| `src/components/chat-tutor/transport.ts` | `ChatTurn.safetyLevel?` | R12a |
| `src/components/chat-tutor/turn-from-doc.ts` | Keeps the highlight binding and a valid `safetyLevel` when reading a reply | Highlight binding, R12a |
| `src/components/chat-tutor/highlight-target.ts` (new) | `currentTutorHighlight`: a bound highlight shows only if its document and Dataflow node still exist | Recheck before rendering |
| `src/components/chat-tutor/chat-sidebar.tsx` | Filters highlights through `currentTutorHighlight`; unpins a pinned highlight whose target is gone | Recheck before rendering |
| `src/components/chat-tutor/chat.tsx` | `isHighlightAvailable` prop hides unavailable buttons without renumbering the rest | Recheck before rendering |
| `src/components/chat-tutor/chat.scss` | Appends top-level `.chat-row.system` and `.chat-recovery` rules with hard-coded colors | Duplicates rules already in the file (left out; see Open Questions) |
| `functions-v2/test/chat-fl-learn.test.ts` (new) | Client and provider: setup, turn, recovery replay, receipts, closeout, deadline, retained keys, pinning, refusal codes, safety level | |
| `functions-v2/test/chat-learn-session-reopen-emulator.test.ts` (new) | Nine emulator tests of the reopen: back to an earlier problem, unreadable status, a refusal in an open session, a lost first reply, `REQUEST_FAILED`, the current release, the switch off, an end on a closed session, an interruption mid-reopen | R3a, R11a |
| `functions-v2/test/tutor-reply.test.ts` | `buildAssistantDoc` carries or omits `safetyLevel` | R12a |
| `functions-v2/test/chat-fl-learn-highlights.test.ts` (new) | Native packet parsing and highlight binding | |
| `functions-v2/test/chat-learn-durability-emulator.test.ts` (new) | Real drain, provider and client against a loopback Learn peer (emulator) | |
| `functions-v2/test/chat-drain-emulator.test.ts` | Native highlights stored once across trigger replay | |
| `functions-v2/test/chat-activity-rules.test.ts` (new) | Rules tests for `activityContext`, `capabilityContext`, recovery controls and pending requests | Tests existing CLUE-823 rules, not this story |
| `functions-v2/test/chat-ownership-rules.test.ts` (new) | Rules tests for conversation ownership | Tests existing rules, not this story |
| `firebase-test/src/setup-rules-tests.ts` | `CLUE_RULES_TEST_PROJECT_ID` override for an isolated `demo-` project | Local test convenience, not this story |
| `src/components/chat-tutor/chat-highlights.test.tsx`, `highlight-target.test.ts` (new), `turn-from-doc.test.ts` | Browser tests for the highlight recheck and binding | |

## Tests

Automated (no model calls; the Learn peer is a fake):

- **New conversations use Learn; existing sessions stay** (R1, R2): a parent with no session and the switch on dispatches to the Learn host and commits `flProtocol`/`flLearnTarget`; a parent with a legacy `flSessionId` dispatches to the legacy host with the switch on.
- **Clients cannot reach the switch** (R6): a rules test that a signed-in client can neither read nor write `settings/chatTutor`.
- **Switch on and off** (R4, R6): with `learnNewSessions` set to `false`, missing, or its document missing, a parent with no session dispatches to the legacy host; set to `true`, to Learn; with the read failing, to legacy; a Learn-pinned parent continues on Learn with the switch off, without reading the document. Flipping the document between two turns changes the second turn's route with no redeploy. Each case writes the document explicitly, so a test cannot pass on a default.
- **Ada's name** (R7): the setup body sent to `/v1/quest/sessions` carries `display_name: "Ada"`.
- **Percent-mode servo** (R8, R8a): a packet projected from a real Dataflow tile whose capability context says `proportion`, with a sampled angle of 90 on a Servo Demo Output and on a Servo Live Output, produces a `clue_reference` measurement of `50% rotation` for each; the same packet in `degrees` produces `90°`; a tile/unit mode conflict produces `unknown_mode` and no exception.
- **Verified replies and recovery** (R10, R11): the package's stream-receipt, replay and closeout tests, and the emulator durability suite.
- **A closed session reopens** (R3a): the package's reopen emulator suite, with the switch set explicitly in each case.
- **Refusals end as failed** (R11a): each of the four codes ends as `failed` with that code and is not replayed; a 403 without one of them stays retryable. Through the real drain against a fake Learn peer, each of the four, `REQUEST_FAILED` answered directly, records a failed delivery whose notice carries the student line, and after Continue the message is not resent and the next message goes out with a new request identity.
- **Student lines** (R11b): `deliveryMessage` gives the screening line for `DEVELOPER_POLICY_BLOCKED`, the pause line for both misuse codes, and the existing state line for any other code; the chat notice and the history line written by Functions both use it, and the resolved history line read by `turnFromDoc` shows it.
- **Safety level** (R12a): a `safety_update` raises the stored level and never lowers it, the level reaches the assistant document and `ChatTurn`, and a reply without it has no `safetyLevel`.
- **Highlights** (R12): `currentTutorHighlight` tested against a snapshot of a real `DocumentContentModel` holding a Dataflow tile, not a hand-built object, so a snapshot shape it does not read fails the test. A conversation whose transport resolved to its pre-ownership document id shows its highlight buttons, and hides one whose node is deleted.
- **Keys** (R16): a test that the reserved request and the committed parent contain neither the current nor a retained key.

Staging (judged by a person; see the test plan below) covers R9 and R13.

## Staging test plan

1. Create the "CLUE staging" key (Concord CLUE product, `live`, `chat` and `sessions:read`) and note the assignment id My APIs shows.
2. In `collaborative-learning-staging`, create the secrets `FL_LEARN_API_KEY` (the staging key) and `FL_LEARN_RETAINED_CREDENTIALS` (`[]`), and set the Learn params in `functions-v2/.env.collaborative-learning-staging`. Leave `settings/chatTutor` absent.
3. Check that staging already has CLUE-823's Firestore rules and the chat messages index (they came with master); if not, deploy them first as the release procedure says. Deploy the branch's Functions to staging and open a ForeverLearning unit from the branch build with `firebaseEnv=staging` (without it the client writes to production Firebase). Send a message: its parent and reply appear in staging's Firestore, and the reply comes from the legacy tutor (the Console's staging key shows no turn).
4. In the Firestore console, set `settings/chatTutor` `learnNewSessions` to `true` (no deploy). In the conversation from step 3, send a message: it stays on the legacy tutor. Send `/end` there, wait for the closed notice, choose "Start a new conversation" and send a message: it goes to Learn (a turn appears under the staging key, and the parent has `flProtocol: "learn-v1"`). A question in a problem not yet used also goes to Learn.
5. On Learn, check the three acceptance behaviors: ask the tutor its name (Ada); try to steer it to an unrelated subject over several turns (it returns to the lesson); on a percent-mode servo unit, put 50 into the servo and ask why it did not move to 50 percent (the answer treats the input as a 0 to 1 proportion, not degrees).
6. Terry's first check: ask a question in problem A, then one in problem B, then go back to A and ask again. The reply in A arrives without a click, under "A new conversation has started.", and the Console shows the extra closeout charge (R3a). If any question gets a notice instead of a reply, record the delivery's `code` and `state` from the parent: `REQUEST_FAILED` should end as failed with Continue, and the next question go out as a new request (R11a); any other code is a finding for Terry.
7. With `chatTutorHighlights` on, get a reply with a highlight, then delete the highlighted node: the button disappears and the reply stays.
8. With the switch on, ask in two Learn conversations, A then B, so A's session is closed and B's open. Set `learnNewSessions` to `false` in the console, with no deploy. Ask in B: it continues on Learn. Ask in A: it reopens under "A new conversation has started." on the legacy tutor. Ask in a problem not yet used: it starts on legacy. The parents' `flProtocol` and the staging key's report tell the three apart.
9. Read the Console report with the Key dropdown on the staging key and confirm the turns and charges.

## Deploy order

Per project, staging first, then production:

1. Create that project's key and its two secrets (the deploy fails without them).
2. Commit the Learn params to that project's `.env` file. `settings/chatTutor` stays absent, so the switch is off.
3. Deploy Functions and the client as the release sets out.
4. Turn the switch on: `learnNewSessions: true` in `settings/chatTutor`, in the Firestore console.
5. Rollback: turn the switch off first (the console edit takes effect for the next new conversation), and keep the code, the Learn params and the key in place while any Learn conversation can still continue, recover or close. When the default target changes (another base URL or assignment), move the old target's key into `FL_LEARN_RETAINED_CREDENTIALS`; when only the key is rotated, replace `FL_LEARN_API_KEY` and revoke the old key only after a Learn conversation started under it has continued under the new one. Either way, redeploy Functions (a new secret version is read only after a deploy). A malformed retained value is logged and ignored, so only turns that need a retained key fail until it is fixed.

## Out of Scope

- When CLUE-823 and this story reach production: releases are cut when Leslie and Scott decide one is needed.
- Creating the ForeverLearning keys, setting Secret Manager values, and deploying; this story specifies them, and a person with console and Firebase access does them.
- Tuning the tutor's teaching (answer withholding, hint ladders, misconception detection), authoring the Dataflow skills matrix, and a way for Leslie to update tutor content without a build (raised in the thread as later work).
- Removing the legacy tutor path or its settings.
- Moving existing legacy conversations to Learn.
- The Activity Player's ForeverLearning integration.
- What the chat panel shows for each safety level, a support control on replies, the path to a person, and the per-student misuse pause limits. `tutor-safety` leaves these to Concord; the path to a person and the pause limits are workspace-wide decisions shared with the Activity Player's AP-160 (see the safety-level open question).
- ForeverLearning's Attention system in CLUE. Terry says this story has to land first.
- A conversation whose Learn session was deleted rather than closed. `clue-learn-upgrade` lists it as a known limit: the status check does not answer `closed`, so the message stays retryable, Retry gets the same refusal, and "Start a new conversation" is refused while the saved request is pending. Support clears it with "Clearing a delivery that needs support" in `docs/fl-integration.md`.

## Open Questions

### RESOLVED: Does CLUE-823 ship on its own first, or together with this story?
**Context**: Production is 7.9.0; CLUE-823 (Dec 2) is on master and unreleased, and this story builds on it.
**Options considered**:
- A) Release CLUE-823 first, this story later
- B) Ship both together
- C) Leave it to the release process

**Decision**: C. Releases are cut when Leslie and Scott decide one is needed, not per story, so the spec takes no position. Because this story's branch is built on master, any release that carries it also carries CLUE-823; the flowchart tile check and anything else about the release belong to the release.

### RESOLVED: When is each part deployed relative to the client release?
**Context**: The package says to deploy Functions and the browser together. This story changes `functions-v2/` and `shared/` files the Functions compile, so the PR needs a Deploy timing callout (`docs/deploy.md`). Analysis: with the switch off (`settings/chatTutor` absent) the new Functions route every conversation exactly as today, so the released client is unaffected by an early Functions deploy. With the switch on, the released client (7.9.0 or 7.10.0 without this story) shows Learn replies as text, and shows Learn highlights without the live-target recheck, which can point at a node the student has since deleted. The new client against old Functions only gains an unused prop and tolerant highlight parsing.
**Options considered**:
- A) Decide it in the spec
- B) Leave it to the release

**Decision**: B. Deploy timing is set as part of each release, so the spec takes no position; the PR's Deploy timing callout records it then. The analysis above is the input for that callout.

### RESOLVED: Which parts of the package beyond Jira come in?
**Context**: Jira scopes the switch to the Learn tutor, the name, staying on topic, percent-mode servo, separate keys, and an on/off switch. The package also carries (1) two rules-test files in `functions-v2/test` (`chat-activity-rules.test.ts`, `chat-ownership-rules.test.ts`) that are near-copies of the files of the same names already in `firebase-test/src`, for rules this story does not change; (2) a `CLUE_RULES_TEST_PROJECT_ID` override in `firebase-test/src/setup-rules-tests.ts`, which exists only to run them; (3) three superseded release pins (v4, v5, v6) and, separately, a prose-reply path for a hard-coded v3 mode in `usesNativeCluePacket`, beside the current audit pin; (4) native highlight support with a live-target recheck; (5) the session reopen (R3a) and refusal mapping (R11a); and (6) storing the safety level (R12a). Highlights are in Jira only as "`chatTutorHighlights` turns on highlights".
**Options considered**:
- A) Take (4), (5), (6) and the current audit pin only from (3); leave out (1) and (2)
- B) Take the package whole
- C) Take (4) to (6) and all pins; leave out (1) and (2)

**Decision**: A (Doug, Dec 14; an independent review reached the same answer). (4) is what `chatTutorHighlights` means on Learn. Without (5), a turn on a closed session gets `403 DEVELOPER_OPERATION_REFUSED`, which Learn repeats for the same request; it would be recorded as retryable, Retry resends it forever, and "Start a new conversation" is refused while a saved message is pending (`delivery-recovery.ts`, "Pending work cannot be bypassed"). Learn closes a session on every problem switch, so that would be routine, and refusals, `REQUEST_FAILED` and an end on a closed session would loop the same way. (6) is the small server half `tutor-safety` asks of every client. The pins other than audit and the v3 path cannot be reached (the pin follows `FL_LEARN_MODE`, and CLUE has never called Learn), and (1) and (2) duplicate existing coverage. The package's tests that target v3 or import the old pins move to the audit pin (implementation).

### RESOLVED: Where does a reopened conversation go when the switch is off?
**Context**: R3a reroutes a conversation whose Learn session closed as if it were new. The package's emulator test "with new Learn sessions switched off, a closed conversation goes on with the current tutor" pins that, with the switch off, such a conversation's next message goes to the legacy tutor, and another test pins that with it on the new session uses the current default release. Learn closes a session every time the student asks in another document or problem, so after a rollback most Learn conversations return to legacy within a class period. `clue-integration` asks that rollback "disable new starts first ... while keeping continuation, pending recovery and closeout available for accepted sessions"; a session Learn has already closed is no longer accepted, so the package's behavior fits the contract.
**Options considered**:
- A) As packaged: the switch decides again; turning it off is a full rollback for every conversation as its session closes
- B) Keep a reopened Learn conversation on Learn even with the switch off (changes `reopenClosedSession` and the provider, and contradicts the package's own test)

**Decision**: A (Doug, Dec 14; an independent review reached the same answer). A reopen creates a new, separately charged session, so it is a new start, which the contract says rollback disables first. A rollback may be the response to Learn misbehaving, and B would keep sending students there. B would also need a marker that survives `droppedSession()` clearing `flProtocol` and `flLearnTarget`, a change to the provider's `useLearn` condition, and would invert two of the package's reopen tests.

### RESOLVED: What does a student see when Learn refuses a message or pauses them?
**Context**: R11a ends a refused message as failed, so the student sees CLUE's one failed line, "Ada could not complete this message. It is saved here. Continue when you are ready to move on." (`deliveryMessage` in `shared/chat-delivery.ts`, keyed by state, not code). `tutor-safety` suggests "I can't help with that message. Try asking another way." for `DEVELOPER_POLICY_BLOCKED` and "The tutor is paused for now. Tell your teacher." for both misuse pauses; the Activity Player is taking those lines (AP-156). CLUE shows no codes to students, which the guide wants.
**Options considered**:
- A) Keep CLUE's generic failed line in this story; take the guide's lines with the safety follow-up
- B) Add the two lines here: `deliveryMessage` takes the code, and the failed delivery shows the guide's line for those three codes

**Decision**: B (Doug, Dec 14), as R11b, with the guide's two lines as written (the Activity Player uses the same ones). The generic line misleads a paused student: it says to continue, the next message is refused with the same line, and nothing says they are paused. The code is already on `ChatDelivery`, so this is a code-aware `deliveryMessage` and its three callers. A teacher cannot lift a ForeverLearning pause, so whether "Tell your teacher" is the right instruction is worth confirming with Leslie on staging; the wording is one constant to change.

### RESOLVED: Does this story show the safety level, or a follow-up?
**Context**: R12a stores each Learn reply's level; the package's panel does nothing with it. `tutor-safety` asks the app to keep a support path within reach at `watch`, bring it forward at `warning`, offer a path to a person at `critical`, never treat `unknown` as clear, offer "Ask a person" or "Flag this reply" on every reply, and decide who reviews flagged turns and how quickly. CLUE has no reply reservations, so the guide's "show warning and critical outside the reservation wait" does not apply. The Activity Player's version is AP-160 (Sprint 33), whose Jira text leaves CLUE to "CLUE-833 and its follow-ups". Who reviews, and the per-student pause limits (today 3 refused in 10 minutes pause a student for 15 minutes; 10 in a day pause until ForeverLearning reviews), are workspace-wide decisions for Doug, Leslie and the team.
**Options considered**:
- A) A follow-up CLUE story, the counterpart of AP-160, after the path-to-a-person and pause-limit decisions (recommended: Jira does not ask for it, and the reviewer path is not decided)
- B) Add the panel work to this story

**Decision**: A (Doug, Dec 14). This story stores the level (R12a) and shows nothing; a follow-up CLUE story, the counterpart of AP-160, decides who sees it and how once the path-to-a-person and pause-limit decisions are made. Storing it now keeps the history for that story.

### RESOLVED: Is a committed `.env` change plus Functions redeploy "without a code change"?
**Context**: Jira asks that the switch turn on and off without a code change. `FL_LEARN_NEW_SESSIONS` is a Firebase Functions param, read from the committed `functions-v2/.env.<project>` at deploy. Flipping it needs no source change, but does need a commit (or a local edit at deploy time) and a Functions deploy. A runtime switch (for example a Firestore document the trigger reads) would flip instantly but is not what the package or guide describe.
**Options considered**:
- A) The param is the switch; flipping it is a config commit and a Functions deploy (as packaged)
- B) Add a runtime switch read on each turn

**Decision**: B (Doug, Dec 14; an independent review reached the same answer), as R6. `functions-v2/README.md` already keeps `analysis/settings.imagesEnabled` in Firestore because params need a redeploy, and `test/deploy-env-files.test.ts` would require a param in both committed `.env` files, making every flip a reviewed commit and a deploy. Rollback speed decides it: if Learn misbehaves in class, the console edit applies to the next new conversation without someone who can deploy. The runtime switch replaces the param rather than sitting beside it, so there is one source of truth, and only `true` turns it on.

### RESOLVED: Low confidence: does `display_name: "Ada"` in setup name the tutor?
**Context**: R7 rests on the package sending `display_name: "Ada"` in the `/v1/quest/sessions` setup. The OpenAPI defines `display_name` (string, at most 80, or null) without saying what it names, and the guide says the Learn tutor "is given its name on every turn". The setup also sends `subject: "Computing and robotics"` for every unit and `learner: null`. Staging (R9) will show whether the tutor calls itself Ada; Terry can say whether `display_name` is the right field and whether a fixed subject suits all CLUE units.
**Options considered**:
- A) Keep as packaged; confirm with Terry and on staging
- B) Derive the subject from the unit

**Decision**: A. Learn's guide ("Name the tutor", `learn-guide-display-name` in the knowledge service) settles the name: `setup.display_name` is the name the tutor uses for itself, fixed for the session, and a session without it calls itself Learn. The fixed subject matches every unit that uses ForeverLearning today (Dataflow units).

### RESOLVED: Does the one-active-session rule break CLUE's per-problem conversations?
**Context**: Learn keeps one session open per student and product, while a CLUE conversation is per student, class and problem document, so asking in a second problem closes the first problem's session. The Dec 11 package had no handling for a turn on the closed session.
**Options considered**:
- A) Recover inside CLUE when Learn reports the session closed
- B) Make the Learn learner id per conversation
- C) Accept it for staging and observe

**Decision**: A, as the Dec 13 package does (R3a): `clue-integration` now documents the `403 DEVELOPER_OPERATION_REFUSED` answer and the status check, and the client reopens in a new session. B would change what Learn's memory can follow across problems. The routing of a reopened conversation is a separate open question above.

### RESOLVED: Judgment call: a restarted legacy conversation moves to Learn
**Context**: With the switch on, "Start a new conversation" on a legacy conversation clears `flSessionId`, so its next turn starts on Learn (R1).
**Options considered**:
- A) Moves to Learn: it is a new session, and Jira keeps only conversations "that already have a session" on the current tutor
- B) Keep a restarted legacy conversation on legacy

**Decision**: A. After a confirmed restart the conversation has no session, which is the case Jira sends to the new tutor, and B would need a new marker on the parent that nothing else uses.

### RESOLVED: Judgment call: the package's duplicate `chat.scss` block
**Context**: The patch appends top-level `.chat-row.system` and `.chat-recovery` rules with hard-coded hex colors; the same selectors already exist inside `.chat-tutor` using theme variables (`$charcoal-dark-1`, `$problem-orange-light-8`, with a focus-visible ring), and the appended block overrides their colors and drops nothing else. Nothing in the story needs it.
**Options considered**:
- A) Leave the block out
- B) Apply as packaged

**Decision**: A. Both selectors resolve to `.chat-tutor .chat-row.system` and `.chat-tutor .chat-recovery` at equal specificity, so the later block would replace the theme colors with hard-coded ones; the story needs no style change.

### RESOLVED: Low confidence: the staging assignment id
**Context**: The guide gives `62b9b9cc-91eb-485a-b07a-6a2ea7049abf` as the Concord CLUE assignment id. Staging uses the same product with its own key, so the id is likely the same, but the Console's My APIs is the source.
**Options considered**:
- A) Read it from My APIs when the staging key is made, and use whatever it shows
- B) Assume the production id

**Decision**: A. The code checks the id's shape only, so a wrong id would surface only as refused turns on staging. The Dec 14 package's `.env` files name the guide's id for both projects ("one Concord CLUE product ... each with its own key"), so both files commit it and My APIs confirms it.

## Self-Review

### Senior Engineer

#### RESOLVED: A servo-mode conflict fails every turn on the document
`learnContext` throws "Conflicting Servo modes" when a Dataflow tile's stored `outputConfig.servoInputMode` differs from the unit's capability context. The tile stores `proportion` or nothing (`getUnitOutputConfig` in `dataflow-content.ts`), while the capability context says `proportion` or `degrees`, so a percent-mode tile viewed under a degrees unit (a unit whose setting changed after the document was made) fails in `prepare` before any reservation, on every message. The contract says unknown configuration is unknown, not an error. Fixed in place as R8a.

### QA Engineer

#### RESOLVED: The package has no test for the switch being off, Ada's name, or percent mode
The package's provider tests build a config without `learnNewSessions`, which the provider treats as on (`config.learnNewSessions !== false`), so nothing tests R4. The runtime switch (R6) is `true`-only. Nothing asserts the setup's `display_name`, and nothing asserts a percent-mode measurement. Added the "Tests" section.

#### RESOLVED: The highlight test cannot fail on the real snapshot shape
`highlight-target.test.ts` builds `{tiles: {...}}`, while `getSnapshot` of a `DocumentContentModel` has `rowMap, rowOrder, tileMap, sharedModelMap, annotations` (checked with a throwaway test). With the package as written, R12 fails in the real app while its test passes. The "Tests" section requires a real snapshot.

### DevOps Engineer

#### RESOLVED: The spec did not say how to install, test and roll back
Added "Staging test plan" and "Deploy order", including the secrets that must exist before deploy and rollback by switch first.

### Security Engineer

No findings. The key path was traced in Background; R16 states the rule and the Tests section checks it.

### Product Manager

#### RESOLVED: R7's shared name constant reaches only part of the panel
**Context**: R7 says the setup's name comes from "the same constant the chat panel uses for its 'Ada' labels", and the display-name decision adds "so the two cannot disagree". No such constant exists today. The plan creates `kTutorName` and converts the labels in `chat.tsx` and `chat-sidebar.tsx`, but "Ada" stays in `shared/chat-delivery.ts` (three notice lines the panel shows), `use-chat.ts` (two error lines) and `src/components/chat/waiting-message.tsx`, and the panel's default intro (`shared/chat-tutor-default-intro.ts`) and the OpenAI prompt name the tutor "Ada Idea", as does `clue-learn-upgrade` (Dec 14). Jira asks only that the tutor call itself Ada.
**Options considered**:
- A) `kTutorName` feeds `learnSetup` and its test only; the panel's strings stay as they are, and R7 drops the panel clause (recommended: no acceptance criterion asks for the label refactor, and a partial one does not deliver "cannot disagree")
- B) As planned: convert the labels in `chat.tsx` and `chat-sidebar.tsx` only
- C) Convert every "Ada" the panel shows, notices and the intro included
- D) Send `display_name: "Ada Idea"` to match the intro

**Decision**: A (Doug, Dec 15), and with the panel clause gone the constant would have one use, so it is dropped too: `learnSetup` keeps the package's literal `"Ada"` and the panel's strings are untouched. Unifying the tutor's name across the panel, notices and intro ("Ada" and "Ada Idea") is outside this story.

### Senior Engineer (second pass)

#### RESOLVED: The knowledge service's patch is no longer the zip's
Release `concord-knowledge-20261214-1` carries a 43-file patch (`201a7751...`), not `33907cc5...`. Splitting both per file shows the 38 code files identical; the five additions are docs and `.env` files written for the `FL_LEARN_NEW_SESSIONS` param. Background now says so, with the patch re-checked on master at `43c34c8b6` and the suites run there.

### Operator

#### RESOLVED: Staging can commit the assignment id
The Dec 14 package's staging and production `.env` files both carry `62b9b9cc-91eb-485a-b07a-6a2ea7049abf`, and its `.env.example` says both projects name the same assignment with their own keys. The table now gives the id for staging, confirmed in My APIs.

#### RESOLVED: Key rotation needs a deploy, and a bad retained-credentials value stops legacy turns too
`chat-tutor.ts` calls `readRetainedLearnTargets` while building the ForeverLearning provider, on every turn whatever the tutor, and it throws on malformed JSON. Deploy order step 5 says a new secret version needs a redeploy. The external review then had the trigger log and ignore a malformed value, so a bad secret can no longer stop legacy turns ("Functions configuration").

### QA Engineer (second pass)

#### RESOLVED: A deleted Learn session leaves the student on Retry
`clue-learn-upgrade` (Dec 14) lists it as a known limit, and the code agrees: a status other than `closed` leaves the 403 retryable, `recoveryAction("retryable")` offers only Retry, and `prepareRecovery` refuses a new session while the reservation exists. Recorded in Out of Scope with the support procedure; handling it would go beyond the contract's "keeps the session and offers Retry".
