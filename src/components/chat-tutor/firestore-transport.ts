import firebase from "firebase/app";
import { ChatDelivery, RecoveryAction, readChatDelivery, recoveryAction } from "../../../shared/chat-delivery";
import { providerInstallsProblem, TutorProviderId } from "../../../shared/chat-tutor-providers";
import { utf8ByteLength } from "../../../shared/utf8-byte-length";
import { CapabilityContext, readCapabilityContext } from "../../../shared/fl-packet/capability-context";
import { ActivityContext, readActivityContext } from "../../../shared/fl-packet/activity-context";
import { Firestore } from "../../lib/firestore";
import { ChatStatus, ChatTransport, ChatTurn } from "./transport";
import { decideContext, RightContent, RightSummary } from "./right-context";
import { TutorPrompts } from "./tutor-prompts";
import { turnFromDoc } from "./turn-from-doc";
import { isAwaitingReply } from "./awaiting-reply";
import { sameChatOwner } from "../../../shared/chat-ownership";

// Top-level (per Firestore root) chat collection; a parent conversation doc per
// conversationId, each with a `messages` subcollection. The parent doc is created
// server-side on the first send — the client writes only message docs.
export const kChatTutorCollection = "chatTutor";

// Firestore caps a document at 1 MiB. This is the budget for the workspace snapshot alone, left
// short of the cap so the rest of the message — the text, the problem path, the timestamps and
// Firestore's own overhead — cannot push a payload that measured as fitting over the edge.
export const kMaxAttachedWorkspace = 900_000;

export interface FirestoreTransportOptions {
  firestore: Firestore;
  // owner-bound conversation doc id (ownedConversationId in shared/chat-ownership.ts)
  conversationId: string;
  // Reuse an existing path only after checking its saved owner, class and problem.
  legacyConversationId?: string;
  // string form of the platform user id, matching CLUE's document uid convention
  uid: string;
  // the user's class_hash; the rules pin it to the token's claim
  contextId: string;
  // raw (unescaped) problemPath, kept queryable on every message doc
  problemPath: string;
  // LEFT problem JSON; undefined until the problem's sections have loaded
  getLeftContext: () => string | undefined;
  // A slice of the unit's authored aiUnitSummary, undefined if the unit has none or the current
  // problem isn't found in it. Rides the same install-eligible sends as LEFT. See unit-context.ts.
  getUnitContext?: () => string | undefined;
  // FL current task, read afresh on every turn, not gated on workspace changes or problem installation.
  getActivityContext?: () => ActivityContext | undefined;
  getCapabilityContext?: () => CapabilityContext | undefined;
  // RIGHT workspace summary; undefined until the document content has loaded
  getRightSummary: () => RightSummary | undefined;
  // The workspace document itself, for a backend that projects it server-side; undefined until
  // the document content has loaded. Only read for conversations on such a backend.
  getRightContent?: () => RightContent | undefined;
  // unit-authored generic-prompt overrides; static for the page's lifetime (unit
  // config can't change without a reload, which rebuilds the transport)
  tutorPrompts?: TutorPrompts;
  // which backend the conversation is stamped and partitioned by, carried on every message
  // because the trigger can't read unit config. Undefined means the default provider: the
  // field is then omitted entirely rather than stamped with the default's name, so the docs
  // a default conversation writes are byte-identical to what it wrote before this existed.
  provider?: TutorProviderId;
}

