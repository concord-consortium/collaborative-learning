# Unit Configuration

## Top-level Unit Properties

```typescript
    code: "",
    abbrevTitle: "",
    title: types.string,
    subtitle: "",
    sections: types.maybe(types.frozen<ISectionInfoMap>()),
    planningDocument: types.maybe(PlanningDocumentConfigModel),
    lookingAhead: types.maybe(DocumentContentModel),
    investigations: types.array(InvestigationModel),
    supports: types.array(SupportModel),
    config: types.maybe(types.frozen<Partial<UnitConfiguration>>())
```

## [Deprecated] Legacy Top-level Properties now in `config`

If any of these properties are encountered at the top-level of the unit configuration then the code assumes it is dealing with a legacy configuration and the contents of the `config` property are ignored.

```typescript
    disabled: types.array(types.string),
    placeholderText: "",
    defaultStamps: types.array(StampModel), ==> renamed `stamps` within `config`
    settings: types.maybe(SettingsMstType),
    navTabs: types.maybe(NavTabsConfigModel),
```

## Unit-level `config` properties

These properties are configurable at the application (built into the code) or the unit level of the curriculum JSON.

`appName`: (string) used in application loading message, log messages, etc.

`pageTitle`: (string) displayed in browser tab/window title

`demoProblemTitle`: (string) used for demo creator links

`defaultProblemOrdinal`: (string) default problem to load if none specified

`autoAssignStudentsToIndividualGroups`: (boolean) disable grouping of students (e.g. Dataflow)

`defaultDocumentType`: ("problem" | "personal" | "group") which document a student starts in. "group" starts students in their group's shared document (teachers start in the problem document instead) and requires `groupDocumentsEnabled`. Applied on first visit; otherwise the last-opened document is restored. (Switching groups while a group document is open re-points it to the new group's document in any unit, independent of this setting.)

