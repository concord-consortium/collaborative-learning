import React, { useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import { getSnapshot, IAnyStateTreeNode } from "mobx-state-tree";
import { currentTutorHighlight } from "./highlight-target";
import { useStores } from "../../hooks/use-stores";
import { ProblemModelType } from "../../models/curriculum/problem";
import type { IHighlightContentModel } from "../../models/highlights/highlight-content-model";
import { uniqueId } from "../../utilities/js-utils";
import { urlParams } from "../../utilities/url-params";
import { Chat, highlightKey } from "./chat";
import { useChat } from "./use-chat";
import { ChatTransport, TutorHighlight } from "./transport";
import { conversationDocId } from "./conversation-key";
import { DebugTransport } from "./debug-transport";
import { FirestoreTransport } from "./firestore-transport";
import { buildLeftContext, problemSectionsLoaded } from "./left-context";
import { buildUnitContext } from "./unit-context";
import { buildCapabilityContext } from "./capability-context";
import { buildActivityContext } from "./activity-context";
import { ENavTab } from "../../models/view/nav-tabs";
import { normalizeTutorPrompts, tutorPromptsKey } from "./tutor-prompts";
import { sessionTutorProvider } from "./tutor-provider";
import { providerInstallsProblem } from "../../../shared/chat-tutor-providers";
import { serializeRight } from "./right-context";
import { useRightDirty } from "./use-right-dirty";
import { useTutorDrawerTrap } from "./use-tutor-drawer-trap";
import { CHAT_TUTOR_DEFAULT_INTRO } from "../../../shared/chat-tutor-default-intro";
import { hashString } from "../../../shared/hash-string";
import { ownedConversationId } from "../../../shared/chat-ownership";

import "./chat-sidebar.scss";

interface IProps {
  documentKey: string;
  documentTitle: string;
  problemPath: string;
  problem: ProblemModelType;
  // The workspace document's content model; undefined until the document loads. Typed as the
  // narrow highlight slice rather than the whole content model: this component drives highlights
  // and hands the node to the summarizer, and depending on more than that would hide which parts
  // of the document it actually needs.
  content: IHighlightContentModel | undefined;
  onClose: () => void;
}

// Right-edge overlay drawer for the AI chat tutor. Mounted only while open (the
// app-header launcher owns the open/close state); mounting resets the transport, so
// switching documents or problems while open swaps the conversation.
//
// An observer because the pinned highlight button reflects `content.pinnedHighlightSource`,
// which can be taken over by another highlight source (a variable chip, say) while this
// sidebar stays open.
export const ChatTutorSidebar: React.FC<IProps> = observer((props) => {
  const { documentKey, documentTitle, problemPath, problem, content, onClose } = props;
  const { appConfig, db, user, unit, persistentUI } = useStores();
  const containerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useTutorDrawerTrap({ containerRef, bodyRef, onEscape: onClose });

  const getRightSummary = useRightDirty(documentKey, content);

  // chatDebug selects the backend-free debug transport; otherwise the live Firestore
  // path. Rebuilding on documentKey/problemPath change is the hard conversation swap;
  // the unit's authored prompt overrides and the effective unit-summary slice are both
  // mixed into the conversation id so a change to either starts a fresh conversation.
  // The conversation id comes back with the transport because it is derived from values that only
  // exist in here. It travels into the failure logs, where it joins a log row to the conversation
  // a report of one stuck chat points at. The debug transport has none.
  const { transport, conversationId } = useMemo((): {
    transport: ChatTransport; conversationId?: string;
  } => {
    const getLeftContext = () => problemSectionsLoaded(problem) ? buildLeftContext(problem) : undefined;
    // Rides the same install-eligible sends as LEFT (see unit-context.ts). Computed fresh per
    // transport, same as getLeftContext -- unit.config is authored data, not expected to change
    // without a reload.
    const getUnitContext = () => buildUnitContext(unit, problem);
    const tutorPrompts = normalizeTutorPrompts(appConfig.chatTutorPrompts);
    if (urlParams.chatDebug) {
      return {
        transport: new DebugTransport({ getLeftContext, getUnitContext, getRightSummary, tutorPrompts })
      };
    }
    const promptsKey = tutorPrompts && tutorPromptsKey(tutorPrompts);
    // Resolved once per transport. Undefined for the default provider, which is what keeps it
    // out of both the conversation id and the message docs.
    const provider = sessionTutorProvider(urlParams.chatProvider, appConfig.chatTutorProvider);
    // Keyed on the formatted slice text, not the raw aiUnitSummary, so any change to what gets
    // installed -- an edit, a regeneration, the prefix check flipping -- forks the conversation.
    // Gated on providerInstallsProblem: ForeverLearning never attaches unitContext, so it must
    // never fork on it either.
    const unitContext = providerInstallsProblem(provider) ? getUnitContext() : undefined;
    const unitKey = unitContext ? hashString(unitContext) : undefined;
    const legacyConversationId = conversationDocId(
      user.id, documentKey, user.network, problemPath, promptsKey, provider, unitKey
    );
    const docId = ownedConversationId(user.id, user.classHash, legacyConversationId);
    return { conversationId: docId, transport: new FirestoreTransport({
      firestore: db.firestore,
      conversationId: docId,
      legacyConversationId,
      uid: user.id,
      contextId: user.classHash,
      problemPath,
      getLeftContext,
      getUnitContext,
      getCapabilityContext: () => buildCapabilityContext(appConfig),
      // Read the current student curriculum tab at send time, independently of workspace edits.
      getActivityContext: () => buildActivityContext(
        unit, problem, persistentUI.tabs.get(ENavTab.kProblems)?.currentDocumentGroupId),
      getRightSummary,
      // Read only for a backend that projects the document server-side. No dirty-tracking
      // around it the way there is around the summary: serializing a snapshot is cheap, and
      // useRightDirty's cache exists for the summarizer's cost.
      getRightContent: () => content ? serializeRight(content) : undefined,
      tutorPrompts,
      provider,
    }) };
  }, [documentKey, problemPath, problem, getRightSummary, content, appConfig, db, user, unit, persistentUI]);

  const logContext = useMemo(
    () => conversationId ? { conversationId, documentKey } : undefined,
    [conversationId, documentKey]);

  // The drawer header makes the conversation scope legible: this conversation is bound
  // to one workspace document within one problem, and swaps when either changes.
  const header = `${documentTitle} · ${problemPath}`;
  const chat = useChat({ transport, header, logContext });

  // Display-only persona intro (never part of the AI context). An unset value uses the built-in
  // default; an authored empty string suppresses the intro entirely (?? keeps "" distinct from unset).
  const introText = appConfig.chatTutorIntro ?? CHAT_TUTOR_DEFAULT_INTRO;

  // Identifies this sidebar instance as a highlight source. Several sources share one document, and
  // two of them can cite the same object, so ownership is decided by token rather than by reference.
  // useRef rather than useMemo: React is allowed to discard a memoized value and recompute it, which
  // here would mint a new token mid-life and strand this sidebar's own pinned highlight.
  const highlightSource = useRef(`chat-highlight-${uniqueId()}`).current;

  // Which of this sidebar's buttons is pinned. State rather than a ref: every button here shares
  // one source token, so re-pinning can leave content.pinnedHighlightSource holding the value it
  // already had, and MobX has nothing to react to. A state update re-renders regardless.
  const [pinnedKey, setPinnedKey] = useState<string | undefined>(undefined);

  // Deferring to the model rather than trusting pinnedKey alone is what makes another source taking
  // the pin — a variable chip, say — un-press this sidebar's button.
  const activeHighlightKey = content?.pinnedHighlightSource === highlightSource
    ? pinnedKey : undefined;

  // Reading the snapshot subscribes this observer to every edit, so only when a highlight needs it.
  const checksDocument = !!appConfig.chatTutorHighlights &&
    chat.turns.some(t => t.highlights?.some(h => h.documentId !== undefined));
  const currentSnapshot = content && checksDocument ? getSnapshot(content as IAnyStateTreeNode) : undefined;
  // The transport's id, not the owned id built above: it may have resolved to a pre-ownership conversation.
  const highlightDocumentId = transport.documentId ? hashString(transport.documentId) : undefined;
  const isHighlightAvailable = (highlight: TutorHighlight) =>
    currentTutorHighlight(highlight, highlightDocumentId, currentSnapshot);
  const findHighlight = (turnId: string, index: number) => {
    const highlight = chat.turns.find(t => t.id === turnId)?.highlights?.[index];
    return highlight && isHighlightAvailable(highlight) ? highlight : undefined;
  };
  // Unpin when the pinned button's target is no longer available.
  useEffect(() => {
    if (!pinnedKey) return;
    const present = chat.turns.some(turn => turn.highlights?.some((h, i) =>
      highlightKey(turn.id, i) === pinnedKey && currentTutorHighlight(h, highlightDocumentId, currentSnapshot)));
    if (!present) {
      content?.clearPinnedHighlightRefIfOwn(highlightSource);
      setPinnedKey(undefined);
    }
  }, [pinnedKey, chat.turns, highlightDocumentId, currentSnapshot, content, highlightSource]);

  const handleHighlightHover = (turnId: string, index: number, hovering: boolean) => {
    if (!content) return;
    if (!hovering) {
      content.clearHoveredHighlightRefIfOwn(highlightSource);
      return;
    }
    const highlight = findHighlight(turnId, index);
    if (!highlight) return;
    content.setHoveredHighlightRef(
      { kind: "object", tileId: highlight.tileId, objectId: highlight.objectId },
      highlightSource);
  };

  const handleHighlightToggle = (turnId: string, index: number) => {
    const highlight = content && findHighlight(turnId, index);
    if (!highlight) return;
    const key = highlightKey(turnId, index);
    // Two buttons can cite the same object, and share this sidebar's one token. Since
    // togglePinnedHighlightRef releases when reference and source both match, dropping our own pin
    // first is what makes a different button move the pin instead of clearing it.
    if (activeHighlightKey && activeHighlightKey !== key) {
      content.clearPinnedHighlightRefIfOwn(highlightSource);
    }
    content.togglePinnedHighlightRef(
      { kind: "object", tileId: highlight.tileId, objectId: highlight.objectId },
      highlightSource);
    setPinnedKey(content.pinnedHighlightSource === highlightSource ? key : undefined);
  };

  // React does not fire onMouseLeave for an element that unmounts under the cursor, and a pinned
  // highlight can only be dismissed by clicking its button — so a sidebar that closes while pinned
  // would strand a ring on the tile for the rest of the session. The same release also has to run
  // when documentKey/problemPath change without an unmount: that swaps the conversation (see the
  // component comment above), so a highlight owned by the old conversation must not survive into it.
  useEffect(() => {
    return () => {
      content?.clearHoveredHighlightRefIfOwn(highlightSource);
      content?.clearPinnedHighlightRefIfOwn(highlightSource);
    };
  }, [content, highlightSource, documentKey, problemPath]);

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      id="chat-tutor-sidebar"
      className="chat-tutor-sidebar"
      role="complementary"
      aria-label={`Ada chat: ${header}`}
      data-testid="chat-tutor-sidebar"
    >
      <div ref={bodyRef} className="chat-tutor-sidebar-body">
        <Chat chat={chat} onClose={onClose} closeLabel="Close Ada chat" transcriptTitle={header}
              introText={introText}
              onHighlightHover={handleHighlightHover}
              onHighlightToggle={handleHighlightToggle}
              activeHighlightKey={activeHighlightKey}
              enableHighlights={!!appConfig.chatTutorHighlights}
              isHighlightAvailable={isHighlightAvailable} />
      </div>
    </div>
  );
});