// Live transport: writes `user` message docs and `recovery` controls to the conversation's
// messages collection and renders `assistant` replies and delivery notices via onSnapshot;
// reload rehydrates from Firestore.
export class FirestoreTransport implements ChatTransport {
  private unsubMessages?: () => void;
  private unsubParent?: () => void;
  // Combined status inputs: the authoritative parent `status`, plus an optimistic
  // check on the RAW doc stream (a just-sent `user` doc with no following assistant
  // doc yet). Using the raw stream — not the rendered turn list — means a silent
  // `userText:null` reply clears "awaiting" even though it renders nothing, so the
  // typing indicator can't spin forever.
  private parentStatus: ChatStatus = "idle";
  private awaitingReply = false;
  // mirrors the parent doc's problemInstalled flag; a not-yet-created parent reads
  // as false, so the first send attaches LEFT
  private problemInstalled = false;
  // "The server has this one", so it is recorded only on acknowledgement: claiming before delivery
  // would let a concurrent send skip a workspace whose only carrier then failed, leaving the tutor
  // blind to the student's work. The sequence keeps a late older send from overwriting a newer
  // record, which would re-attach a workspace the server already has.
  private lastSentRightHash: string | undefined;
  private rightSendSeq = 0;
  private lastSentRightSeq = 0;
  private onStatus?: (status: ChatStatus, delivery?: ChatDelivery) => void;
  private delivery?: ChatDelivery;
  private resolvedConversationId?: string;
  private resolution?: Promise<void>;
  private subscriptionVersion = 0;
  // The current subscription's listener setup, kept until it attaches so that a later successful
  // resolution (from a send or a recovery) can attach it after a failed first lookup.
  private pendingListen?: () => void;

  constructor(private readonly opts: FirestoreTransportOptions) {}

  /** The parent document messages are written under: the owned id, or the pre-ownership id it resolved to. */
  get documentId() {
    return this.resolvedConversationId ?? this.opts.conversationId;
  }

  private parentRef() {
    return this.opts.firestore.collection(kChatTutorCollection).doc(this.documentId);
  }

  private applyParent(data: Record<string, unknown> | undefined) {
    this.delivery = readChatDelivery(data?.delivery);
    const status = data?.status;
    this.parentStatus = status === "generating" ? "generating" : status === "error" ? "error" : "idle";
    this.problemInstalled = !!data?.problemInstalled;
  }

  private resolveConversation(): Promise<void> {
    if (!this.opts.legacyConversationId) return Promise.resolve();
    if (!this.resolution) {
      this.resolution = (async () => {
        const expected = { uid: this.opts.uid, context_id: this.opts.contextId, problemPath: this.opts.problemPath };
        // A cached missing parent must not fork existing history.
        const current = await this.parentRef().get({ source: "server" });
        if (current.exists) {
          if (!sameChatOwner(current.data() ?? {}, expected)) throw new Error("Conversation owner does not match.");
          this.applyParent(current.data());
          return;
        }
        const legacy = this.opts.firestore.collection(kChatTutorCollection).doc(this.opts.legacyConversationId!);
        try {
          const previous = await legacy.get({ source: "server" });
          if (previous.exists && sameChatOwner(previous.data() ?? {}, expected)) {
            this.resolvedConversationId = this.opts.legacyConversationId;
            this.applyParent(previous.data());
          }
        } catch (error) {
          // Missing/foreign legacy parents are unreadable. Other errors must surface rather
          // than silently abandoning a real conversation and sending under a fresh id.
          if ((error as { code?: string }).code !== "permission-denied") throw error;
        }
      })().catch(error => {
        // Not cached: a transient failure must not keep every later send and the listeners out.
        this.resolution = undefined;
        throw error;
      });
    }
    return this.resolution;
  }

  private async resolveAndListen(): Promise<void> {
    await this.resolveConversation();
    this.pendingListen?.();
  }

  private messagesRef() {
    return this.parentRef().collection("messages");
  }

  // Firestore evaluates a listen against the QUERY, and the read rule references
  // resource.data.uid — an unfiltered listen is denied outright, so the owner
  // filter is required, not an optimization. Combined with orderBy this needs the
  // (uid, createdAt) composite index in firestore.indexes.json.
  private messagesQuery() {
    return this.messagesRef().where("uid", "==", this.opts.uid).orderBy("createdAt");
  }

  private emitStatus() {
    if (!this.onStatus) return;
    const effective: ChatStatus = this.delivery
      ? this.parentStatus === "generating" ? "generating" : this.delivery.state === "closed" ? "idle" : "error"
      :
      this.parentStatus === "error" ? "error"
        : this.awaitingReply ? "generating" : "idle";
    this.onStatus(effective, this.delivery);
  }