`defaultDocumentTitle`: (string) default title of personal documents (problem documents don't have user-assigned titles)

`docTimeStampPropertyName`: (string) used for displaying titles for documents

`docDisplayIdPropertyName`: (string) used for displaying titles for documents

`defaultLearningLogTitle`: (string) default title of learning log documents

`initialLearningLogTitle`: (string) overrides `defaultLearningLogTitle`; not clear why both are required

`defaultLearningLogDocument`: (boolean) whether to create an initial/default learning log document for each user

`autoSectionProblemDocuments`: (boolean) whether to automatically divide problem documents into sections

`documentLabelProperties`: (string[]) array of property names to use when constructing document labels

`documentLabels`: (object) terminology for referencing documents

`disablePublish`: (boolean or array) disables publishing documents of particular types or with particular properties

`enableHistoryRoles`: (array of "student" | "teacher" | "researcher") enable/disable showing the history-scrubbing controls for users in different roles

`copyPreferOriginTitle`: (boolean) configures naming of copied documents

`disableTileDrags`: (boolean) enable/disable dragging of tiles

`showClassSwitcher`: (boolean) show the class switcher menu for teachers

`supportStackedTwoUpView`: (boolean) whether to show one-up/two-up view icons in document title bar

`showPublishedDocsInPrimaryWorkspace`: (boolean) whether to show published (non-editable) documents in the editing workspace

`comparisonPlaceholderContent`: (string | string[]) comparison view placeholder content

`initiallyHideExemplars`: (boolean) Whether exemplars are hidden from students by default, becoming visible based on conditions

`navTabs`: (object) configuration of navigation tabs (document navigation UI)

`annotations`: ("all" | "none" | string[]) List of the types of annotations supported (eg "curved-sparrow") or "all" or "none". Currently any value other than "none" will be treated as "all".

`enableCommentRoles`: (array of "student" | "teacher" | "researcher") list of roles that can use the comments panel

`showCommentTag`: (boolean) must be true for any of the comment-tag functionality to be enabled

`commentTags`: (object) list of possible values for tagging in comments, mapping IDs to human-readable names, eg: `{ "user": "Who is it for?", "environment": "Where is it used?", ... }`

`aiEvaluation`: ("custom" | "categorize-design" | "mock") If set, enable the specified AI evaluation to run after document updates. "custom" allows the prompt to be specified with the `aiPrompt` property; "categorize-design" runs the original MODS unit categorization prompt (for backward compatibility); "mock" does not invoke any AI system but simply returns a fixed string for testing purposes.

`aiPrompt`: (object) Configures the prompt to use for "custom" AI evaluation.  There are several properties wrapped up here, an example setting is below. "systemPrompt" and "mainPrompt" are required. The "categories", if supplied, must be a subset of "commentTags" (see above):

```json
"aiPrompt": {
  "systemPrompt": "You are a master teacher.",
  "mainPrompt": "Below is a text summary of a student document and a picture of it. Either one may be absent. Please evaluate and categorize it.",
  "categorizationDescription": "Categorize the document based on its content.",
  "categories": ["user", "environment", "form", "function"],
  "keyIndicatorsPrompt": "What are the key indicators that support this categorization?",
  "discussionPrompt": "Please provide any additional information."
}
```

**What each prompt produces.** The AI is asked for up to three things, and each one is requested only if the prompt fields behind it are present:

| Asked for | Requires | Where it ends up |
|---|---|---|
| `discussion` | `discussionPrompt` | the first half of the comment |
| `keyIndicators` | `keyIndicatorsPrompt` | the rest of the comment, after "Evidence:", joined by commas |
| `category` | `categorizationDescription` **and** a non-empty `categories` | the document's tag, which the Sort Work view groups by |

So the comment is built from `discussion` and `keyIndicators` only. **A unit with neither `keyIndicatorsPrompt` nor `discussionPrompt` produces an empty comment** — the evaluation still succeeds and still tags the document, and the student gets a tag with no text. Nothing on the server stops this: the only check rejects an `aiPrompt` that asks for nothing at all, and asking for `category` alone satisfies it.

The authoring interface is what prevents it, and it only lets you blank `discussionPrompt`. Doing that is how a unit gets a comment that is just the evidence for its tag, with no general advice attached — the CMP math units do this, and blanking the field removes the key from the unit's JSON. `categorizationDescription` and `keyIndicatorsPrompt` stay required there. Editing the JSON by hand bypasses that guard, so a unit written by hand needs at least one of `keyIndicatorsPrompt` and `discussionPrompt` to say anything to the student.

**What the AI is sent.** Every evaluation sends a text summary of the document and a screenshot of it in one request. Which of the two arrive depends on the document, not on any setting.

- The **summary** is sent when it would carry the student's work. That means the student typed something, or the document holds something the summary describes in detail — a drawing with at least one object, for instance, is summarized as a table of those objects. A tile that is empty, or one the summary can only name rather than describe, does not count.
- The **screenshot** is sent when the document holds something a picture is needed to understand.

So a document of only text gets no screenshot; a drawing with objects in it gets both, while an empty drawing gets only the screenshot. Write "mainPrompt" so it reads correctly whichever arrives — the built-in prompt opens by saying that either may be absent.

A document with no content at all is an exception: it is evaluated anyway, and only its summary is sent. That summary describes an empty document, so the feedback will not say anything useful. This may be temporary. Not evaluating such a document is the better answer, but the student is shown a "thinking about it" message that only an arriving comment removes, so refusing to evaluate would leave that message up for good. Changing this needs a matching change in the interface, to say plainly that the document is empty.

An `aiPrompt` may still carry a `summarizer` property, written by older versions of the authoring interface to choose between sending text and sending a picture. It is ignored.

`aiEvaluateOnSessionEnd`: (boolean | undefined) When true, `aiEvaluation` also runs without anyone asking: when a document the student edited is closed, and whenever their connection drops. Defaults to false, so a unit with `aiEvaluation` set evaluates only what students request with the ideas button, since unrequested evaluations cost real money. Setting this has no effect without `aiEvaluation`.
A session-end evaluation is skipped only when the document, the prompt and the problem it was
asked from are all unchanged since the last successful evaluation, so a student who opens and
closes a document without editing it costs nothing. The server never skips an evaluation a student
asked for; the Ideas button itself nudges instead of asking when nothing has changed.

Two details are worth knowing before turning it on. Only documents the student actually edited are evaluated — the request is attached to machinery that is set up at the first save, so a document opened and left alone is never evaluated. And a dropped connection is not the same as the end of a session: a brief outage triggers an evaluation and the session then carries on, so one document can be evaluated several times.

Note the interaction with `showIdeasButton`: a unit that sets `aiEvaluation` and `showIdeasButton: false` has no way for a student to request an evaluation, so it is evaluated only if this setting is on.

`showIdeasButton`: (boolean | undefined) If set the ideas button visibility is determined by the value. If undefined the existing logic is used
which checks if the the aiEvaluation is set or if there are invisible exemplar documents.

`groupDocumentsEnabled`: (boolean | undefined) If true, group documents exist for the unit: the File > Group Doc menu item appears, and each group's document is auto-created as members' group membership resolves — so it is visible in Sort Work before anyone edits it. It is never inferred: a unit that sets `defaultDocumentType: "group"` must set this too, so anything reading the unit file sees the same answer the app does (students otherwise fall back to the problem document, with a console warning). If groups are not permitted (`autoAssignStudentsToIndividualGroups` is true), both settings have no effect. `classWideDocuments` is independent of both.

`hide4up`: (boolean | undefined) If true, the button that switches to 4up view is always hidden.

`showShare`: (boolean | undefined) Whether the share/unshare toggle is shown on student documents (problem, personal, and learning log). Defaults to `true`. Set to `false` to hide sharing for the unit. Hiding the button does not unshare documents that are already shared.

`classWideDocuments`: (array | undefined) Class-wide collaborative documents for the unit. Each entry is `{ kind, title }` and becomes one auto-created, concurrently-edited document shared by the whole class, one per class per unit (e.g. a Driving Question Board). `kind` is a label so multiple class wide documents can be added. This label has to be unique across all document types not just class wide documents. It must be a camelCase identifier — a lowercase letter followed by letters or digits, with no spaces, hyphens, or other special characters (e.g. `drivingQuestionBoard`); entries with an invalid `kind` are ignored. `title` is the fixed document title. Units that omit this array create no class-wide documents.

`aiUnitSummary`: (object | undefined) An AI-generated, author-reviewed synopsis of the unit's curriculum content, produced and edited from the curriculum authoring UI's "Unit Summary" panel. It exists to give AI features (AdaChat, Teacher Summary, AI Tile, Ideas) compact context instead of full unit/problem JSON. Shape:

```json
"aiUnitSummary": {
  "generatedAt": "2026-09-21T12:00:00.000Z",
  "sourceHash": "1a2b3c",
  "sourceManifest": [
    { "ordinal": "1.1", "title": "Introduction", "problemHash": "4d5e6f" }
  ],
  "overview": "One paragraph describing the whole unit.",
  "entries": [
    { "ordinal": "1.1", "priorKnowledge": "What a student should know before this problem.", "problemDigest": "What this problem covers.", "approach": "convergent", "approachGuidance": "Students pick one design and improve it. Do not suggest starting over." }
  ]
}
```

Each entry in `entries` describes one problem, keyed by the same `"investigation.problem"` ordinal string used elsewhere (`Unit.getAllProblemOrdinals()`). `priorKnowledge` is cumulative — what a student should already know by the time they reach this problem, from every earlier problem in the unit, not just a restatement of this one. `problemDigest` is a short summary of this problem's own content.

`approach` and `approachGuidance` are optional and describe how the problem asks students to work, judged from that problem's own content only. A summary generated before these fields existed simply has neither, and still validates and still produces a slice. `approach` must be one of `"divergent"` (the problem asks students to generate or try many ideas), `"convergent"` (it asks them to choose one idea and develop it), `"mixed"` (different sections ask for different things), or `"unclear"` (it asks for neither — a reading or a data-collection step). `approachGuidance` is one or two plain sentences saying what the problem asks students to do and what an assistant should not suggest instead; it is capped at 300 characters and may not appear without an `approach`. These rules are enforced when the authoring panel saves, but a `content.json` edited by hand in the curriculum repo never goes through that check, so the slice re-checks both fields before sending them: an unrecognized label (including a miscased one like `"Convergent"`), a guidance that is not text, or a guidance over the limit is dropped. Dropping costs only the approach line — the rest of the slice is sent as usual. Authors can view, edit, and clear both fields per problem in the authoring UI's Unit Summary panel; setting the approach back to "(not set)" removes both from the saved entry.

The current problem's `approach` and `approachGuidance` are sent to every AI consumer as part of its slice — never the next problem's, so a model cannot apply the next problem's approach early. An `approach` of `"unclear"` sends nothing, leaving the consumer with the standing instruction alone. That standing instruction — follow the way the current problem asks students to work, and never suggest the opposite — is installed in every consumer's system message by code, whether or not the unit has an `aiUnitSummary` at all.

`sourceManifest` and `sourceHash` describe the curriculum content the summary was generated from, not the summary text itself. `sourceHash` is a hash of all problems' assembled Markdown, in authored order; each `sourceManifest` entry's `problemHash` is a hash of that one problem's assembled Markdown. Both hashes cover only what that Markdown conversion captures — not image bytes, not table rows past its row cap, and nothing an unhandled tile type drops — so an identical hash does not guarantee identical content for anything outside what the Markdown covers. `sourceHash` is not a "has the summary text changed" key: editing `overview` or `entries` by hand does not change it, and regenerating from identical curriculum content can produce different summary text under the same hash. The authoring panel uses `sourceManifest` and `sourceHash` only to warn that the curriculum may have changed since the summary was generated (comparing ordinals, titles, and hashes against the unit's current structure); it does not stop a stale summary from being saved or used.

