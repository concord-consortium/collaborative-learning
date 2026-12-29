import React, { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import classNames from "classnames";
import { v4 as uuidv4 } from "uuid";
import { kReplyDeadlineMs, kTimeoutMessage, UseChatResult } from "./use-chat";
import { ChatTurn, TutorHighlight } from "./transport";
import { TutorReplyText } from "./tutor-reply-text";
import {
  deliveryMessage, kContinuedMessage, kNewSessionMessage, recoveryAction
} from "../../../shared/chat-delivery";
import { kMaxChatMessageChars } from "../../../shared/chat-message";

import "./chat.scss";

interface IProps {
  chat: UseChatResult;
  // Optional close/collapse affordance rendered in the header (wired by the wrapper).
  onClose?: () => void;
  closeLabel?: string;
  // Optional scope line prepended as a heading to the copied transcript so a pasted
  // conversation is self-describing. Purely for the copy output.
  transcriptTitle?: string;
  // Optional persona intro shown first in the message column. Render-only: it is never a
  // ChatTurn, so it never enters the AI context, the transport, or the copied transcript.
  introText?: string;
  // Highlight buttons. The component stays free of MST: it reports which button was acted on by
  // turn id and index, and is told which one is currently pinned as a plain string.
  onHighlightHover?: (turnId: string, index: number, hovering: boolean) => void;
  onHighlightToggle?: (turnId: string, index: number) => void;
  activeHighlightKey?: string;
  // Whether this unit offers highlight buttons at all. Defaults to false, matching the unit-config
  // default: a caller that forgets to pass it gets the feature off rather than on for every unit.
  enableHighlights?: boolean;
  isHighlightAvailable?: (highlight: TutorHighlight) => boolean;
}

// Identifies one button across the conversation. The turn id is the message document id, so this is
// stable for the life of the conversation and unique even when two replies point at the same object.
export const highlightKey = (turnId: string, index: number) => `${turnId}:${index}`;

/** Which highlight button a pointer or focus claim is resting on. */
interface IHighlightId { turnId: string; index: number }

const isSameHighlightId = (id: IHighlightId | undefined, turnId: string, index: number) =>
  id?.turnId === turnId && id.index === index;

// Build a plain-markdown transcript of the visible conversation for copy-to-clipboard.
// Debug dry-run turns and empty turns are excluded; message bodies are copied verbatim.
export const buildChatTranscript = (turns: ChatTurn[], title?: string): string => {
  const lines: string[] = [];
  if (title) lines.push(`### Ada chat — ${title}`, "");
  for (const turn of turns) {
    if (turn.variant === "debug") continue;
    const text = turn.text.trim();
    if (!text) continue;
    const speaker = turn.sender === "user" ? "You" : turn.sender === "system" ? "Delivery notice" : "Ada";
    lines.push(`**${speaker}:** ${text}`, "");
  }
  return lines.join("\n").trimEnd();
};

// A DebugTransport dry-run turn: rendered as a distinct diagnostic panel whose (often
// long) body is collapsed by default behind a toggle. The title bar also carries a
// copy-to-clipboard control (copies the full body even while collapsed). Labeled for AT
// rather than given "Ada said:" attribution.
const DebugTurn: React.FC<{ turn: ChatTurn }> = ({ turn }) => {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const bodyId = useMemo(() => `chat-debug-body-${uuidv4()}`, []);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(turn.text);
      setCopied(true);
    } catch {
      // clipboard API unavailable (older browser / insecure context) — no-op
    }
  };

  return (
    <div className="chat-debug" role="note" aria-label="Debug output" data-testid="chat-row-debug">
      <div className="chat-debug-header">
        <button
          type="button"
          className="chat-debug-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(o => !o)}
          data-testid="chat-debug-toggle"
        >
          <span className="chat-debug-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
          <span>debug · no backend called</span>
        </button>
        <button
          type="button"
          className="chat-debug-copy"
          onClick={handleCopy}
          aria-label={copied ? "Copied" : "Copy debug content"}
          data-testid="chat-debug-copy"
        >
          {copied
            ? <span className="chat-debug-copied" aria-hidden="true">✓</span>
            : <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor"
                   strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="13" height="13" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>}
        </button>
      </div>
      {open &&
        <div id={bodyId} className="chat-debug-body" data-testid="chat-debug-body">
          {(turn.debugSegments ?? [{ kind: "note" as const, text: turn.text }]).map((seg, i) => (
            // `payload` = the verbatim content that would be sent to the server (monospace);
            // `note` = explanatory wrapper prose.
            <div key={i} className={classNames("chat-debug-seg", seg.kind)}>{seg.text}</div>
          ))}
        </div>}
    </div>
  );
};

