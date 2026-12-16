# Implementation Plan: Move the CLUE tutor to ForeverLearning's Learn-based API

**Jira**: https://concord-consortium.atlassian.net/browse/CLUE-833
**Requirements Spec**: [requirements.md](requirements.md)
**Status**: **In Development**

## Implementation Plan

### Source of the package code

Steps below bring in the package's files with `git apply --include`, then change them. The package is Terry Boyle's Dec 13 `clue-learn-client.zip` (SHA-256 `1aa8801d6380c841f66a115ac4c47b896c4bb5a6d4aef08f5aaa7c9c3980d91a`), attached to his #foreverlearning message of Dec 13; its `clue-learn-client.patch` has SHA-256 `33907cc55f719ee33a725f14f32939e8d4a2f40f4156bfaf5d65ba5cfeeb96c9`. It has no manifest, so the patch hash is the only check. The knowledge service's Dec 14 copy (`clue-learn-client.patch` from `concord_docs_read`, SHA-256 `201a7751bd04daf621ec78c7d1aee1802dbb90ee4eb73dbd25a09d8720aa6b24`) has the same 38 code files plus five docs and `.env` files; the routing step takes its `.env` files and the configuration and docs step its docs. Save both outside the repo and check them first:

```bash
ZIP="$HOME/Downloads/clue-learn-client.zip"          # Terry's Dec 13 attachment
PKG=$(mktemp -d) && unzip -q "$ZIP" -d "$PKG"
PATCH="$PKG/clue-learn-client.patch"
DOCS_PATCH="$PKG/clue-learn-client-dec14.patch"      # the knowledge service's copy, saved here byte for byte
sha256sum "$ZIP" "$PATCH" "$DOCS_PATCH"              # must match the three hashes above
```

Code files come from `$PATCH`; only the five docs and `.env` files come from `$DOCS_PATCH`.

**As built**: the Dec 14 copy could not be saved as a file (the knowledge service serves it only inline), so `$DOCS_PATCH` was not used. The three `.env` files were written by hand in the routing step with the four values in the table under "Functions configuration" (requirements), and the docs by hand from this plan in the configuration and docs step.

The whole patch passes `git apply --check` on master at `765bc4824` and `43c34c8b6`. Rebase the story branch onto master before the first step; `git apply --include` was checked to apply a subset of the Dec 11 patch cleanly, and none of the Dec 13 patch's 38 paths differ between the Dec 2 base and `765bc4824`.

This plan follows the requirements' resolved decisions: the audit release pin only, the reopen, refusal mapping and safety-level storage, no rules tests, no `firebase-test` override, the reopened conversation routed afresh, the guide's student lines, and the safety display in a follow-up.

---

### Shared Learn packet and stream verifier

**Summary**: Everything Functions and the browser both compile: the Learn context projection, the stream and native-packet verifiers, the release pin, the highlight binding, and the safety-level contract. Standalone, so it lands and is tested before anything calls it.

**Files affected**:
- `shared/fl-packet/learn-context.ts` (from the patch): a servo-mode conflict marks the tile's measurements unknown instead of throwing (R8a), and Servo Live Outputs are measured as well as Servo Demo Outputs (R8)
- `shared/fl-packet/learn-reference.json`, `learn-response.ts`, `learn-audit-release.json` (from the patch, unchanged)
- `shared/fl-packet/learn-highlight-response.ts` (from the patch): pins only the audit release
- `shared/fl-packet/sse.ts`, `shared/chat-tutor-highlight.ts`, `shared/chat-tutor-safety.ts` (from the patch, unchanged)
- `shared/fl-packet/learn-context.test.ts` (new)

**Estimated diff size**: ~400 lines

```bash
git apply --include='shared/chat-tutor-highlight.ts' --include='shared/chat-tutor-safety.ts' --include='shared/fl-packet/sse.ts' \
  --include='shared/fl-packet/learn-context.ts' --include='shared/fl-packet/learn-reference.json' \
  --include='shared/fl-packet/learn-response.ts' --include='shared/fl-packet/learn-audit-release.json' \
  --include='shared/fl-packet/learn-highlight-response.ts' "$PATCH"
```

`learn-context.ts`, inside the Dataflow tile loop, replaces the throw:

```ts
const tileMode = tile.content.outputConfig?.servoInputMode;
// A tile saved under another unit setting is described as unknown rather than guessed.
const mode = tileMode && capabilityMode && tileMode !== capabilityMode ? undefined : tileMode ?? capabilityMode;
```