**How the four AI consumers use it.** AdaChat, the AI Tile, Ideas, and Teacher Summary each receive a filtered *slice* of the summary, never the whole thing: the current problem's cumulative `priorKnowledge`, that problem's own `problemDigest`, the *next* problem's `problemDigest`, and the current problem's `approach` and `approachGuidance` when they are set — never `overview`, never a digest more than one problem ahead, and never the next problem's approach. This bounds every consumer to the current problem and at most one problem ahead of it — never the whole unit — with one exception: Teacher Summary's "current problem" is the class's, not an individual student's, so a student behind the rest of the class can see context from further ahead than that (see below). See `docs/unit-summary-consumers.md` for exactly where each consumer's "current problem" comes from, where the no-look-ahead instruction is installed, and how each handles a missing or unusable summary.

Before sending a slice, every consumer checks the summary's `sourceManifest` against the unit's live problem list, from the first problem through one past the current one, comparing ordinal and title in authored order (never sorted). Any mismatch in that range — a problem moved, renamed, inserted, or removed — sends nothing for that turn rather than a possibly-stale slice. This check has a known gap: it compares ordinal and title only, not a content hash, because no consumer has the current problem's assembled-Markdown hash available to compare against (client-side consumers only load the current problem's sections; server-side consumers would need to assemble Markdown themselves). So an author's edit to a problem's own content, with its title left unchanged, is not caught — a summary describing that problem's previous content can still pass the check and be sent.

Ideas and Teacher Summary run server-side, with no browser session and no branch recorded on document metadata. Both always fetch the unit's `main` branch `content.json` for `aiUnitSummary` and the live problem list, regardless of which branch the class is actually running on. For a branch-preview deploy whose curriculum differs from `main`, the prefix check above cannot detect that mismatch, since both sides of the check — the summary and the structure it is checked against — come from the same `main` fetch. Accepted for v1: production classes run on `main`; a branch preview is development/QA use.

