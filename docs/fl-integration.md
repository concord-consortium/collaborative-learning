# FL integration reference: context, ownership and durable delivery

How CLUE's tutor conversations are owned, what each ForeverLearning (FL) turn carries beyond the
workspace, which of ForeverLearning's two tutors answers, how FL requests are made durable, and how
a failed turn is recovered.

## Conversation ownership from the first message

New conversations use an owner-bound id containing the full platform uid, its length, the class
and the existing workspace/problem/provider identity (`ownedConversationId` in
`shared/chat-ownership.ts`). This includes network-based workspaces; sharing a network/document
never grants access to another learner's tutor history. Rules compare the literal owner prefix with
the authenticated claim and reject all client parent creation: only the trigger creates a parent.
Recovery cannot establish a missing parent. Subsequent messages and controls must match the
parent's immutable uid, class and problem.

On opening the tutor, the client checks the canonical parent on the server, then the legacy
parent. An existing legacy conversation is reused only when all three owner fields match.
Its history, session, request numbering and recovery fence remain in place. A foreign, missing
or differently scoped legacy parent is not reused. A network/offline lookup failure is an error,
not permission to fork a fresh conversation; the lookup runs again on the next send or recovery,
which then attaches the listeners.

The backend checks ownership before taking the lock and again before provider dispatch. A queued
message whose owner fields differ from its parent's, with no saved request, is marked rejected, with
a generic owner-visible notice, and consumed without a provider call. A mismatched message that
already has a saved request stops the drain ("Reserved message ownership mismatch"): external
work or expense may exist and must not be erased or skipped automatically.

A client must use owner-bound ids to start a conversation; a conversation under a legacy id stays
reachable for its owner. The ownership checks apply to both tutor providers. Anonymous demo and
permissive QA/dev modes are test modes, not classroom isolation. A demo learner's id is built from
the demo name and the demo user, which the client chooses, so everyone previewing as the same demo
user is one learner to ForeverLearning: they share its memory and, on Learn, its one open session
(see "One open session per student" below).

## Current lesson and capabilities

Every ForeverLearning message snapshots the selected student-visible task in `activityContext`
and resolved application capabilities in `capabilityContext`, independently of workspace dirty
tracking. The backend maps these to optional `activity_context` and `capability_context` in
`clue.context_packet.v2`. Missing context is omitted; the previous message's value is never reused.
OpenAI conversations carry neither field.

Capability context has this versioned shape:

```json
{
  "schema_version": "clue.capability_context.v1",
  "dataflow": {
    "creation_tool_configured": true,
    "node_palette": ["Sensor", "Number", "Waves", "Math", "Compare", "Transform", "Hold", "Demo Device", "Live Device"],
    "demo_device_options": ["Light Bulb", "Gripper", "Advanced Gripper", "Fan", "Humidifier", "Servo"],
    "outputConfig": {
      "servoInputMode": "proportion",
      "allowedOutputTypes": ["Servo", "Grabber", "Gripper 2.0"]
    }
  }
}
```

This example shows VIBE's settings, not universal defaults. The builder imports the actual node
palette, Demo output catalog and Live output resolver. Palette and Demo lists use UI labels;
`allowedOutputTypes` uses the product's internal names. Known absent/malformed unit settings follow
the actual product defaults. An unavailable application configuration is unknown and omitted.
`shared/fl-packet/schema-conformance.test.ts` checks these fields against FL's capabilities schema,
`clue_context_packet_v2_capabilities_v1.schema.json`, when `FL_SCHEMA_DIR` holds it; an earlier v2
schema rejects them.

`creation_tool_configured` means the application toolbar includes Dataflow. It does not assert
edit permission, remaining tile capacity, connected hardware, a selected device or a successful
run. The node palette describes choices available when editing a Dataflow tile; it does not
describe placed nodes. Timer is absent from this build's palette but saved Timer nodes still load.
The Live output restriction does not erase an existing saved selection outside that restriction.
Both Demo and Live Servo use the application mode: proportion input 0..1, degrees input 0..180.
Stored tile `content.outputConfig` mirrors are preserved where valid, separately from current
application configuration. No synthetic tile is created for availability.