(`display` is then `null` and `display_status` is `"unknown_mode"` for that tile, the code's existing unknown path.)

The node filter takes both servo outputs. A Live Output stores its value in degrees and shows percent in proportion mode, as the Demo Output does (`servoDisplayMessage` in `live-output-node.ts`):

```ts
const isServo = (node.type === "Demo Output" && node.options?.outputType === "Servo") ||
  (node.type === "Live Output" && node.options?.liveOutputType === "Servo");
if (!isServo || nodeTiles.get(node.id) !== 1) continue;
```

`nodeTiles` counts each node id across the workspace's Dataflow tiles, so a servo in a copied tile gets no measurement (R8b).

`learn-highlight-response.ts` keeps one pin and drops the v3 prose branch:

```ts
import auditRelease from "./learn-audit-release.json";

/** Throws unless the target is the one Learn release this code reads. */
export function assertSupportedLearnRelease(target: {mode: string; compositionHash: string}) {
  if (target.mode !== auditRelease.mode || target.compositionHash !== auditRelease.compositionHash) {
    throw new Error("Unknown CLUE release pin");
  }
}
```

The renamed function says what it now does; it no longer returns a boolean, because every supported release uses the native packet. `parseQuestStream` keeps its `presentationPacket` parameter as the package wrote it (callers pass `true`).

`learn-context.test.ts` starts with a `@jest-environment node` docblock: root Jest runs `shared/` under jsdom, which has no `structuredClone`, and `learnContext` calls it. It covers:
- A packet built with `projectDataflowTile` from a Dataflow tile holding a Servo Demo Output and a Servo Live Output, each sampled at 90: `proportion` gives `displayed_value: "50% rotation"` for both; `degrees` gives `"90°"` (R8).
- A `proportion` tile under a `degrees` capability gives `display_status: "unknown_mode"` and does not throw (R8a).
- `learnSetup(...).display_name === "Ada"` (R7).
- An over-cap workspace is replaced by a declared `workspace_over_cap` omission with `run_state` and measurements removed, and the input packet is not mutated.
- `parseQuestStream`: a `safety_update` to a higher level replaces the receipt's level and one to a lower level does not (R12a). The package tests this through `flChat` in the next step; a direct test here pins it at the verifier.

---

### Learn HTTP client in Functions

**Summary**: The native Learn client and the retained-credential parser, wired into the existing `flChat` so one reservation path serves both tutors. It reads the refusal codes (R11a), checks a refused session's status (R3a) and returns the safety level (R12a). No conversation reaches it yet: the provider is unchanged in this step, so a thrown `FlSessionClosedError` is only tested at the client.

**Files affected**:
- `functions-v2/src/chat/fl-learn-client.ts` (from the patch): uses `assertSupportedLearnRelease`; the prose-reply branch after the native packet is removed
- `functions-v2/src/chat/fl-learn-client.ts` also reports a status-classified HTTP failure as `FL_LEARN_HTTP_${status}`; refusals keep their ForeverLearning code (see Open Questions)
- `functions-v2/src/chat/fl-delivery-error.ts` (from the patch, unchanged): `FlSessionClosedError`
- `functions-v2/src/chat/fl-learn-config.ts`, `functions-v2/src/chat/fl-client.ts` (from the patch, unchanged)
- `functions-v2/test/chat-fl-learn.test.ts`, `functions-v2/test/chat-fl-learn-highlights.test.ts` (from the patch, moved to the audit pin)

**Estimated diff size**: ~540 lines

```bash
git apply --include='functions-v2/src/chat/fl-learn-*' --include='functions-v2/src/chat/fl-client.ts' \
  --include='functions-v2/src/chat/fl-delivery-error.ts' --include='functions-v2/test/chat-fl-learn*.ts' "$PATCH"
```

In `flLearnChat`, the post-stream block becomes:

```ts
try {
  if (response.type !== "text/event-stream") throw new Error("Expected SSE");
  const ending = intent.turn.path.endsWith("/end");
  const result = parseQuestStream(response.text, ending, sessionId, true);
  if (result.quest.mode !== intent.target.mode || result.quest.composition_hash !== intent.target.compositionHash ||
      result.quest.posture !== "guided" || result.quest.team_dialog) throw new Error("Wrong composition");
  const presentation = parseNativeCluePacket(result.parts.map((part) => part.text).join(""),
    ending ? null : JSON.parse(intent.turn.body).context);
  return {conversation: presentation.text, display: "", nativeHighlights: presentation.highlights,
    complete: true, displayComplete: true, sessionId, sessionEnded: result.session_ended, stopReason: result.stop_reason,
    safetyLevel: result.safety_status.level};
} catch {
  throw new FlDeliveryError("unknown", "FL_LEARN_RECEIPT_UNCONFIRMED");
}
```

The non-OK branch keeps the package's order (the refusal codes, then `DEVELOPER_OPERATION_REFUSED` with a `closed` status, then the status rule); only the last `throw` changes its code:

```ts
throw new FlDeliveryError([401, 403, 429].includes(response.status) ? "retryable" : "unknown",
  `FL_LEARN_HTTP_${response.status}`, response.status);
```

Test changes:
- Both suites' `target` becomes the audit release (`learn-audit-release.json`), and their fake streams carry a `clue.response_packet.v3` display packet, as `chat-fl-learn-highlights.test.ts` already does. The `test.each` over the v4, v5 and v6 pins becomes one test that a target with any other mode or hash is refused before a request is made.
- The prose expectation `"You found it.\n\nUse the device dropdown."` becomes the packet's `learner_message.text`.
- New: the reserved `serializedBody` for a Learn request contains neither `config.learnApiKey` nor any retained `apiKey` (R16).
- The package's refusal tests stay (the three refusal codes end `failed` with that code and status; `DEVELOPER_CAPACITY_LIMIT` on a 429 and an unreadable 403 stay retryable). Those two expect `FL_LEARN_HTTP_ERROR` and become `FL_LEARN_HTTP_429` and `FL_LEARN_HTTP_403`. `REQUEST_FAILED` is covered by the reopen suite in the next step.
- New: `DEVELOPER_OPERATION_REFUSED` throws `FlSessionClosedError` only when the status call answers `closed` for the same `session_id`; an unreadable or non-`closed` status leaves it retryable, and the status request carries the Bearer key to the configured base URL only.
- The three provider tests ("provider pins new Learn conversations…" and "provider forwards the safety level into the turn result" in `chat-fl-learn.test.ts`, and "provider forwards verified native highlights…" in `chat-fl-learn-highlights.test.ts`) need the patched `fl-provider.ts`, so they are cut from this step and added in the next.

---

### Route new conversations to Learn and pin them

**Summary**: The switch. The provider chooses Learn for a conversation with no session when the runtime switch (`settings/chatTutor` `learnNewSessions`, R6) is `true`, pins it, and keeps pinned and legacy conversations where they are; the drain reopens a closed Learn session once per message and writes each reply's safety level; the trigger declares the params and secrets and gets a 180-second timeout.

**Files affected**:
- `functions-v2/src/chat/tutor-settings.ts` (new): `learnNewSessionsEnabled`, the runtime switch
- `functions-v2/src/chat/fl-provider.ts` (from the patch): routing asks the switch through a new `learnNewSessions` provider argument, only for a conversation with neither a session nor a pin
- `functions-v2/src/chat/fl-client.ts`: `learnNewSessions` leaves `FlClientConfig`
- `functions-v2/src/chat-tutor.ts` (from the patch): drops `FL_LEARN_NEW_SESSIONS` (`defineBoolean` and the `learnNewSessions: flLearnNewSessions.value()` line), passes `learnNewSessions: () => learnNewSessionsEnabled(getFirestore())`
- `functions-v2/src/chat/provider.ts` (from the patch, unchanged)
- `functions-v2/src/chat/delivery-recovery.ts` (from the patch, unchanged): `reopenClosedSession`
- `functions-v2/src/chat/drain.ts` (from the patch; the `STALE_LOCK_MS` comment is rewrapped under 120 columns)
- `functions-v2/test/chat-learn-durability-emulator.test.ts`, `functions-v2/test/chat-drain-emulator.test.ts` (from the patch; the durability suite runs on the audit pin only)
- `functions-v2/test/chat-learn-session-reopen-emulator.test.ts` (from the patch): the fixture passes `learnNewSessions: async () => true`
- `functions-v2/test/tutor-settings-emulator.test.ts` (new): the switch's read rules and a flip between two conversations
- `functions-v2/test/tutor-reply.test.ts` (from the patch, unchanged)
- `functions-v2/test/chat-fl-learn.test.ts`, `chat-fl-learn-highlights.test.ts`: routing tests, and the three provider tests held back from the previous step, each provider built with `learnNewSessions: async () => true`; the safety-level one also asserts that its `chat` stub was called with `learn`, so it cannot pass on the legacy route
- `functions-v2/.env.collaborative-learning-staging`, `functions-v2/.env.collaborative-learning-ec215`, `functions-v2/.env.example` (written by hand; see "Source of the package code"): the four Learn params, in the same commit as the code that declares them, as `functions-v2/README.md` requires and `deploy-env-files.test.ts` checks; `.env.example` also carries their explanations here rather than in the configuration and docs step
- `functions-v2/test/deploy-env-files.test.ts`: both project files and `.env.example` name the mode and hash in `learn-audit-release.json`, so the pin and the params cannot drift
- `firebase-test/src/chat-tutor-settings-rules.test.ts` (new): a signed-in client can neither read nor write `settings/chatTutor` (R6)

**Estimated diff size**: ~780 lines, of which ~285 are the reopen suite as shipped, ~70 the runtime switch and ~40 the `.env` files and the rules test. If that is too large for one commit, the reopen (`delivery-recovery.ts`, the drain's `FlSessionClosedError` branch and the reopen suite) splits into its own commit after this one.

```bash
git apply --include='functions-v2/src/chat/fl-provider.ts' --include='functions-v2/src/chat/provider.ts' \
  --include='functions-v2/src/chat-tutor.ts' \
  --include='functions-v2/src/chat/delivery-recovery.ts' --include='functions-v2/src/chat/drain.ts' \
  --include='functions-v2/test/chat-learn-durability-emulator.test.ts' \
  --include='functions-v2/test/chat-learn-session-reopen-emulator.test.ts' \
  --include='functions-v2/test/tutor-reply.test.ts' \
  --include='functions-v2/test/chat-drain-emulator.test.ts' "$PATCH"
git apply --include='functions-v2/.env.collaborative-learning-staging' \
  --include='functions-v2/.env.collaborative-learning-ec215' --include='functions-v2/.env.example' "$DOCS_PATCH"
```

`tutor-settings.ts`, after `imagesAreEnabled` in `on-analysis-document-pending.ts`:

```ts
import {Firestore} from "firebase-admin/firestore";

// Read on every new conversation rather than from a param, so it flips in the Firestore console with
// no deploy. The default-deny rule keeps clients out of it. Only `true` turns Learn on: a missing
// field or document, any other value, or a failed read leaves new conversations on the legacy tutor.
export const chatTutorSettingsPath = "settings/chatTutor";

export async function learnNewSessionsEnabled(firestore: Firestore): Promise<boolean> {
  try {
    const settings = await firestore.doc(chatTutorSettingsPath).get();
    return settings.data()?.learnNewSessions === true;
  } catch (error) {
    console.warn("chat tutor settings unreadable; new conversations use the legacy tutor", error);
    return false;
  }
}
```

In `fl-provider.ts`, `FlProviderArgs` gains `learnNewSessions?: () => Promise<boolean>` and the routing becomes:

```ts
const learnTarget = parent.flProtocol === "learn-v1" ? parent.flLearnTarget :
  !parent.flSessionId && config.learn && await (args.learnNewSessions?.() ?? false) ? config.learn :
    undefined;
```

This runs inside `prepare`, so the switch is read only while a new request is prepared; a replayed request never reads it. The short-circuits mean a pinned or legacy conversation, or a project with no Learn target, never reads the document. A provider built without the argument (a test, a future caller) never opens Learn sessions. Once a turn is reserved its saved request decides the tutor (`prepared.request.learn`), so flipping the switch between a turn and its retry does not move that turn.

`chat-tutor.ts` drops the param rather than keeping it beside the document, so there is one switch; `deploy-env-files.test.ts` reads `declaredParams`, so the `.env` files in this commit carry the four Learn params and no switch.

`chat-tutor.ts` also stops a malformed retained-credentials secret from failing every ForeverLearning turn: it parses the secret through a helper (as built, `retainedLearnTargets` is exported from `fl-learn-config.ts`, beside the parser, so the routing test imports it) that logs a fixed line and returns `[]` on error, so only a turn that needs a retained key fails (as unconfirmed, through `learnCredential`), and legacy turns and turns on the default target go on:

```ts
function retainedLearnTargets(raw: string) {
  try {
    return readRetainedLearnTargets(raw || "[]");
  } catch {
    console.error("FL_LEARN_RETAINED_CREDENTIALS is invalid; retained Learn targets are unavailable");
    return [];
  }
}
```

A routing test builds the provider config through it with `"not json"` and sends a legacy turn and a default-target Learn turn, both of which complete.

`tutor-settings-emulator.test.ts` (emulator Firestore):
- `true` gives `true`; `false`, `"true"`, a missing field and a missing document give `false`.
- A `firestore.doc` that throws gives `false`, without throwing.
- A provider given `() => learnNewSessionsEnabled(db)`: a fresh conversation goes to legacy, the test writes `learnNewSessions: true`, and the next fresh conversation goes to Learn, with no new provider built (the flip takes effect without a redeploy).
- A Learn-pinned parent and a legacy parent route without any read of `settings/chatTutor` (a spy on `doc`).

`drain.ts`:

```ts
// INVARIANT: STALE_LOCK_MS must exceed the function's configured timeout (180s), or a still-running
// slow drain could be reclaimed by a racing trigger → two concurrent drains. If timeoutSeconds is
// ever raised, raise this above it.
```

`chat-learn-durability-emulator.test.ts`: the `test.each([false, true])` over the v3 and audit releases becomes the audit case alone, and `target` starts as the audit release, both where it is declared and in the `beforeEach` that resets it (which sets the v3 mode and hash as shipped). The fixture's `freshProvider` passes `learnNewSessions: async () => true`. Its `override` is a `Partial<FlClientConfig>`, used by both `f.ctx` and `f.retry`, so the switch becomes a separate fixture argument, and the retained-target case passes `async () => false` through it.

`chat-learn-session-reopen-emulator.test.ts`: the fixture's `ctx` builds a config without `learnNewSessions`, which the package treats as on; with the switch `true`-only its reopened conversations would go to legacy and the Learn cases would fail. The fixture passes `learnNewSessions: async () => true`, and the switch-off test's `{learnNewSessions: false}` config override becomes a separate `ctx` argument giving `async () => false`.

Routing tests added to `chat-fl-learn.test.ts`, each passing `learnNewSessions` explicitly (R1 to R4):
- Switch `true`, parent `{}`: the chat call carries `learn`, and `parentUpdate` has `flProtocol: "learn-v1"` and `flLearnTarget`; `JSON.stringify(parentUpdate)` contains neither `config.learnApiKey` nor a retained `apiKey` (R16).
- Switch `false`, parent `{}`: no `learn`; the request goes to the legacy config.
- Switch `true`, parent `{flSessionId: "old"}`: no `learn`.
- Switch `false`, parent pinned to Learn: `learn` with the pinned target.
- Switch `true`, `learn` unset (no `FL_LEARN_ASSIGNMENT_ID`): no `learn`.
- No `learnNewSessions` argument, parent `{}`: no `learn`.

---

### Browser: recheck Learn highlights and read the safety level

**Summary**: The browser side of native highlights: keep each highlight's document binding, show a button only while its Dataflow node still exists. `turnFromDoc` also reads a valid `safetyLevel` into `ChatTurn` (R12a); nothing renders it in this story.

The binding compares the highlight's `documentId` with a hash of the conversation's document id. Functions hashes the id of the document the trigger fired on, and the transport can resolve a conversation to its pre-ownership document (`legacyConversationId` in `firestore-transport.ts`), so the sidebar hashes the transport's resolved id, not the owned id it computed. `FirestoreTransport` gains a getter for it:

```ts
/** The parent document messages are written under: the owned id, or the pre-ownership id it resolved to. */
get documentId() {
  return this.resolvedConversationId ?? this.opts.conversationId;
}
```

and `chat-sidebar.tsx` computes `highlightDocumentId` from `transport.documentId`. Turns arrive only after the transport has resolved, so the value is current whenever there is a highlight to check.

**Files affected**:
- `src/components/chat-tutor/highlight-target.ts` (from the patch): reads `tileMap`, not `tiles`
- `src/components/chat-tutor/chat-sidebar.tsx`, `chat.tsx`, `turn-from-doc.ts`, `transport.ts` (from the patch); the sidebar hashes `transport.documentId`
- `src/components/chat-tutor/firestore-transport.ts`: the `documentId` getter; as built, `ChatTransport` declares it as an optional member, so the sidebar reads `transport.documentId` without a type check and its test's fake transport can supply one
- `src/components/chat-tutor/highlight-target.test.ts` (rewritten against a real document), `chat-highlights.test.tsx`, `turn-from-doc.test.ts` (from the patch)

**Estimated diff size**: ~200 lines

```bash
git apply --include='src/components/chat-tutor/chat-sidebar.tsx' --include='src/components/chat-tutor/chat.tsx' \
  --include='src/components/chat-tutor/turn-from-doc*.ts' --include='src/components/chat-tutor/highlight-target*.ts' \
  --include='src/components/chat-tutor/transport.ts' \
  --include='src/components/chat-tutor/chat-highlights.test.tsx' "$PATCH"
```

`chat.scss` is not included (requirements, duplicate CSS).

`highlight-target.ts`:

```ts
import { TutorHighlight } from "../../../shared/chat-tutor-highlight";

interface DocumentSnapshotSlice {
  tileMap?: Record<string, { content?: { type?: string; program?: { nodes?: Record<string, { id?: string }> } } }>;
}

/** A later unrelated edit does not invalidate a pointer; document and node identity do. */
export function currentTutorHighlight(highlight: TutorHighlight, documentId: string | undefined, snapshot: unknown) {
  if (highlight.documentId === undefined) return true;
  if (highlight.documentId !== documentId) return false;
  const tile = (snapshot as DocumentSnapshotSlice | undefined)?.tileMap?.[highlight.tileId]?.content;
  return tile?.type === "Dataflow" && tile.program?.nodes?.[highlight.objectId]?.id === highlight.objectId;
}
```

`chat-sidebar.tsx` computes `currentSnapshot` once per render and uses it in both `findHighlight` and the effect (the package calls `getSnapshot` a second time inside `findHighlight`). As built it reads the snapshot only when highlights are on and a turn carries a bound highlight, because reading it subscribes the sidebar to every document edit. `chat.tsx` also withdraws the hover or focus preview of a button hidden under the pointer (an unmounted button never fires its leave or blur), and renders no highlight row when every highlight in it is hidden.

`highlight-target.test.ts` registers Dataflow (`registerTileTypes(["Dataflow"])`, as `dc-dataflow-copy.test.ts` does), builds a `DocumentContentModel` from `src/plugins/dataflow/test-docs/dataflow-1-three-node.json` (a whole document whose Dataflow tile `2cLNVyjzmhF5Mij-` holds three nodes), and asserts true for that node, false after removing it, false for another document id, and true for a legacy highlight without `documentId`. Because it reads `getSnapshot` of a real document, a `tiles`/`tileMap` mismatch fails it. `firestore-ownership.test.ts`, where the legacy-resolution harness lives, checks that `documentId` is the owned id before resolution and for a new conversation, and the legacy id once an owner-matched legacy parent is found. `chat-sidebar.test.tsx` (the `Chat` component alone never hashes an id) renders a highlight bound to the hash of a legacy id over the same Dataflow fixture: its button shows, hides for another conversation, and hides and releases its pin once its node is deleted. `chat-highlights.test.tsx` checks that a hovered button that is hidden withdraws its preview.

---

### Student lines for refused and paused messages

**Summary**: The chat notice and the history line say why a message ended when Learn refused it or the student is paused (R11b). One function supplies the text to both the browser and Functions.

**Files affected**:
- `shared/chat-delivery.ts`: the three codes and the two lines as constants; `deliveryMessage(state, code?)`
- `shared/chat-delivery.test.ts` (new)
- `functions-v2/src/chat/fl-learn-client.ts`: `kLearnRefusals` is built from the shared codes plus `REQUEST_FAILED`
- `functions-v2/src/chat/delivery-recovery.ts`: `recordDeliveryFailure` passes `delivery.code`
- `src/components/chat-tutor/chat.tsx`: both `deliveryMessage(delivery.state)` calls pass `delivery.code`
- `src/components/chat-tutor/chat-recovery.test.tsx`: a failed delivery with each code shows its line, and Continue is still offered
- `src/components/chat-tutor/turn-from-doc.test.ts`: a resolved delivery notice written with a refusal line reads back as that line with " You chose to continue."
- `functions-v2/test/chat-learn-session-reopen-emulator.test.ts`: through the real drain and a fake Learn peer, each of the three refusals and a `REQUEST_FAILED` answered on the first request records a `failed` delivery whose notice text is its line (the existing failed line for `REQUEST_FAILED`); after Continue the peer sees no resend, and the next message carries a new idempotency key

**Estimated diff size**: ~130 lines

```ts
export const kPolicyBlockedCode = "DEVELOPER_POLICY_BLOCKED";
export const kMisusePauseCodes = ["DEVELOPER_MISUSE_COOLDOWN", "DEVELOPER_MISUSE_REVIEW_REQUIRED"] as const;
export const kPolicyBlockedMessage = "I can't help with that message. Try asking another way.";
export const kPausedMessage = "The tutor is paused for now. Tell your teacher.";

export function deliveryMessage(state: DeliveryState, code?: string): string {
  if (state === "failed" && code === kPolicyBlockedCode) return kPolicyBlockedMessage;
  if (state === "failed" && (kMisusePauseCodes as readonly string[]).includes(code ?? "")) return kPausedMessage;
  switch (state) {
    // the existing cases, unchanged
  }
}
```

The lines apply only to `failed`, the state the client gives these codes, so a stray code on another state keeps that state's wording. `shared/chat-delivery.test.ts` covers each code, a failed delivery with another code (the existing line), and a `retryable` delivery carrying a misuse code (the retry line). `fl-learn-client.ts` imports the codes rather than spelling them again, so the list that ends a message and the list that words it cannot drift apart.

---

### Functions configuration and docs

**Summary**: The per-project params, the example file and the docs that describe the ForeverLearning path and the runtime switch.

**Files affected**:
- `functions-v2/.env.example`: the explanations of the Learn params (the routing step brought in the names), with the two secrets named as belonging in `.secret.local`

As built, these docs were written by hand from this plan (see "Source of the package code"); the `.env` files and the `.env.example` explanations came in with the routing step.
- `functions-v2/README.md`: the ForeverLearning table gains the Learn params and secrets; the "one secret and five params" sentence is updated; "Runtime settings" gains a `settings/chatTutor` `learnNewSessions` row (only `true` turns Learn on for new conversations; anything else, a missing document or a failed read keeps them on legacy; pinned conversations are unaffected), and its closing sentence names `settings` beside `analysis` as denied to clients
- `docs/fl-integration.md`: a "Two ForeverLearning tutors" section (the switch, the pin, retained credentials, one open session per student and product, the reopen and how it is routed, the refusal codes that end as failed, and `safetyLevel` on assistant messages: a Learn reply always stores one, `unknown` when not evaluated, so an absent field means the legacy tutor or OpenAI and never `clear`) and Deploying and rollback lines for the Learn settings
- `docs/fl-integration.md` "Clearing a delivery that needs support": for a Learn reservation (`request.learn` in the saved snapshot), what to give ForeverLearning: the assignment id, the `X-User-Id`, the session id when there is one, and the setup and turn idempotency keys from the saved intent; and that a Learn reservation can have no provider receipt when dispatch failed. The reconcile-before-clearing rule is unchanged.
- `docs/unit-configuration.md`: `chatTutorHighlights` says Learn chooses highlights itself and buttons show only while the node exists; `chatTutorProvider` says `foreverlearning` may be answered by either tutor, chosen by the runtime switch

**Estimated diff size**: ~120 lines

```
FL_LEARN_BASE_URL=https://developers-api.foreverlearning.ai
FL_LEARN_ASSIGNMENT_ID=<from My APIs for this project's key>
FL_LEARN_MODE=clue-learn-audit-experiment-20261203
FL_LEARN_COMPOSITION_HASH=6193205ecec174a5a608a25e6be2dd540b618dfe64c85517cdcd06ec0cdc68df
```

`FL_LEARN_ASSIGNMENT_ID` is `62b9b9cc-91eb-485a-b07a-6a2ea7049abf` in both files, as in the Dec 14 package (one Concord CLUE product, a key per project); the staging test plan confirms it in My APIs. Until the switch is set, no conversation uses it.

`docs/fl-integration.md` "Deploying" also says that a malformed `FL_LEARN_RETAINED_CREDENTIALS` is logged and ignored, so only turns that need a retained key fail; that rotating the key on an unchanged target replaces `FL_LEARN_API_KEY` rather than adding a retained entry; that a later Learn release keeps the earlier release's pin until no conversation or saved request uses it; and that a new secret version takes effect only after a Functions deploy. "Checks" also lists `chat-fl-learn.test.ts`, `chat-fl-learn-highlights.test.ts`, `chat-learn-durability-emulator.test.ts` and `chat-learn-session-reopen-emulator.test.ts`.

The mode and hash also live in `learn-audit-release.json`; `.env.example` says they must match it, and `assertSupportedLearnRelease` refuses a mismatch on the first turn.

---

### Every step

- Wrap the package's lines to the 120-column limit, except in `shared/fl-packet/learn-response.ts`, which stays byte-identical (Open Questions). On the Dec 13 patch, ESLint reports 52 `max-len` warnings in `functions-v2` (49 in files this plan keeps) and 28 in the shared and browser files, 24 of them in `learn-response.ts`. Run `npm run lint:build` at the root for the browser files; it also warns that `learn-response.ts`'s `no-explicit-any` disable is unused, which stays with the verbatim file.
- After the last step, run every suite once on the branch: root `npm test`, the full `functions-v2` suite with the emulators (`functions-v2/README.md`), and `firebase-test` (`npm --prefix firebase-test ci && npm --prefix firebase-test run test:exec`). Jira asks for this after the package is applied; the per-step runs are only the suites each step touches.
- Run the comment audit from the global instructions on each commit; the package's comments that describe history (for example "Interim native prose contract") go with the code they describe.

## Open Questions

### RESOLVED: Judgment call: bring code in by applying the patch, or rewrite it
**Options considered**:
- A) `git apply --include` the package's files per step, then change them
- B) Write the code fresh from the contract