Teacher Summary's "current problem" is the one exception to "the student's current problem": it uses the *class's* current problem instead — the furthest-along problem, in authored order, that any student in the class has done real work on (requiring both `documentHasStudentWork(content)` and evidence of an edit since creation: `changeCount`, when present, is authoritative — `changeCount >= 1` — and `lastEditedAt` is used only as a fallback for older records that predate `changeCount`). Untouched templates have neither edit marker and do not advance the class; `changeCount` counts saved edits even before a student disconnects. `lastEditedAt` is a weaker signal than `changeCount` — it is also written by an Ideas click whether or not the student edited anything — so it is only trusted when `changeCount` is absent; one accepted residual: a legacy record with no `changeCount` whose `lastEditedAt` came only from an Ideas click still qualifies. A student who is behind the rest of the class can therefore see, through the class summary the AI Tile forwards, curriculum context from a problem ahead of where they personally are. Also unlike the other three consumers, a class summary is not regenerated just because its unit's `aiUnitSummary` changes: regeneration is still triggered by student work changing, so a newly generated or edited summary reaches an existing class summary the next time that class's work changes (the nightly pass, or an on-demand regeneration), not immediately.

### Context tokens in AI prompts

An AI tile prompt and the `aiPrompt` "mainPrompt" may name which contexts the AI should work with:

| Token | What it supplies |
|---|---|
| `{{curriculum}}` | The unit's curriculum around the student's current problem |
| `{{problem}}` | The current problem and how it asks students to work |
| `{{classwork}}` | All student work in this class, including this student's own |
| `{{teacherwork}}` | The teacher's materials, supplied as reference |
| `{{mywork}}` | The document the student is working in |

A token names a context; it does not paste text where it appears. `Compare {{mywork}} with {{classwork}}` reads to the AI as "Compare this document with the class's work", with both summaries supplied alongside, each labelled with what it holds.

A prompt that names no token uses `{{curriculum}}` and `{{mywork}}`. In an AI tile it is not given the class's work; in Ideas it also receives related documents from the class.

`{{classwork}}` is a summary of every student document in the class and includes the student's own, so it cannot be used to mean "everyone except me".

A misspelled token such as `{{myWork}}` is left in the prompt as ordinary text, so it will show up in the AI's answer.

## Unit- or Problem-level `config` properties

These properties are configurable at the unit, investigation, or problem levels of the curriculum JSON.

`chatTutorEnabled`: (boolean) If true, the AI chat tutor is enabled for students in this unit. The `chatTutor` URL param also enables it (so authors can preview it). Like other config this merges bottom-up (problem, then investigation, then unit), so a value set at a lower level overrides the unit's. Disabling preserves any `chatTutorPrompts` overrides.

`chatTutorIntro`: (string) Optional per-unit intro message shown at the top of the chat tutor column. Display-only — it is never sent to the AI as context. Unset falls back to the built-in default; an empty string suppresses the intro entirely.

`chatTutorPrompts`: (object) Optional per-unit AI chat tutor prompt overrides: `replaceGenericPrompt` swaps out the server's built-in generic tutor prompt; `appendToGenericPrompt` is added after the (possibly replaced) generic prompt.

`chatTutorHighlights`: (boolean) Whether the tutor may render buttons that highlight an object in the student's document. Separate from `chatTutorEnabled`: a unit can have the tutor without the pointing behavior. Turning it on is necessary but not sufficient: under `openai`, the tutor produces the references those buttons need when the unit's prompt asks it to, via `chatTutorPrompts.appendToGenericPrompt`. With the flag on and no such instruction, replies will rarely have anything to show. Under `foreverlearning`, which never receives the prompt overrides, the legacy tutor's highlights come from its response packet, and the Learn-based tutor chooses its own, each button showing only while the Dataflow node it points at still exists in the student's document. Unset behaves as false. Not yet exposed in the authoring UI, so it is set in the curriculum JSON.

`chatTutorProvider`: ("openai" | "foreverlearning") Which AI backend is selected for this unit's tutor turns. Both `openai` and `foreverlearning` are implemented, and the value selects which one answers. The choice is read from a conversation's **first** message and then held on the conversation: a later message naming a different backend is ignored, because a conversation's backend-specific state (an OpenAI conversation id, a ForeverLearning session id) means nothing to the other one. A `foreverlearning` conversation may be answered by either of ForeverLearning's two tutors, the legacy tutor or the Learn-based one; which one a new conversation starts on is a runtime switch in Firestore, not a unit setting (see "Two ForeverLearning tutors" in [fl-integration.md](fl-integration.md)). Unset uses `openai`, the default. The `chatProvider` URL param overrides this property so a single session can be flipped for testing without re-authoring; an unrecognized URL param value falls back to the unit config, and an unrecognized unit config value falls back to the default. Switching providers starts a fresh conversation rather than continuing the existing one, because a conversation's backend-specific state cannot transfer. `chatTutorPrompts` still starts a fresh conversation when edited, but it only has an effect under `openai`: `foreverlearning` installs no generic prompt for an override to replace, so the overrides are not sent to it at all. Not exposed in the authoring UI, so it is set in the curriculum JSON.

