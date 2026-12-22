// The contract between the drain engine and a tutor backend.
//
// Firestore ownership stays in the drain and its persistence helper. Providers receive the
// current parent/message plus an optional reservation seam; they never receive a document ref.
// The drain protects its lock/cursor/owner fields and owns the commit of a successful turn.
import {DocumentData} from "firebase-admin/firestore";

import {TutorHighlight} from "../../../shared/chat-tutor-highlight";
import {SafetyLevel} from "../../../shared/chat-tutor-safety";

export interface TurnResult {
  // The reply to write as an assistant doc. A null text still writes a doc, or the client's
  // "awaiting reply" indicator spins forever.
  assistantText: string | null;
  // FL request id and whether FL ended the session; the drain records both on success.
  requestId?: string;
  sessionClosed?: boolean;
  // Objects in the student's document this reply points at. Optional, not an empty array: a
  // backend that cannot produce them says nothing and the assistant doc omits the field, which
  // the client reads the same as an empty one. The shape is shared/ rather than a backend's own
  // type because it is a wire contract the client reads back off the message.
  highlights?: TutorHighlight[];
  // The turn's final safety level, from a backend that reports one (see shared/chat-tutor-safety.ts).
  safetyLevel?: SafetyLevel;
  // Parent-doc fields this turn earned (conversation/session ids, install flags, seq). The
  // drain commits them in the same batch as the cursor, so they land atomically or not at all.
  parentUpdate: Record<string, unknown>;
}

export interface TutorProvider {
  processTurn(parent: DocumentData, message: DocumentData, persistence?: TurnPersistence): Promise<TurnResult>;
}

// A reply that is complete before its turn is. Learn sends a CLUE reply as soon as it has checked it, several
// seconds before the turn's receipts; the student can read it then.
export interface EarlyReply {
  assistantText: string;
  highlights?: TutorHighlight[];
  safetyLevel?: SafetyLevel;
  requestId?: string;
}

// Supplied by the drain for the actual source message, never from client message fields.
export interface TurnPersistence {
  reserve<T extends object>(prepare: () => Promise<T>): Promise<T>;
  // Shows an early reply once, where the turn's final reply will land. The turn's own commit replaces it. A
  // failure to show it is not a failure of the turn: the final reply still lands.
  showEarly?(reply: EarlyReply): Promise<void>;
  // Raises the shown early reply's safety level when a later safety_update arrives; never lowers it.
  raiseEarly?(level: SafetyLevel): Promise<void>;
}