**Decision**: A. Terry asked that it not be built from the guide, the package is tested against Learn's receipts, and hash checks tie each step to the reviewed bytes.

### RESOLVED: Judgment call: absent `learnNewSessions` means off
**Options considered**:
- A) Only `true` turns Learn on
- B) Keep the package's `!== false`

**Decision**: A. A missing settings document is the state at install, and a provider built without the argument (a test, a future caller) should not open Learn sessions.

### RESOLVED: Judgment call: where the runtime switch lives
**Options considered**:
- A) `settings/chatTutor`, a new top-level document, read through a provider argument only for a conversation with neither session nor pin
- B) Read it in `chat-tutor.ts` on every invocation and pass a boolean, as the param was

**Decision**: A. The default-deny rule already covers a new top-level collection, so no rules change, and it is outside every `{root}/{rootId}/chatTutor` trigger path. Reading lazily keeps pinned and legacy turns, the common case, at no extra read, and a failed read cannot block their turns.

### RESOLVED: Judgment call: keep `learn-response.ts` verbatim
**Options considered**:
- A) Keep it as the package ships it, `presentationPacket` parameter included
- B) Drop the parameter now that every caller passes `true`

**Decision**: A. The file is a pinned copy of ForeverLearning's public verifier (its header names the upstream commit); keeping it byte-identical lets the next release's copy replace it wholesale.