  // Snapshot read errors are not tutor failures by default: permission-denied means the rules did
  // not let this caller read the conversation (a non-learner claim, or a parent that is not
  // theirs). Show it as idle rather than as a tutor outage; any other code is a real failure.
  private onReadError(where: string, err: { code?: string; message?: string }) {
    console.warn(`[chat-tutor] ${where} read error (${err.code}):`, err.message);
    this.parentStatus = err.code === "permission-denied" ? "idle" : "error";
    this.emitStatus();
  }

  subscribe(onTurns: (turns: ChatTurn[]) => void,
    onStatus: (status: ChatStatus, delivery?: ChatDelivery) => void): () => void {
    const version = ++this.subscriptionVersion;
    this.onStatus = onStatus;
    this.parentStatus = "idle";
    this.awaitingReply = false;
    this.delivery = undefined;
    onTurns([]);
    this.emitStatus();

    // Estimate pending serverTimestamps so a just-sent doc orders correctly before
    // the server resolves it (otherwise it can momentarily sort to the top as null).
    const listen = () => {
      if (version !== this.subscriptionVersion || this.pendingListen !== listen) return;
      this.pendingListen = undefined;
      this.unsubMessages = this.messagesQuery().onSnapshot(
        snapshot => {
          const turns: ChatTurn[] = [];
          const kinds: Array<string | undefined> = [];
          snapshot.forEach(doc => {
            const data = doc.data({ serverTimestamps: "estimate" }) as any;
            // Push for every document, including a silent reply that produces no turn: isAwaitingReply
            // counts messages, not visible turns, and a silent reply is what clears the typing indicator.
            kinds.push(data.kind === "delivery" && data.resolved ? "assistant" : data.kind);
            const turn = turnFromDoc(doc.id, data, doc.metadata.hasPendingWrites);
            if (turn) turns.push(turn);
          });
          this.awaitingReply = isAwaitingReply(kinds);
          onTurns(turns);
          this.emitStatus();
        },
        err => this.onReadError("messages", err)
      );

      this.unsubParent = this.parentRef().onSnapshot(
        doc => {
          const data = doc.exists ? doc.data() as any : undefined;
          this.applyParent(data);
          this.emitStatus();
        },
        err => this.onReadError("parent", err)
      );
    };
    this.pendingListen = listen;
    if (this.opts.legacyConversationId) {
      void this.resolveConversation().then(listen, error => {
        if (version === this.subscriptionVersion) {
          this.parentStatus = "error";
          this.emitStatus();
          console.warn("[chat-tutor] conversation resolution failed", error);
        }
      });
    } else {
      listen();
    }

    return () => this.dispose();
  }

  // Which workspace payload a message carries is decided by the backend the conversation belongs
  // to. OpenAI reads a markdown summary; ForeverLearning projects the document server-side, so
  // what travels is the document itself. Sending both would put two readings of one workspace on
  // every message, one of which no backend reads.
  //
  // The change gate keys on the hash of whichever payload is actually sent. The two derive from
  // the same document but not identically — an edit can move one and not the other — so gating
  // the document on the summary's hash would skip a send the server needed.
  private workspacePayload(): { field: "rightContext" | "rightContent"; value: string; hash: string }
      | undefined {
    const { getRightSummary, getRightContent, provider } = this.opts;
    if (provider === "foreverlearning") {
      const content = getRightContent?.();
      if (!content) return undefined;
      // Over the budget the write itself would fail and the turn would never reach the trigger,
      // so dropping the attachment is the lesser loss — see kMaxAttachedWorkspace.
      if (utf8ByteLength(content.json) > kMaxAttachedWorkspace) return undefined;
      return { field: "rightContent", value: content.json, hash: content.hash };
    }
    const summary = getRightSummary();
    return summary && { field: "rightContext", value: summary.markdown, hash: summary.hash };
  }