The Learn-based tutor also receives `clue_reference.measurements` (`shared/fl-packet/learn-context.ts`):
for each servo, the angle stored on the last run and the value its field shows. The tutor's description of
the Dataflow devices comes with the CLUE release on ForeverLearning's side, so the functions send no
device reference of their own (see "Deploying" below). That description is ForeverLearning's copy of
how CLUE's Dataflow devices behave, taken from
`src/plugins/dataflow/nodes/{demo-output-node,live-output-node,logic-node,timer-node}.ts`,
`src/plugins/dataflow/model/utilities/node.ts` and `src/plugins/dataflow/nodes/utilities/servo.ts`. A change
to how those devices behave (a new output type, a different clamp or display) needs a new Learn release
from ForeverLearning, so tell them when one ships.

Shared validation limits capability data to 4096 UTF-8 bytes, 20 unique names per list and 80
characters per name. Firestore rules enforce the FL-only shape and list lengths; the browser
and backend validate element content. Full context remains within 24576 bytes. Oversized workspace
omission preserves task, capabilities and protection declarations. These facts carry no policy
override or teaching-action authority.

## Two ForeverLearning tutors

A ForeverLearning conversation is answered by one of two tutors: the legacy tutor
(`FL_BASE_URL`, `FL_SOLUTION_ID`) or the Learn-based tutor of ForeverLearning's "Concord CLUE"
product (`FL_LEARN_*`). `functions-v2/src/chat/fl-provider.ts` picks one per turn:

- **The runtime switch.** A conversation with no session starts on Learn only while
  `settings/chatTutor.learnNewSessions` allows it; see "Runtime settings" in
  [functions-v2/README.md](../functions-v2/README.md#runtime-settings). The switch is global, and the
  Learn release describes every unit as computing and robotics with the Dataflow reference, so turn it
  on only where the units taught are Dataflow units. It does not stop a conversation that already
  has a Learn session. Under the `/dev`, `/qa` and `/test` roots a signed-in user may write a
  conversation's pin and session id, so only removing the Learn credential stops Learn turns there,
  but a pin with no session is refused, so no root can open a Learn session while the switch is off.
- **The pin.** The first Learn reply commits `flProtocol: "learn-v1"` and `flLearnTarget` (base URL,
  assignment id, and the mode and composition hash of the release that answered) on the parent.
  Every later turn of that conversation, and every retry of a saved request, goes to that target
  whatever the switch or the current `FL_LEARN_*` params now say, until Learn closes the session (see
  below). A conversation with a legacy session (`flSessionId` and no `flProtocol`) stays on the
  legacy tutor.
- **Retained credentials.** A pinned target is answered with `FL_LEARN_API_KEY` when it is the
  current target, and otherwise with its entry in `FL_LEARN_RETAINED_CREDENTIALS`, a JSON array of
  `{baseUrl, assignmentId, apiKey}`. Neither the parent nor the saved request ever holds a key.
- **The release.** With `FL_LEARN_MODE` and `FL_LEARN_COMPOSITION_HASH` empty, as the project files
  have them, a new conversation takes the release ForeverLearning assigns: the mode from the setup
  answer, and the hash from the setup answer when it names one, otherwise from the first reply's
  receipt. That pair becomes the pin, so a new tutor release reaches new conversations with no CLUE
  change, and a conversation keeps that release until Learn closes its session. With both set, every
  new conversation is held to that release. Either way the release must be one of CLUE's on Learn
  (`clue-learn-...`, `kCLUELearnFamily` in `shared/fl-packet/learn-highlight-response.ts`); a setup
  answer is checked only for what it names: a `composition_hash` must be a 64-character hash and
  match the pin when there is one, a posture must be `guided`, and an `output_contract` must be
  `clue.native.v1`; and every reply must pass `parseLearnCluePacket`, the reader for that contract. Anything else is refused before the question is sent (setup) or
  not shown to the student (receipt, and the message waits for Check for reply). Rolling a release
  out or back is ForeverLearning's step; `learnNewSessions` stays the off switch.
  `shared/fl-packet/learn-response.ts` is ForeverLearning's public stream verifier, pinned at the
  commit its header names: apart from that CLUE header, the changes it lists, and the eslint
  directives around the code, keep it identical to upstream, lint warnings included, so the next
  release's copy can replace it whole.
- **One open session per student.** Learn keeps one session open per student and product, so asking
  in another document or problem closes the session of the first. When a question is refused with
  `403 DEVELOPER_OPERATION_REFUSED` and `GET /v1/session/status` confirms the session `closed`,
  the drain drops that session and its saved request and sends the same message once more as the
  first of a new session, under the new-conversation notice (`kNewSessionMessage` in
  `shared/chat-delivery.ts`); if that session is closed too, the message waits for Retry
  (`FL_LEARN_SESSION_CLOSED`), and each Retry can reopen once more.
  The new session is routed like any new conversation, so it goes to the current target, or to the
  legacy tutor while the switch is off. If the status cannot be read or is not `closed`, the message
  waits for Retry. An `/end` for a session Learn already closed ends as `failed`
  (`FL_LEARN_SESSION_ALREADY_CLOSED`) and opens nothing. Each reopen costs a closeout, charged like
  a reply, and slows the first reply after it; the new session gets a short summary of the closed
  ones, not their messages. A session Learn deleted rather than closed never reports `closed`, so
  its message stays on Retry and "Start a new conversation" is refused while the saved request is
  pending; clear it as "Clearing a delivery that needs support" describes.
- **Refusals.** `DEVELOPER_POLICY_BLOCKED`, `DEVELOPER_MISUSE_COOLDOWN`,
  `DEVELOPER_MISUSE_REVIEW_REQUIRED` and `REQUEST_FAILED` end the message as `failed` with that
  code: the student gets Continue and the saved request is never resent. `DEVELOPER_POLICY_BLOCKED`
  and the two `DEVELOPER_MISUSE_*` codes get their own student line (`deliveryMessage` in
  `shared/chat-delivery.ts`).
- **Other HTTP failures.** 401, 403 and 429 are retryable; any other status, 402 (balance or key
  budget used up) included, is `unknown`. Both record `FL_LEARN_HTTP_<status>`. Check for reply
  resends the saved request under its idempotency keys, so a 402 succeeds once the balance is
  restored.
- **Safety level.** Each Learn reply stores its final level as `safetyLevel` on the assistant
  message (`unknown`, `clear`, `watch`, `warning` or `critical`); a reply that was not evaluated
  stores `unknown`. What a missing field means is in `shared/chat-tutor-safety.ts`. The chat panel
  does not show the level.
- **Early reply.** A CLUE release can send its reply as soon as Learn has checked it, several seconds
  before `quest_receipt` and `done` (the stream order is described at `releaseWatcher` in
  `functions-v2/src/chat/fl-learn-client.ts`).
  - **Where it goes.** Functions writes the reply at once, read by the same reader as the final one,
    as the assistant message `reply-<message id>` marked `early: true`. A later `safety_update` raises
    its `safetyLevel` (never lowers it). The chat panel shows it and stops showing that Ada is typing;
    the composer stays locked until the turn saves.
  - **When the turn saves.** Its commit replaces the early reply in place, with no `early`. It keeps
    the early reply's `createdAt`, so it stays above any question asked after it appeared, and, when
    both came from the same request, the higher of the two safety levels.
  - **Readers.** Until the turn saves, the reply is unconfirmed: anything that reads chat history as
    saved output (reports, research exports, analysis, memory) must skip `early: true`. Today the
    chat panel and the drain are its only readers; the panel's copy button copies what it shows.
  - **Failures.** A failure that can still be recovered keeps the early reply: replaying the saved
    request gives the same words, and the recovered reply replaces it whether or not Learn releases
    it early again. A failure that ends the message removes it, and the notice keeps the level it
    carried as `shownSafetyLevel`. An early reply that passed the session, safety-receipt and packet
    checks can still belong to a turn the complete stream refuses (a wrong composition, say). That
    turn is `unknown` and keeps the reply; if every replay is refused the same way, the reply stays
    beside the notice until support clears the delivery (see "Clearing a delivery that needs
    support").
  - **What shows nothing early.** A stream whose `display_complete` does not come before its
    `safety_status` (a release that does not send early), a reply the reader refuses, any other event
    out of place or malformed, and a closeout. Event types the watcher does not know are skipped, as
    the complete stream's reader skips them. An error writing the early reply never fails the turn,
    but the write runs inside the turn's network deadline, so one that stalls past it leaves the turn
    `unknown`.
  - **Cost.** A read and a write to show the reply, and another of each for every raise; the commit
    of a turn that saved its request reads `reply-<message id>` once, and so does a failure that ends
    the message.
- **Highlights.** With `chatTutorHighlights` on, Learn chooses highlights itself and binds each to
  the document it was asked about. A highlight whose tile or node the sent snapshot does not hold
  is dropped and the reply kept. The sidebar shows a button only while that document is the
  conversation's and the highlighted Dataflow node still exists.

## Setting up the Learn tutor in a project

- **Keys.** In the ForeverLearning console (workspace "Concord — CLUE production"), each Firebase
  project gets its own key on the "Concord CLUE" product, environment `live`, permissions `chat`
  and `sessions:read`. `sessions:read` is what lets the Functions Learn client read a session's
  status when a question is refused. Staging and production share the base URL and assignment id;
  Learn has no separate staging host.
- **Cost.** Every billable Learn turn and closeout costs 1 cent from the workspace credit, staging
  included. The console report's Key dropdown shows one key's turns and charges; "All live keys"
  adds CLUE and the Activity Player together.
- **Order, per project, staging first.** Create the key and the two secrets; commit the Learn params
  to `functions-v2/.env.<project>` with `settings/chatTutor` absent (the switch off); deploy as the
  release sets out; then, once that project serves the client release that shows Learn replies (on
  staging, `staging.html`), set `learnNewSessions` to `true`. To roll back, turn the switch off first
  (see "Deploying").
- **Trying it on staging.** Open a ForeverLearning unit from a branch or staging build with
  `firebaseEnv=staging`; without it the client writes to production Firebase. No test can judge the
  tutor's answers, so a person checks them: it says its name is Ada; over several turns it brings a
  student who changes the subject back to the lesson; on a percent-mode servo unit, a servo set to 50
  is explained as a proportion, not degrees; asking in problem A, then B, then A again answers in A
  under the new-conversation notice; deleting a highlighted node hides its button; with the switch
  off, a pinned conversation still answers on Learn while a problem not yet used starts on the
  legacy tutor. The parent's `flProtocol` and the key's report show which tutor answered.

## Durable FL requests

The drain supplies server-owned persistence tied to the exact source Firestore message path.
Before HTTP dispatch, a transaction writes the saved request, an immutable, versioned record, to
`chatTutorPendingRequests/{sha256(messagePath)}`. It includes the request identity, exact serialized
body, intended endpoint/solution/user, and the turn and trace to apply on success. It contains no
API key and no raw workspace: that is read again from the source message (or the parent's copy)
once the reply arrives, so a workspace near the browser's attachment limit still fits. The source
message and saved request are hashed; source mutation, corrupt storage, changed target or
body/argument disagreement fails before dispatch. Transaction retries may prepare more than once,
but only the committed saved request can be sent. The same transaction records the request as pending
on the parent and stores that receipt with the request, so a saved request always carries the
receipt a Retry checks.

The collection is outside client-writable QA/dev trees; the deny-by-default rules deny all
client access. `snapshotJson` is exempt from indexing. The bounded saved request must fit before any
external call. A failed attempt retains it. A retry uses the exact body and an `Idempotency-Key`
matching `context.envelope.trace.request_id` (for Learn, the setup and turn keys in `request.learn`,
derived from the assignment, the user and that request id), even for an opening that has not
returned a session id. The FL service decides whether to replay, reject or fence that identity.
CLUE does not create a replacement identity to bypass an error and does not interpret teaching
semantics.

The accepted assistant message records `sourceMessageId` and `providerRequestId`. The assistant,
session/turn update, cursor and saved-request deletion commit in one Firestore batch (see the commit
in `drain.ts`). OpenAI saves no request.

Each trigger invocation starts at most one new message. When more are queued, it releases the lock and
writes `drainHandedOffAt` on the next one, whose own trigger drains it with a fresh Learn network
budget instead of whatever the first invocation had left. A message that already has a saved request
is not touched, since that would change its source hash; the same invocation drains it instead.

`chatTutorPendingRequests` is one top-level collection for every root, so demo and qa failures leave
records beside production ones, and `clean-firebase-roots` does not reach it. Saved requests have no
expiry, deliberately: an expiry would delete a request before its outcome is known. A failed saved
request stays until its outcome is reconciled; do not delete one simply to force another
request. Tutor data, saved requests included, is not yet covered by `student-data-deletion`.

## Delivery recovery

Before dispatch, the parent and the saved request also record a pending delivery.
The browser shows waiting, then offers a check after its display deadline, which is 15 seconds past
the function's 120-second Learn network budget (`kLearnNetworkBudgetMs`). This deadline
does not cancel the request or prove failure. The five-minute stale-lock interval exceeds the
function timeout; a check cannot interrupt a running lock owner. A check made while
that owner holds the lock is not queued: the running invocation's own outcome normally settles the
delivery, and if the invocation dies instead, the next check after the lock goes stale is processed.

| Confirmed delivery state | Offered action | Backend transition |
| --- | --- | --- |
| 401, 403 or 429 rejection (other than a Learn refusal code or a confirmed Learn session close) | Retry saved message | Reuse the exact saved body and identity |
| Learn `403 DEVELOPER_OPERATION_REFUSED` on a question, with the session confirmed `closed` | None (automatic) | Drop the session and its saved request, add the new-conversation notice, and send the same message once as the first turn of a new session |
| `FL_NOT_DISPATCHED`: a failure before anything reached FL (no saved request) | Retry saved message | Build and save the request again; nothing was sent |
| Network/stream loss, pending/uncertain or other unclassified failure | Check for reply | Same exact request; no skip or new session |
| HTTP 422 with `CLUE_TURN_FAILED` | Continue conversation | Consume the failed sequence/cursor and drain queued genuine work |
| Conflicting identity, damaged saved request or a request it refuses | Support required | No client bypass; see below |
| Learn refusal (`DEVELOPER_POLICY_BLOCKED`, `DEVELOPER_MISUSE_*`) or `REQUEST_FAILED` | Continue conversation | Consume the failed message; the saved request is never resent |
| Learn `/end` on a session confirmed `closed` (`FL_LEARN_SESSION_ALREADY_CLOSED`) | Continue conversation | Consume the message; no new session |
| Completed response with `session_ended` | Start a new conversation | Clear session/trace/turn and the Learn pin, so the new conversation is routed by the switch, and resume queued work under a fresh identity |

For the legacy tutor, only HTTP 422 with `CLUE_TURN_FAILED` proves terminal failure; for Learn, the
refusal codes above, `REQUEST_FAILED` and `FL_LEARN_SESSION_ALREADY_CLOSED` do. An SSE error event,
even followed by `done`, and a generic 422 or 503 do not, so those stay fenced until a check of the
same key returns an outcome. CLUE does not infer closure from prose. `/end` without a confirmed
session fails locally before HTTP rather than inventing a closeout. Continue can then move on from
that explicit local failure.

Recovery buttons write immutable `kind: recovery` controls with an action and server-issued
recovery id. They are not learner prompts and never reach the model. Rules limit their shape;
server transactions validate ownership, the current delivery, source integrity and the transition.
Admin-only consumption markers and changing recovery ids make duplicate or delayed clicks stale.
Unknown work cannot be bypassed with a new user message. While a delivery is unresolved, its notice
shows only in the drawer's recovery panel, which a polite status region announces; once resolved,
the notice stays in the transcript as a system notice, including in copied text. A failed answer is
never an assistant success.

Continue applies the saved trace/turn and the source message's workspace, advances the cursor,
resolves the notice and deletes the saved request in one transaction. Lost local commit acknowledgements are checked
against the cursor before recording failure. A published failure is not written again by the
outer trigger, which could otherwise overwrite a new recovery invocation. Completed closeout
stops the queue until the explicit new-conversation action; history remains visible.

## Clearing a delivery that needs support

This covers a `blocked` delivery, a `retryable` `FL_NOT_DISPATCHED` delivery that fails the same
way on every retry (an oversized packet or a missing tutor user id), and an `unknown` delivery whose
"Check for reply" never resolves (an unclassified error, such as a 413, returned on every check). It is the "continue" transition
in `prepareRecovery` (`functions-v2/src/chat/delivery-recovery.ts`), done by hand.

1. Read `chatTutorPendingRequests/{sha256(source message path)}`, where the source message is the
   one the parent's `delivery.messageId` names.
   - **If it does not exist**, nothing reached FL: no FL check is needed, and `flTurn` must not
     change.
   - **If it exists**, take the request id from its `snapshotJson`
     (`request.context.envelope.trace.request_id`) or from the parent's `delivery.requestId`, ask
     FL for that request's outcome, and note the saved request's `parentUpdate` if it parses.
   - **For a saved Learn request** (`request.learn` in `snapshotJson`), give ForeverLearning the
     assignment id (`request.learn.target.assignmentId`), the `X-User-Id` (`request.userId`), the
     session id when there is one (`request.sessionId`), and the setup and turn idempotency keys
     (`request.learn.setup.key`, `request.learn.turn.key`). A saved Learn request whose dispatch
     failed may have no provider receipt.
   - Go on only if FL reports the request as answered, failed, or never received. If FL reports it
     pending or cannot say, stop: leave the delivery blocked and the saved request in place, and ask
     again later. An answered request's reply stays with FL; this procedure does not add it to the
     transcript.
2. Only while no drain holds the lock: in one admin transaction that re-reads the parent and the
   saved request and aborts if the parent's `status` is `"generating"`, its `delivery.id` changed, or
   the saved request's existence differs from step 1:
   - on the parent, delete `delivery` and `error`, set `status: "idle"`, and set
     `lastProcessedMessageId` and `lastProcessedCreatedAt` to the source message;
   - when a saved request existed, set `flTurn` and `flTraceId` from its `parentUpdate` (or, if that
     is missing, `flTurn` to the parent's value plus one), set `flContent` from the source message's
     `rightContent` when it is a non-empty string, and delete the saved request;
   - merge `{resolved: true, resolution: "continued"}` into `messages/delivery-<messageId>`;
   - when `messages/reply-<messageId>` is an early reply (`kind: "assistant"` and `early: true`),
     copy its `safetyLevel` into the notice as `shownSafetyLevel` and delete it: this procedure does
     not add the reply to the transcript, so a reply shown early comes down with it.
3. If the learner sent messages after the source message, start the drain for them: after the
   transaction commits, write a `messages` doc with `kind: "recovery"`, `provider: "foreverlearning"`,
   `action: "retry"`, the parent's `uid`, `context_id` and `problemPath`, any `recoveryId` (such as
   `"support-resume"`) and a server timestamp `createdAt`. With no delivery left, the trigger takes
   the lock, consumes the control as stale and drains the queued messages; the lock keeps it from
   running alongside another drain.

Advancing the turn after a dispatched request keeps the next request from reusing its
idempotency keys (`<trace>-t<turn>`, and the Learn keys derived from it).

One case is outside this procedure: a message with a saved request whose owner fields do not match
its parent stops the drain with "Reserved message ownership mismatch" and records no delivery. It
needs an engineer, since the saved request may represent FL work billed to another learner.

## Checks

Run focused browser/shared tests and backend tests serially (`--runInBand --watch=false`).
`chat-fl-durability-emulator.test.ts` runs the real Firestore transactions, drain, provider and
Functions HTTP client against a loopback HTTP fixture (project `demo-clue-fl-durability`) and makes
no model calls. `chat-fl-learn.test.ts` and `chat-fl-learn-highlights.test.ts` cover the Functions
Learn client, routing and the response packet. `chat-learn-durability-emulator.test.ts` and
`chat-learn-session-reopen-emulator.test.ts` run the same real drain against a loopback stand-in for
Learn, the second one enforcing Learn's one-open-session rule, and `tutor-settings-emulator.test.ts`
covers the runtime switch. `chat-fl-learn-early.test.ts` covers the early reply as the stream arrives, and
`chat-learn-early-reply-emulator.test.ts` how the drain shows, replaces and removes it.
`firebase-test/src/chat-tutor-settings-rules.test.ts` checks that clients
can neither read nor write `settings/chatTutor`.
`chat-drain-emulator.test.ts` uses an isolated project and a path outside the deployed trigger
pattern, so it is safe with the full local emulator stack. These are delivery tests, not proof of
hosted FL reconciliation or teaching behavior.

## Deploying

- Before rolling Functions back to a version without early replies, let running turns finish, then
  find any early reply that is left: the older version would add its reply beside one, or leave it
  in place after a failure. An early reply's message keeps its saved request until the turn saves, so
  list `chatTutorPendingRequests` and read `reply-<message id>` beside each one's `sourcePath`. The
  exception is a turn stopped while Learn's closed session was being reopened, which drops the saved
  request before saving the next: its conversation's `delivery` is `retryable` and names the message.
  For each early reply found, copy its `safetyLevel` onto `messages/delivery-<message id>` as
  `shownSafetyLevel` when that notice exists, then delete it.
- Deploy the functions while no tutor turn is generating: a turn the old code is part-way through
  would be resent by the new code under a new `Idempotency-Key`, so FL could answer it twice.
- Do not change `FL_BASE_URL` or `FL_SOLUTION_ID` while failed saved legacy requests exist: a saved legacy
  request whose saved endpoint or solution differs from the current configuration is refused as
  `blocked`. A saved Learn request carries its own target and is not affected.
- Create `FL_LEARN_API_KEY` and `FL_LEARN_RETAINED_CREDENTIALS` (`[]` to start) in a project before
  its first deploy that declares them, or the deploy fails. This holds even while `learnNewSessions`
  is off, so creating both in production is a precondition of the first production release that
  includes the Learn tutor. A new version of either takes effect only after a Functions deploy.
- A malformed `FL_LEARN_RETAINED_CREDENTIALS` is logged and read as no retained targets, so only
  turns that need a retained key fail. A new message in such a conversation is saved as not sent
  (`FL_NOT_DISPATCHED`) and shows Retry, which answers it once the target's entry is restored and
  Functions are redeployed. A saved request retried meanwhile stays on Check for reply, since an
  earlier attempt may have sent it.
- Rotating the key of an unchanged target replaces `FL_LEARN_API_KEY`; it does not add a retained
  entry. Revoke the old key only after a Learn conversation started under it has continued under
  the new one.
- A later Learn release needs no CLUE change while the mode and hash are empty, as long as it is in
  the `clue-learn-` family and on the `clue.native.v1` contract (see "The release" above). Pinned conversations and saved requests replay under their own release, and are refused
  if Learn answers them with another, so a release ForeverLearning retires must have no open sessions
  left on it.
- The functions send no Dataflow device reference (see `clue_reference.measurements` above).
  ForeverLearning supplies the device description with `clue-learn-audit-r2k-20261221` and with the
  older CLUE releases alike, so deploying Functions needs no release check for it.
- When the default target changes (another base URL or assignment) or `FL_LEARN_ASSIGNMENT_ID` is
  blanked, move the old target's key into `FL_LEARN_RETAINED_CREDENTIALS` until nothing is pinned to
  it and no saved request in `chatTutorPendingRequests` names it. A conversation's first question
  saves its target before the first reply writes the pin, so an unanswered first question needs the
  key too.
- Keep `FL_BASE_URL`, `FL_SOLUTION_ID` and `FL_CONCORDCLUE_API_KEY` while any conversation on the
  legacy tutor can continue. New conversations also fall back to the legacy tutor whenever the
  switch is off or unreadable, so these stay while that fallback exists. `FL_CATALOG_COMMIT`,
  `FL_PROTECTION_CLASSES` and `FL_PROTECTION_PATTERN_REFS` are read by Learn turns too and stay in
  place.
- To stop new Learn conversations, set `learnNewSessions` to anything but `true` rather than blanking
  the assignment. Pinned conversations stay on Learn (see "The pin" above), so keep the code, the
  Learn params and the keys in place until their sessions close, and remove a target's credentials
  only once nothing is pinned to it and no saved request names it.
- Do not roll Functions back to a build without Learn routing while any conversation is pinned to
  Learn or holds a saved Learn request.
- Roll the Learn client forward, not back, to a build that accepts only one named release. Such a
  build refuses, before contacting Learn, any saved request that names no release and any
  conversation pinned to a release it does not list, and its Check for reply and Retry repeat the
  refusal. It also requires a receipt with exactly seven keys, so a receipt with an added key
  leaves the turn unconfirmed even on its own release. Such a rollback is safe only once no
  conversation is pinned to another release and no saved request is waiting.
- Roll back only to a browser, rules and functions combination that still enforces ownership and
  handles recovery, never to a build without them and never with the rules alone. Old code cannot
  honor saved request identities or recovery fences, so reconcile outstanding saved requests and keep new
  work from dispatching first, and preserve recovery state and history; disabling the UI alone does
  not reconcile pending work.