### RESOLVED: Judgment call: keep the package's HTTP error classification
**Options considered**:
- A) Keep it: the refusal codes and `REQUEST_FAILED` failed, a confirmed closed session reopened, otherwise 401, 403 and 429 retryable, everything else unknown, an SSE `error` frame unknown
- B) Classify 402 separately (retryable, as Terry asked for the Activity Player)

**Decision**: A, with the status in the code. The refusal mapping is what `tutor-safety` prescribes for CLUE. For the rest, the states match the legacy client's `flResponseFailure`. A 402 (balance or key budget used up) ends `unknown`, so the student checks for the reply, which resends the same saved request: Learn accepted nothing, so that works once the balance is restored, as Retry would. The delivery record (`delivery-recovery.ts`) keeps `code` but not `httpStatus`, so the package's fixed `FL_LEARN_HTTP_ERROR` would make a 402 look like a 500; the status-rule code becomes `FL_LEARN_HTTP_${status}`, as the legacy client's `HTTP_${status}` does.

## Self-Review

### Commit reviewer

#### RESOLVED: Step two's suites need step three's provider
`chat-fl-learn.test.ts` ("provider pins new Learn conversations…", line 140 of the shipped file) and `chat-fl-learn-highlights.test.ts` ("provider forwards verified native highlights…", line 119) call `createFlProvider` and expect Learn routing, which only the patched `fl-provider.ts` provides. Applied as packaged, step two's commit would fail its own tests. Both tests move to the routing step.