`classSummaryPrompts`: (object) Optional overrides for the prompt that summarizes **student** work in the Class Summary a teacher sees in the Sort Work tab: `replaceStudentPrompt` swaps out the built-in instruction, and `appendToStudentPrompt` is added after the (possibly replaced) instruction. Either or both may be set. The "Teacher work summary" half of that panel always uses its built-in prompt, and the system prompt — including the curriculum instructions every AI feature receives — is not authorable here. Like other config this merges bottom-up, but a whole block wins: a problem-level `classSummaryPrompts` replaces the unit's outright rather than combining field by field, so a problem that only wants to add a sentence must restate the unit's replacement alongside it. Edit it on the **Class Summary** page under Configuration for the unit, and in the Class Summary section of a problem's **Container Configuration** page for one problem.

One set of rules applies to the whole summary. The Class Summary covers every student document in the unit, not the documents of one problem, so only one `classSummaryPrompts` block can steer it. The block chosen is the one for the furthest problem any student has done real work on, falling back to that problem's investigation and then to the unit. This means a problem's rules stop applying once any student starts the next problem, even if the rest of the class is still behind: if problem 2.1 has a block and 2.2 has none, one student working on 2.2 moves the whole class's summary onto the unit's rules. This is accepted rather than worked around, because students rarely run ahead except when the class is about to move on together. The summary panel names the rules it used, so a teacher can always see which block ran.

Three things to expect when authoring one, all of which make iterating slower than most config:

- **Branch previews do not show it.** Class summaries are generated on the server from the unit's published **main-branch** `content.json` (see [unit-summary-consumers.md](unit-summary-consumers.md)), so a prompt edited on a branch has no effect until it is merged.
- **It can take ten minutes.** The server caches each unit's fetched `content.json` for ten minutes, so a freshly merged edit is not picked up immediately.
- **Existing summaries are not reissued.** A summary already generated for a class is not regenerated because its prompt changed. The new prompt applies the next time that class's work changes, or when a teacher clicks "Summarize Again".

One behavior worth knowing for long prompts: when a class's work is large enough to be summarized in several pieces, a second built-in prompt merges those pieces. `appendToStudentPrompt` is applied to that merge step as well, so an added instruction survives it; `replaceStudentPrompt` is not, because an instruction written to be applied to student work is the wrong instruction for combining summaries of it. A unit that needs the merge steered should say so in `appendToStudentPrompt`.

```typescript
  disabledFeatures: string[];
  toolbar: SnapshotIn<typeof ToolbarModel>;
  authorTools: SnapshotIn<typeof ToolbarModel>;
  // required tools that aren't in the toolbar can be specified here
  tools?: string[];
  defaultDocumentTemplate?: IAuthoredDocumentContent;
  planningTemplate?: Record<string, IAuthoredDocumentContent>;
  // text shown in "placeholder" tiles.
  // key is the container type, value is the text.
  // currently supported container types are "QuestionContent" for placeholder tiles inside Question tiles,
  // and "default" for placeholder tiles in other contexts.
  // Note that the "placeholder" property of sections will override the default placeholder text.
  placeholder?: Record<string, string>;
  // This is the placeholder content shown in Text tiles.
  placeholderText: string;
  stamps: SnapshotIn<typeof StampModel>[];
  // See next section for what can go in 'settings'
  settings: SnapshotIn<typeof SettingsMstType>;
  // Which panels are shown when a user FIRST visits a problem (first-time visitors only).
  // "split" (default) shows both; "workspace-only" collapses resources; "resources-only" collapses workspace.
  // Note this also determines the divider that `fixedStartView` forces, for every user rather than
  // just first-time visitors, and "workspace-only" turns `fixedStartView` off entirely (see below).
  defaultPanelLayout?: "split" | "workspace-only" | "resources-only";
  // How the split view divides its width. "evenLayout" (default) splits evenly; "wideContent" narrows
  // the resources pane (~1/3) so the workspace stays wide until comments are opened.
  contentLayout?: "evenLayout" | "wideContent";
  // When true, every user starts on `fixedStartTab` each load (that tab, no document open, divider reset
  // to the defaultPanelLayout position) instead of resuming where they left off. Applied as a session-only
  // override, so it never overwrites the user's saved place. It is released in three independent
  // parts: choosing a different top-level tab or opening a document hands back their own tab (and
  // sub tab), resizing the panel hands back their own divider, and choosing a sub tab hands back
  // their own sub tab. Moving between sub tabs does not release the tab, so a user who only browses
  // sub tabs stays on the forced tab for the session.
  // The forced tab shows its thumbnail browser for every sub tab, the Bookmarks sub tab included,
  // and opens on the FIRST sub tab rather than the one the user last used, so the published work is
  // actually what they land on. On the curriculum tabs ("problems", "teacher-guide") only the tab is
  // forced: they always show a section rather than a browser, so the section the user last read is
  // restored as usual.
  // Ignored (with a console warning) when `defaultPanelLayout` is "workspace-only", which collapses the
  // resources panel the forced tab lives in: there would be nothing to see, and forcing the collapsed
  // divider would close the panel on every load for a user who had opened it. Note the mirror case is
  // NOT refused: with "resources-only" the forced tab is visible, but the workspace is collapsed on
  // every load until the user resizes, not just on their first visit.
  // Clicking a sub tab adopts it as the user's own, including the first sub tab the forced view puts
  // them on, so a click there replaces the sub tab they had left off on.
  fixedStartView?: boolean;
  // The nav tab to start on when fixedStartView is true: an ENavTab id, e.g. "class-work" or "sort-work".
  // Must be a tab that is shown for the current user, or it is ignored with a console warning. Note a
  // teacher-only tab is therefore forced for teachers and ignored for students; the authoring form only
  // offers tabs that are shown and not teacher-only. Two tabs cannot be used at all:
  //   "student-work" is group keyed and always shows the four-up, so it has no "no document open"
  //     state to start in; it is refused outright.
  //   "teacher-guide" resolves too late. The start view is decided once the unit and the saved UI have
  //     loaded, but the guide is fetched on a separate path that finishes afterwards, so the tab is not
  //     yet in the displayed list and the start view is ignored with a console warning rather than
  //     being retried. Only hand-authored unit JSON can reach this; the authoring form filters
  //     teacher-only tabs out of the dropdown.
  // Kept separate from the switch so turning fixedStartView off preserves the chosen tab.
  fixedStartTab?: ENavTab;
```