export const Chat: React.FC<IProps> = ({ chat, onClose, closeLabel, transcriptTitle, introText,
    onHighlightHover, onHighlightToggle, activeHighlightKey, enableHighlights = false, isHighlightAvailable }) => {
  const { turns, error, pending, timedOut, sendMessage, header, delivery, recover } = chat;
  const action = delivery && recoveryAction(delivery.state);
  // `recover` is rebuilt for each conversation, so holding the one that started a recovery scopes
  // the lock and the announced outcome to that conversation.
  const [recovering, setRecovering] = useState<UseChatResult["recover"]>();
  // Continue and Start new clear the notice; this says so once the delivery they acted on is gone.
  const [outcome, setOutcome] = useState("");
  const clickedActionRef = useRef<{ action: string, recover: UseChatResult["recover"] }>();
  useEffect(() => {
    if (delivery) return;
    const clicked = clickedActionRef.current;
    clickedActionRef.current = undefined;
    if (!clicked || clicked.recover !== recover) return;
    if (clicked.action === "continue") setOutcome(kContinuedMessage);
    if (clicked.action === "new_session") setOutcome(kNewSessionMessage);
  }, [delivery, recover]);
  const showNotice = !!delivery && !pending;
  // A reply after the latest question means Ada is no longer typing, even while that turn is still saving: an
  // early reply shows before its turn saves, and the saved reply can arrive before the parent says it is done.
  const typing = useMemo(() => {
    const lastQuestion = turns.map(turn => turn.sender).lastIndexOf("user");
    return pending && !(lastQuestion >= 0 && turns.slice(lastQuestion + 1).some(turn => turn.sender === "assistant"));
  }, [pending, turns]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  // Identifies the newest submit. Once the release timer below frees the composer, an earlier send
  // can still settle: without this its finally would re-enable the composer mid-send, and its
  // catch would overwrite whatever the student has since typed with the old message.
  const sendGenRef = useRef(0);
  const [copied, setCopied] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Unique id so a <label htmlFor> stays valid even if two chat instances ever coexist.
  const inputId = useMemo(() => `chat-input-${uuidv4()}`, []);
  const noticeId = `${inputId}-notice`;

  // Copy-to-clipboard: only offer it when there's real conversation to copy.
  const hasCopyableTurns = useMemo(
    () => turns.some(t => t.variant !== "debug" && t.text.trim()), [turns]);

  // Hover and focus are two independent reasons to preview a highlight, and they can rest on two
  // different buttons at once. Each button records only its own claim; the winner is derived from
  // both. A button must not withdraw the preview itself: the preview is shared by every button in
  // the sidebar, and a button can only ask the DOM about itself, so it cannot see another button's
  // claim on it.
  const [hoverId, setHoverId] = useState<IHighlightId | undefined>(undefined);
  const [focusId, setFocusId] = useState<IHighlightId | undefined>(undefined);

  // Focus arriving from a pointer press is not a preview reason. Browsers focus a button on
  // mousedown, but only keyboard focus paints a visible ring (`:focus-visible`, chat.scss), so
  // counting it leaves a highlight on screen with nothing to indicate why. This draws the same line
  // `:focus-visible` draws, from events we control rather than the DOM: jsdom reports
  // `:focus-visible` for any focused element, so a guard written against the pseudo-class cannot be
  // tested.
  const pointerFocus = useRef(false);

  // A button hidden under the pointer or focus never sees the leave or blur that would withdraw its claim.
  useEffect(() => {
    const available = (id: IHighlightId) => {
      const highlight = turns.find(t => t.id === id.turnId)?.highlights?.[id.index];
      return !!highlight && (!isHighlightAvailable || isHighlightAvailable(highlight));
    };
    if (hoverId && !available(hoverId)) setHoverId(undefined);
    if (focusId && !available(focusId)) setFocusId(undefined);
  }, [hoverId, focusId, turns, isHighlightAvailable]);

  // Hover outranks focus, matching the model's rule that a hovered reference replaces a pinned one.
  const activePreview = hoverId ?? focusId;
  const reportedPreview = useRef<IHighlightId | undefined>(undefined);
  useEffect(() => {
    const previous = reportedPreview.current;
    if (previous === activePreview) return;
    reportedPreview.current = activePreview;
    if (activePreview) {
      onHighlightHover?.(activePreview.turnId, activePreview.index, true);
    } else if (previous) {
      // The sidebar ignores the identity when withdrawing — it releases by source token — but pass
      // the button that was holding it rather than inventing one.
      onHighlightHover?.(previous.turnId, previous.index, false);
    }
  }, [activePreview, onHighlightHover]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  const handleCopy = async () => {
    const transcript = buildChatTranscript(turns, transcriptTitle);
    if (!transcript) return;
    try {
      await navigator.clipboard.writeText(transcript);
      setCopied(true);
    } catch {
      // clipboard API unavailable (older browser / insecure context) — no-op
    }
  };

  // Auto-scroll to the newest content.
  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [turns, typing]);

  // Refocus the composer when a send finishes (sending true → false) so focus returns
  // to the input after the send button briefly takes it. Initial focus on open is
  // owned by the drawer's focus-trap strategy.
  const prevSending = useRef(sending);
  useEffect(() => {
    if (prevSending.current && !sending) inputRef.current?.focus();
    prevSending.current = sending;
  }, [sending]);

  // Latest completed assistant reply, for the polite live-region announcement. Debug
  // dry-run turns are diagnostics, not tutor speech, so they're excluded.
  const lastAssistantText = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].sender === "assistant" && turns[i].variant !== "debug") return turns[i].text;
    }
    return "";
  }, [turns]);

  // The label of whichever button is currently pinned, for the highlight live region. Empty when
  // nothing is pinned, which clears the region rather than announcing anything — see the region
  // itself for why a release is not announced.
  const activeHighlightLabel = useMemo(() => {
    if (!activeHighlightKey) return "";
    for (const turn of turns) {
      const index = turn.highlights?.findIndex((h, i) => highlightKey(turn.id, i) === activeHighlightKey &&
        (!isHighlightAvailable || isHighlightAvailable(h)));
      if (index !== undefined && index >= 0) return turn.highlights?.[index].label ?? "";
    }
    return "";
  }, [activeHighlightKey, turns, isHighlightAvailable]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || sending || delivery) return;
    setSending(true);
    setInput("");
    // An offline add() stays pending indefinitely, so awaiting it for the UI would hold the
    // composer disabled past the deadline meant to end exactly that. This bounds the UI only: the
    // write keeps running and still reconciles if it lands.
    const gen = ++sendGenRef.current;
    const isNewest = () => gen === sendGenRef.current;
    const release = setTimeout(() => { if (isNewest()) setSending(false); }, kReplyDeadlineMs);
    try {
      await sendMessage(text);
    } catch {
      // Restore so the student can retry (the error itself is surfaced by the hook). Never over
      // text they have typed since: a superseded send's message is not what they are writing now.
      if (isNewest()) setInput(prev => prev || text);
    } finally {
      clearTimeout(release);
      if (isNewest()) setSending(false);
    }
  };

  return (
    // the wrapping drawer exposes the landmark + accessible name
    <section className="chat-tutor" data-testid="chat-tutor">
      <header className="chat-header" data-testid="chat-header">
        <h2 className="chat-header-title">
          <span className="chat-header-icon" aria-hidden="true">💬</span>
          <span className="chat-header-text" title={header}>{header}</span>
        </h2>
        <span className="chat-header-actions">
          {hasCopyableTurns &&
            <button
              type="button"
              className="chat-copy"
              onClick={handleCopy}
              aria-label={copied ? "Copied" : "Copy conversation"}
              title={copied ? "Copied" : "Copy conversation"}
              data-testid="chat-copy"
            >
              {copied
                ? <span className="chat-copied" aria-hidden="true">✓</span>
                : <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
                       strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="9" y="9" width="13" height="13" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>}
            </button>}
          {onClose &&
            <button
              type="button"
              className="chat-close"
              onClick={onClose}
              aria-label={closeLabel || "Close chat"}
              data-testid="chat-close"
            >
              ×
            </button>}
        </span>
      </header>

      <div className="chat-body">
      <div className="chat-messages" ref={listRef} data-testid="chat-messages">
        {introText &&
          <div className="chat-intro" data-testid="chat-intro">{introText}</div>}
        {turns.length === 0 && !introText &&
          <div className="chat-empty" data-testid="chat-empty">Ask Ada about your work.</div>}
        {turns.map(turn => (
          turn.variant === "debug"
            ? <DebugTurn key={turn.id} turn={turn} />
            : <div key={turn.id} className={classNames("chat-row", turn.sender)}
                   data-testid={`chat-row-${turn.sender}`}>
                {/* per-turn sender attribution in the DOM (sender is otherwise conveyed by position+color only) */}
                <span className="visually-hidden">{turn.sender === "user" ? "You said:" :
                  turn.sender === "system" ? "Delivery notice:" : "Ada said:"}
                </span>
                <div className={classNames("chat-bubble",
                  { pending: turn.pending, formatted: turn.sender === "assistant" })}>
                  {turn.sender === "assistant" ? <TutorReplyText text={turn.text} /> : turn.text}
                </div>
                {enableHighlights && turn.highlights?.some(h => !isHighlightAvailable || isHighlightAvailable(h))
                  ? <div className="chat-highlights" data-testid="chat-highlights">
                      {/* Hidden entries keep their index, so the remaining buttons keep their targets. */}
                      {turn.highlights.map((highlight, index) =>
                        (!isHighlightAvailable || isHighlightAvailable(highlight)) && (
                        <button
                          key={highlightKey(turn.id, index)}
                          type="button"
                          className={classNames("chat-highlight", {
                            active: activeHighlightKey === highlightKey(turn.id, index)
                          })}
                          aria-pressed={activeHighlightKey === highlightKey(turn.id, index)}
                          // Each handler records or withdraws only this button's own claim. The winner
                          // across all buttons is decided by activePreview above.
                          onMouseEnter={() => setHoverId({ turnId: turn.id, index })}
                          onMouseLeave={() => {
                            // Also clears the pointer-focus flag: a press that drags off the button
                            // and releases elsewhere fires neither onMouseUp here nor onFocus, so a
                            // flag left standing would swallow the next keyboard focus of any button.
                            pointerFocus.current = false;
                            setHoverId(cur => isSameHighlightId(cur, turn.id, index) ? undefined : cur);
                          }}
                          onMouseDown={() => { pointerFocus.current = true; }}
                          onMouseUp={() => { pointerFocus.current = false; }}
                          onFocus={() => {
                            if (!pointerFocus.current) setFocusId({ turnId: turn.id, index });
                            pointerFocus.current = false;
                          }}
                          onBlur={() => setFocusId(cur => isSameHighlightId(cur, turn.id, index)
                            ? undefined : cur)}
                          onClick={() => onHighlightToggle?.(turn.id, index)}
                        >
                          {highlight.label}
                        </button>
                      ))}
                    </div>
                  : null}
              </div>
        ))}
        {(typing || sending) &&
          <div className="chat-row assistant" data-testid="chat-row-typing">
            <div className="chat-bubble typing" role="status" aria-label="Ada is typing"
                 data-testid="chat-typing">
              <span className="chat-typing-dots" aria-hidden="true">
                <span className="chat-typing-dot" />
                <span className="chat-typing-dot" />
                <span className="chat-typing-dot" />
              </span>
            </div>
          </div>}
      </div>

      {/* single polite live region announcing the completed assistant reply */}
      <div className="visually-hidden" aria-live="polite" data-testid="chat-live">
        {!typing && !timedOut && lastAssistantText
          ? <>Ada said: <TutorReplyText text={lastAssistantText} announce /></>
          : ""}
      </div>

      {/* Pinning a highlight moves a ring onto an object elsewhere in the document, where nothing
          announces it: aria-pressed reports the button's own state, and the target changes by CSS
          class alone. Without this the button is, to a screen reader, a control with no effect. Its
          own region rather than the one above, so a highlight does not re-announce the reply.

          Announced on pin only, deliberately. A polite region's default aria-relevant is
          "additions text", so emptying it says nothing — a release is silent here, and aria-pressed
          carries that state for anyone on the button. The hover/focus preview is likewise not
          announced: the button's own accessible name already says what it points at, so narrating
          every arrow-key preview would be chatter. Both are affordances beyond what WCAG asks
          (4.1.2 wants state programmatically determinable, which aria-pressed satisfies), not gaps
          in it. The real gap is one layer down: a highlighted target carries CSS classes and no
          ARIA, so its state is invisible to assistive tech whatever set it. That belongs to the
          highlight system, not here. */}
      {enableHighlights &&
        <div className="visually-hidden" aria-live="polite" data-testid="chat-highlight-live">
          {activeHighlightLabel ? `Highlighted: ${activeHighlightLabel}` : ""}
        </div>}

      {/* Mounted empty so a failure's text is announced when written into it; the action stays
          outside so its label is not read as part of the announcement. */}
      <div className="visually-hidden" role="status" data-testid="chat-delivery-live">
        {showNotice && delivery ? deliveryMessage(delivery.state, delivery.code) : outcome}
      </div>
      {showNotice && delivery &&
        <div className="chat-recovery" data-testid="chat-recovery">
          <p id={noticeId}>{deliveryMessage(delivery.state, delivery.code)}</p>
          {action && recover &&
            <button type="button" disabled={recovering === recover} onClick={async () => {
              // This button is about to be disabled, then unmounted, which would drop focus to body.
              inputRef.current?.focus();
              clickedActionRef.current = { action, recover };
              setOutcome("");
              setRecovering(() => recover);
              try {
                await recover(action);
              } finally {
                setRecovering((current: UseChatResult["recover"]) => current === recover ? undefined : current);
              }
            }}>
              {action === "continue" ? "Continue conversation"
                : action === "new_session" ? "Start a new conversation"
                : delivery.state === "retryable" ? "Retry saved message" : "Check for reply"}
            </button>}
        </div>}
      {(error || (timedOut && !delivery)) &&
        <div className="chat-error" role="alert" data-testid="chat-error">{error ?? kTimeoutMessage}</div>}

      <form className="chat-composer" onSubmit={onSubmit} data-testid="chat-composer">
        <label htmlFor={inputId} className="visually-hidden">Message Ada</label>
        <input
          id={inputId}
          ref={inputRef}
          className="chat-input"
          maxLength={kMaxChatMessageChars}
          value={input}
          onChange={e => setInput(e.target.value)}
          placeholder="Message Ada…"
          disabled={sending}
          readOnly={!!delivery}
          aria-disabled={delivery ? true : undefined}
          aria-describedby={showNotice ? noticeId : undefined}
          autoComplete="off"
          data-testid="chat-input"
        />
        <button
          type="submit"
          className="chat-send"
          disabled={sending || !!delivery || !input.trim()}
          data-testid="chat-send"
        >
          Send
        </button>
      </form>
      </div>
    </section>
  );
};