### Test writer

#### RESOLVED: The highlight test needs a Dataflow tile it can build
A hand-built snapshot is what hid the `tiles`/`tileMap` mismatch, so the test builds a real `DocumentContentModel` from the existing `dataflow-1-three-node.json` document, which gives real node ids without writing node data by hand. Named in the step.

### Operator

#### RESOLVED: A placeholder assignment id would be committed
The config step showed `<from My APIs for this project's key>`. Committed as-is, `chat-tutor.ts` would build a Learn target from it and every new conversation would fail `prepareLearnIntent`'s UUID check once the switch is on. The step now commits the guide's id in both files, as the Dec 14 package does.

#### RESOLVED: The new suites were missing from the docs' test list
`docs/fl-integration.md` "Checks" names the emulator suites a reader should run; the three new suites are added there in the config and docs step.

### Senior Engineer

#### RESOLVED: The patch's long lines fail review, not CI
Lint reports warnings only, so CI passes, but many lines run past 120 columns (measured on Dec 13's patch in "Every step"). "Every step" now says to wrap them.

### Security Engineer

No findings: keys stay in Secret Manager and `.secret.local`, the R16 test covers the reservation, and the committed `.env` files carry only the assignment id, which is not a credential.

### Test writer (second pass)

Checked by applying the Dec 13 patch and this plan's routing change in a throwaway worktree on master at `43c34c8b6`, then deleting it.

#### RESOLVED: `learn-context.test.ts` cannot run under root Jest as written
A throwaway `shared/fl-packet` test of `learnContext` failed with `ReferenceError: structuredClone is not defined` (root Jest uses jsdom) and passed, all R7, R8 and conflict cases, with a `@jest-environment node` docblock. The step now requires the docblock.

#### RESOLVED: `exampleProgram` does not load
It is the legacy rete format (numeric ids, `inputs`/`outputs`); `DataflowContentModel.create({program})` throws an MST conversion error. `dataflow-1-three-node.json` loads as a `DocumentContentModel`, and the `tileMap` check returns true for its node where the package's `tiles` check returns false. The highlight test now uses it.

#### RESOLVED: The held-back provider tests need the switch
With `learnNewSessions` as a true-only provider argument, "provider pins new Learn conversations..." and "provider forwards verified native highlights..." failed; passing `learnNewSessions: async () => true` made both suites pass (36 tests), and the reopen and durability emulator suites passed with the fixture changes. Both fixtures take `Partial<FlClientConfig>` overrides, so the switch is a separate argument. Named in the step.

#### RESOLVED: R16's committed-parent check had no test
The requirements' Tests section checks the reserved request and the committed parent; the plan tested only `serializedBody`, and no package test looks at `parentUpdate` for keys. Added to the first routing test.

### Senior Engineer (second pass)

#### RESOLVED: Wrapping long lines contradicts keeping `learn-response.ts` verbatim
24 of the 28 shared and browser `max-len` warnings are in `learn-response.ts`, which the judgment call keeps byte-identical. "Every step" now exempts it and gives the measured counts.

#### RESOLVED: The stale "other way" section
Every requirements question it covered is resolved, so the section and the sentence pointing to it are removed.

### Operator (second pass)

#### RESOLVED: The Dec 14 package already writes the docs and `.env` files
The knowledge service's copy adds `docs/fl-integration.md`, `functions-v2/README.md` and the three `.env` files (they apply cleanly with `--include` on top of the code files) but describes `FL_LEARN_NEW_SESSIONS`. The config and docs step now starts from them and rewrites the switch, and the deploy notes add that the retained-credentials secret is parsed on every ForeverLearning turn and changes only with a deploy.