### Settings properties

Settings is primarily concerned with configuring each tile type,
plus there is a section to configure dataset options.
Some settings are available for all tile types, others are specific to the tile.

All tile types that have been migrated to the common toolbar framework support a `tools` option, in which you can list the buttons that should appear on the tile toolbar, in order. You can also specify separators that are drawn between buttons in the toolbar by including the string `"|"` at the appropriate position(s) in the list.

#### Dataset

Under 'dataset', there is one option:

- `cellsSelectCases`: boolean

#### AI Tile

No toolbar.

- `systemPrompt`: the system prompt used in combination with the specific prompt of each AI tile.
Default: "You are a helpful, collaborative student."

#### Bar Graph

Common toolbar framework.  One default button:

- `link-tile`: bring up the linking dialog to connect/disconnect a dataset

#### Data Deck

Not updated to common toolbar framework. However, supports toolbar configuration in a similar manner. Default buttons:
`["duplicate", "link-tile", "link-graph", "merge-in",
  ["data-set-view", "Table"], "image-upload", "delete-attribute"]`

#### Dataflow

Common toolbar framework.  Supports:

- `data-set-view`: Immediate creation of a linked tile.
- `table-it`: Dataflow's own linked-table button. Unlike `data-set-view` it reuses the table the
  program is already linked to rather than adding another, which keeps a capture tied to the one
  program it describes.
- `record-sample`: Append the program's current values to the linked table as a single point,
  creating that table when the program has none.
- `data-set-link`: Bring up a dialog to choose a tile to link to (or create a new one). Not in the
  default toolbar; configure it explicitly for a unit where students need to link data into a tile
  that already exists.
- `record`: starts a continuous recording into the linked table, appending to any points already
  there, and creates that table when the program has none; disabled while a recording is running.
- `stop`: ends the run. The only toolbar button that stays live while recording.
- `clear`: empties the linked table in place, leaving it linked and showing the capture's columns
  ready for the next run; disabled when nothing has been recorded.
- `delete`: Delete the selected block(s).
- `group`: Group the selected blocks.
- `ungroup`: Ungroup the selected group.
- `zoom-in`: Zoom the program canvas in one step. Disabled at maximum zoom.
- `zoom-out`: Zoom the program canvas out one step. Disabled at minimum zoom.
- `fit-all`: Zoom and center the canvas so every block is visible. Disabled when the program is empty.
- `pan`: Pan the canvas. The button's face repeats the last direction used; its corner triangle opens
  a palette of the four directions.
- `connect`: Connect, reconnect or disconnect a device. The button shows the connection's state.
  A unit that sets its own DataFlow `tools` list without `connect` gets an older connect button at
  the top of the tile instead. That button will be removed, so new tool lists should include
  `connect`.
- `reset`: Restart the program's running state: releases holds and clears the mini-graphs.
  Recorded data is kept.

Defaults, in the order they appear in the toolbar:

- `connect`
- `reset`
- `table-it`
- `["data-set-view", "Graph"]`
- `record-sample`
- `record`
- `stop`
- `clear`
- `|`
- `group`
- `ungroup`
- `|`
- `zoom-in`
- `zoom-out`
- `fit-all`
- `pan`
- `|`
- `delete`