  async sendUserMessage(text: string): Promise<void> {
    if (this.opts.legacyConversationId) await this.resolveAndListen();
    if (this.delivery) throw new Error("Resolve the saved message before sending another one.");
    const { uid, contextId, problemPath, getLeftContext, getUnitContext, tutorPrompts, provider } = this.opts;
    const right = this.workspacePayload();
    // LEFT is an OpenAI-path concept: that provider installs the problem once and flips the
    // parent's problemInstalled flag. The ForeverLearning provider reads neither, so its flag
    // never flips — without this, every FL message would carry the whole problem JSON and every
    // byte of it would be discarded on arrival.
    const backendInstallsProblem = providerInstallsProblem(provider);
    const decision = decideContext({
      leftAlreadyInstalled: this.problemInstalled || !backendInstallsProblem,
      currentRightHash: right?.hash ?? "",
      lastSentRightHash: this.lastSentRightHash,
    });

    let leftContext: string | undefined;
    if (decision.attachLeft) {
      leftContext = getLeftContext();
      if (leftContext === undefined) {
        // first-send gate: an empty LEFT would ground the tutor with no problem context
        throw new Error("The problem is still loading. Please try again in a moment.");
      }
    }
    // Unlike LEFT, a missing unit summary is a normal, expected case (most units have none
    // authored yet), not a loading error -- so this never blocks the send.
    const unitContext = decision.attachLeft ? getUnitContext?.() : undefined;

    // Field names must match the rules' create whitelist exactly. context_id and
    // problemPath ride on every message because the server stamps the parent doc's
    // owner fields off the triggering message. createdAt must be a serverTimestamp()
    // Timestamp — a numeric value would sort before every server Timestamp and
    // scramble both the transcript and the drain cursor.
    const message: Record<string, unknown> = {
      uid,
      kind: "user",
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      text,
      context_id: contextId,
      problemPath,
    };
    if (leftContext !== undefined) {
      message.leftContext = leftContext;
    }
    if (unitContext !== undefined) {
      message.unitContext = unitContext;
    }
    if (provider === "foreverlearning") {
      const capability = this.opts.getCapabilityContext?.();
      const capabilities = readCapabilityContext(capability);
      if (capabilities) message.capabilityContext = capabilities;
      else if (capability !== undefined) console.warn("[chat-tutor] Invalid capability context omitted.");
      const activity = this.opts.getActivityContext?.();
      const snapshot = readActivityContext(activity);
      if (snapshot) message.activityContext = snapshot;
      else if (activity !== undefined) console.warn("[chat-tutor] Invalid or oversized activity context omitted.");
    }
    // Stamped on every message rather than only install-eligible ones, so the trigger can read it
    // off whichever message it happens to be draining. Routing must persist it from the first
    // message and ignore the field thereafter, or a mid-conversation flip splits one
    // conversation's state across two backends.
    if (provider) {
      message.provider = provider;
    }
    // Prompt overrides ride the same install-eligible sends as LEFT (the server uses
    // them only while installing the generic prompt, and ignores them afterwards).
    if (decision.attachLeft) {
      if (tutorPrompts?.replace) message.promptReplace = tutorPrompts.replace;
      if (tutorPrompts?.append) message.promptAppend = tutorPrompts.append;
    }
    if (decision.attachRight && right) {
      message[right.field] = right.value;
    }

    const sendSeq = ++this.rightSendSeq;

    await this.messagesRef().add(message);

    if (decision.attachRight && right && sendSeq > this.lastSentRightSeq) {
      this.lastSentRightSeq = sendSeq;
      this.lastSentRightHash = right.hash;
    }
  }

  async recover(action: RecoveryAction): Promise<void> {
    if (this.opts.legacyConversationId) await this.resolveAndListen();
    if (!this.delivery || action !== recoveryAction(this.delivery.state)) {
      throw new Error("This recovery action is no longer available.");
    }
    await this.messagesRef().add({ uid: this.opts.uid, context_id: this.opts.contextId,
      problemPath: this.opts.problemPath, provider: "foreverlearning", kind: "recovery",
      action, recoveryId: this.delivery.id, createdAt: firebase.firestore.FieldValue.serverTimestamp() });
  }

  dispose(): void {
    this.subscriptionVersion++;
    this.unsubMessages?.();
    this.unsubParent?.();
    this.unsubMessages = undefined;
    this.unsubParent = undefined;
    this.pendingListen = undefined;
    this.onStatus = undefined;
  }
}