Additional Live Output / sampling keys (all optional; each defaults to today's behavior):

- `servoInputMode`: `"degrees"` (default) or `"proportion"`. In `"proportion"` mode the Servo Live
  Output and the Servo Demo Output accept an input from 0–1 instead of 0–180 degrees (mapping 0→0°,
  1→180°), their fields read `"<n>% rotation"` and their minigraphs plot and scale 0–100 (%)
  instead of 0–180. The stored/hardware value stays in degrees, so the serial path is unchanged.
- `liveOutputTypes`: an array of Live Output type names to offer in the block's dropdown, e.g.
  `["Servo", "Gripper 2.0"]`. Absent, empty, unknown-only, or listing *every* type all mean the full
  list (no restriction, standard order). For a genuine subset the author's order is preserved and the
  first entry is the default for a new block. A block whose saved type is excluded still shows and keeps
  that type (it is not overwritten).
- `defaultSamplingRate`: the sampling rate (ms) seeded into a **newly created** Dataflow tile — one of
  `50`, `100`, `500`, `1000` (default), `10000`, `60000`. It never overwrites a tile's saved rate.

Output blocks graph over the range their field reads, not over the range the student happened to
drive them through, so two programs are comparable at a glance. A Servo spans its full travel
(0–180° or 0–100%), a Gripper 0–100% closed, and a Light Bulb or relay 0–1. Blocks with no fixed
range, such as sensors, Number, Generator and Timer, scale to their data. The zoom buttons still
override that; the toolbar's `reset` button returns to it, and also clears every block's graph.
Changing an output block's type clears its graph, because the values already plotted were recorded
in the old type's units.

#### Diagram

- `maxTiles`: number

Common toolbar framework. Supports and defaults to the following toolbar buttons:

- `new-variable`
- `insert-variable`
- `edit-variable`
- `zoom-in`
- `zoom-out`
- `fit-view`
- `toggle-lock`
- `toggle-navigator`
- `["variables-link", "Graph"]`
- `delete`

#### Drawing

Uses common toolbar framework. Default buttons:

- `select`
- `line`
- `vector`
- `rectangle`
- `ellipse`
- `stamp`
- `upload`
- `text`
- `stroke-color`
- `fill-color`
- `duplicate`
- `rotate-right`
- `flip-horizontal`
- `flip-vertical`
- `group`
- `ungroup`
- `zoom-in`
- `zoom-out`
- `fit-all`
- `navigator`
- `delete`

In addition, if shared variables are configured in unit, it supports additional buttons:

- `new-variable`
- `insert-variable`
- `edit-variable`

#### Expression

(Custom toolbar implementation?)

#### Flowchart

Common toolbar framework. Default buttons:

- `select`: mode for selecting and moving shapes and wires; on by default and after anything is added
- `rectangle`: adds a rectangle, down from the top left of the part of the flowchart in view
- `diamond`: adds a diamond, the same way
- `wire`: mode for connecting shapes with wires that have no arrowheads
- `wire-end-arrow`: mode for connecting shapes with wires that have an arrowhead at the end
- `wire-both-arrows`: mode for connecting shapes with wires that have arrowheads at both ends
- `zoom-in`: zooms in one step. Disabled at maximum zoom.
- `zoom-out`: zooms out one step. Disabled at minimum zoom.
- `fit-all`: fits every shape in view, never zooming in past full size. Disabled with no shapes.
- `delete`: deletes the selected shapes and wires

#### Geometry (Coordinate Grid)

Common toolbar framework. Default buttons:

- `select`: mode for selecting and moving objects
- `point`: mode for creating points
- `polygon`: mode for creating polygons
- `upload`: allows uploading an image to display in the background
- `duplicate`: copies the currently selected objects
- `label`: opens dialog to choose the type of label for selected object
- `add-data`: link or unlink from a dataset
- `delete`: delete the currently selected objects

Available buttons not in default set:

- `comment`: adds a text callout to the currently selected object
- `movable-line`: creates a line that can be positioned

#### Graph

- `autoAssignAttributes`: boolean, default true. When true, when a dataset is connected to the graph, its first two columns will be immediately assigned to the "x" and "y" axes of the graph.
- `connectPointsByDefault`: boolean, default true. When true connecting lines between data points are drawn.
- `defaultAxisLabels`: { "bottom": "x", "left": "y" }, default none
- `defaultSeriesLegend`: boolean, default true. When true, the graph can connect to and display multiple datasets, and includes a legend area which allows adding, modifying, and removing these layers.
- `disableAttributeDnD`: boolean, default true. When true, you cannot drop attributes onto the axes to change the graph.  "false" setting not currently tested.
- `emptyPlotIsNumeric`: boolean, default true. When true graph defaults to numeric axes. "false" setting not currently tested.
- `scalePlotOnValueChange`: boolean, default true. When true, adding/deleting/modifying value of any data causes the graph to be rescaled to fit the data.

Uses the common toolbar framework. Default toolbar buttons:

- `link-tile` (opens dialog to replace dataset with a new one)
- `add-points-by-hand` (creates a dataset owned by the graph)
- `fit-all` (rescale axes to fit all points in view)
- `toggle-lock` (lock axes so they won't automatically rescale)
- `movable-line` (show/hide the movable line)
- `move-points` (mode where points can be moved)
- `add-points` (mode where points can be added)

Additional buttons available not in default set:

- `link-tile-multiple` (opens dialog to add an additional dataset or link variables)

#### Image

Not updated to common toolbar framework and does not support toolbar configuration.

#### Numberline

Common toolbar framework; default toolbar buttons:

- `select` - selected by default - can't create points, only move filled or open points.
- `point` - create a filled point by clicking on the numberline.
- `point-open` - create an open point by clicking on the numberline. `select`, `point`, `point-open` are mutually exclusive
- `reset` - clear all points from the numberline
- `delete` - delete selected point(s) from the numberline

#### IframeInteractive

- `maxTiles`: number
- `url`: string (URL for the embedded interactive)
- `interactiveState`: object (default interactive state)
- `authoredState`: object (default authored state for curriculum configuration)
- `allowedPermissions`: string (iframe permissions policy)
- `maxHeight`: number (max height in pixels, 0 for unlimited)
- `enableScroll`: boolean

(no toolbar)

#### Simulation

- `defaultSimulation`: string
- `maxTiles`: int

(no toolbar)

#### Table

- `numFormat`: string (A D3 format specification)

Common toolbar framework; default toolbar buttons:

- `import-data`
- `set-expression`
- `link-tile`
- `link-graph`
- `merge-in`
- `["data-set-view", "DataCard"]`
- `delete`

Additional buttons available not in default set:

- `image-upload` (upload an image into the selected cell). Not enabled by default; add it to the
  unit's `settings.table.tools` to opt in.

#### Text

Common toolbar framework; default buttons:

- `bold`
- `italic`
- `underline`
- `highlight`
- `subscript`
- `superscript`
- `heading`
- `list-ol`
- `list-ul`
- `link`
- `voice-typing`

Additionally these buttons are supported and can be added to the toolbar if the configuration makes use of shared variables:

- `new-variable`
- `insert-variable`
- `edit-variable`

#### Timeline

Common toolbar framework.

- `add-marker`: Toggle placement of the time marker; the next click on the graph places it, and
  Escape or a second press cancels. Activated from the keyboard it places the marker in the middle
  of the view and moves focus to it. Disabled while the tile has no data, and while a marker
  within the loaded data exists.
- `add-event`: Toggle event creation; the next click on the graph opens a 90-second event window
  in a 6-minute view, with a type picker and Save Event. A view of 6 minutes or less is kept, with
  a window a quarter as wide (at least half a second). Escape, a second press, View All, Prev,
  Next or an event's number cancels it unsaved. Activated from the keyboard it opens the window in
  the middle of the view and moves focus to the picker.
  Disabled while the tile has no data.
- `delete`: Delete the selected event after a confirmation, or cancel an event whose window is open.
  A deleted event stays in the events table with its `deletedAt` set, and the document's Undo brings
  it back. Disabled when no event is selected, the selected event is out of view or its type is
  switched off, and while Add Event is on with no window opened yet. The trash can on the selected
  event deletes it too, whether or not the toolbar includes `delete`.

Defaults:

- `["data-set-view", "Table"]`
- `["data-set-view", "DataCard"]`
- `["data-set-view", "BarGraph"]`
- `|`
- `add-marker`
- `add-event`
- `|`
- `zoom-in`
- `zoom-out`
- `view-all`
- `|`
- `pan-left`
- `pan-right`
- `|`
- `delete`

#### Wave Runner

Common toolbar framework; default buttons:

- `load-data`
- `play`
- `restart`
- `reset`
- `timeline`

Additional settings:

- `stations`: array of station objects, each with `network`, `station`, `channel`, and `label` properties. These define the seismograph stations available in the station picker dropdown.
- `defaultStation`: index into the `stations` array specifying which station is selected by default.
- `models`: array of model objects, each with `label` and `metadataUrl` properties. These define the models available in the model dropdown, in the order they are listed and run. `label` is shown in the dropdown, in the run status, and in the events table's `modelLabel` column. `metadataUrl` is the URL of the model's `metadata.json`; see [deploy-model-for-clue.md](seismic/models/deploy-model-for-clue.md).
- `defaultModel`: index into the `models` array specifying one model to select by default in a tile with no model selected.

## Problem Sections

There are 2 active parts of the unit configuration involved in the definition of problem sections:
- `/sections`
- `/investigations[]/problems[]/sections`

There is a third part that is no longer used:
- `/config/navTabs/tabSpecs[tab = "problems"]/sections`

`/investigations[]/problems[]/sections` can either have inline problem section content or it can be a URL to the section content stored in a different file. This array of sections determines the sub tabs shown within the problem tab. When `autoSectionProblemDocuments` is enabled, the array of sections in `/investigations[]/problems[]/sections` is used to add headers and placeholders to the default document seen by the student when they first open the document.

In the `/sections` map the key is the "type" of the section. This type can can be any string the author wants. In `/investigations[]/problems[]/sections` the content has a `type` field that must match one keys in the `/sections` map. The title used for the section sub tab within the problem tab is taken from the title defined in the matching `/sections` item. The title and initials of the from the entry in `/sections` is used in the header created by `autoSectionProblemDocuments`.

The type values are also used to identify the problem section in the navigation system. So when CLUE records which tab the user is looking at (PersistentUI) it uses a path ending with this type value. Because of this there should not be multiple sections in a problem's `/investigations[]/problems[]/sections` that have the same type.

`/config/navTabs/tabSpecs[tab = "problems"]/sections` has not been used at runtime for a while now. It was used by authoring system until Dec. 2025. The authoring system now removes this property from the unit when an author updates the "Curriculum Tabs" form. At some point we ought remove this vestigial property from all of the units.

### Authoring

For authoring we need a list of section types that can be used for problems sections. We also need to ensure these sections are not duplicated. Originally the plan was to provide unit wide list of sections that was ordered. And then in each problem the author could enable or disable these unit wide sections without being able to re-order them. This prevents authors from adding duplicate sections. However it doesn't match the runtime's support for different orders of sections within each problem.

What we probably need is a way for users to add sections to a problem and set their type. And then when they save this form a validation can prevent them from saving it with a duplicate section type. As long as the only way to set the section type is at the problem level configuration, then the validation can make sure it is unique.
