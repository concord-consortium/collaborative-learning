// Moves Ada chats that started on ForeverLearning's original tutor protocol onto its Learn protocol.
//
// A chat keeps the protocol its session started on. The Functions open a Learn session only for a
// chat with no flSessionId, while settings/chatTutor.learnNewSessions is true and the deployed
// FL_LEARN_ASSIGNMENT_ID is set (fl-provider.ts). Removing flSessionId, flTraceId and flTurn from an
// original-protocol chat therefore makes its next message start a Learn session. Its earlier messages
// stay, but Ada no longer has them. A run that writes is refused unless learnNewSessions is true, since
// otherwise the next message would reopen the original tutor.
//
// A chat is moved when it is a chat parent ({root}/{rootId}/chatTutor/{id}) with a string flSessionId
// and no flProtocol. It is skipped while:
// - it has a `delivery` (a message waiting on Retry or Check for reply, or blocked), or
// - a turn holds its lock (status "generating"), or
// - one of its messages has a request in chatTutorPendingRequests.
// All three are rechecked in the transaction that writes the chat. Rerun until nothing is skipped for
// a pending reason; a blocked delivery needs a person, and a stale lock clears on the chat's next message.
//
// With --notice, the same transaction adds the notice the Functions post when they start a new session
// themselves (newSessionNotice in functions-v2/src/chat/delivery-recovery.ts), after the chat's last
// message, so the student sees where the conversation Ada remembers begins. It carries the owner fields
// of the chat's latest user message, since the client lists only the messages with the student's uid. A
// chat with no user message is then skipped.
//
// Usage (from the repository root; dry run unless --apply is given):
//
//   npx --prefix scripts tsx scripts/migrations/move-fl-chats-to-learn.ts --project <id> --notice
//   npx --prefix scripts tsx scripts/migrations/move-fl-chats-to-learn.ts --project <id> --notice --chat <chat path>
//   npx --prefix scripts tsx scripts/migrations/move-fl-chats-to-learn.ts --project <id> --notice --apply
//
// Options:
//   --project <id>  The Firebase project, e.g. collaborative-learning-staging, reached with the gcloud
//                   application-default credentials (`gcloud auth application-default login`). Without
//                   it, the project of scripts/serviceAccountKey.json, with that key.
//   --chat <path>   Consider only this chat (repeatable), e.g. authed/learn_concord_org/chatTutor/<id>.
//                   Without it, every chat in the project.
//   --notice        Add the new-conversation notice to each chat moved.
//   --apply         Write the changes. Without it, the script only reports them. Refused unless the
//                   commit is pushed and scripts/ has no uncommitted changes.
//
// It writes a JSON report to scripts/output/, with the project, the commit it ran from and the run's
// times, and each chat's outcome; record each run that writes as scripts/migrations/README.md describes.
// It authenticates with admin credentials either way, so the Firestore rules don't apply. Run it
// against staging first.

import type { DocumentData, DocumentReference, Firestore, Query, Timestamp } from "firebase-admin/firestore";

/** The id of the notice --notice adds, so a chat gets at most one. */
export const kNoticeId = "delivery-session-learn-migration";

const kChatFields = ["flSessionId", "flProtocol", "flTurn", "delivery", "status"];

export interface IOptions {
  project?: string;
  chats: string[];
  notice: boolean;
  apply: boolean;
}

/** A message as the notice placement needs it: its owner fields and its createdAt in milliseconds. */
export interface IMessage {
  kind?: string;
  uid?: string;
  context_id?: string;
  problemPath?: string;
  /** Milliseconds since the epoch. */
  createdAtMs: number;
  /** Whether createdAt is stored as a number rather than a Timestamp. */
  numericCreatedAt: boolean;
}

export type Outcome = "moved" | "would move" | "changed" | `skip (${string})`;

export function isChatPath(path: string) {
  const parts = path.split("/");
  return parts.length === 4 && parts[2] === "chatTutor" && parts.every(part => part.length > 0);
}

export function isOriginalProtocol(data: DocumentData | undefined) {
  return !!data && typeof data.flSessionId === "string" && data.flProtocol === undefined;
}

/** Why the chat must wait, or undefined when it can move now. */
export function skipReason(data: DocumentData, hasPendingRequest: boolean) {
  if (data.delivery !== undefined) return `delivery ${data.delivery?.state ?? "unknown"}`;
  if (data.status === "generating") return "turn in progress";
  if (hasPendingRequest) return "pending request";
  return undefined;
}

// Firestore orders every numeric createdAt before every Timestamp, so this orders messages as the
// client's orderBy("createdAt") does.
function laterThan(a: IMessage, b: IMessage) {
  if (a.numericCreatedAt !== b.numericCreatedAt) return b.numericCreatedAt;
  return a.createdAtMs > b.createdAtMs;
}

/**
 * The notice's fields, or why it can't be placed. It follows the chat's last message and keeps that
 * message's createdAt type, at `nowMs` or just after the last message, whichever is later.
 */
export function placeNotice(messages: IMessage[], nowMs: number, text: string) {
  if (messages.length === 0) return { problem: "no messages" } as const;
  const latest = (list: IMessage[]) => list.reduce<IMessage | undefined>(
    (found, m) => !found || laterThan(m, found) ? m : found, undefined);
  const last = latest(messages)!;
  const owner = latest(messages.filter(m => m.kind === "user"));
  if (!owner) return { problem: "no user message" } as const;
  return {
    notice: {
      kind: "delivery", text, uid: owner.uid, context_id: owner.context_id,
      problemPath: owner.problemPath, resolved: true
    },
    createdAtMs: Math.max(nowMs, last.createdAtMs + 1),
    numericCreatedAt: last.numericCreatedAt
  } as const;
}

export function parseArgs(argv: string[]): IOptions {
  const chats = argv.flatMap((arg, i) => {
    if (arg !== "--chat") return [];
    const path = argv[i + 1];
    if (!path || !isChatPath(path)) {
      throw new Error(`--chat needs a chat path like authed/<portal>/chatTutor/<id>: ${path}`);
    }
    return [path];
  });
  const projectAt = argv.indexOf("--project");
  const project = projectAt >= 0 ? argv[projectAt + 1] : undefined;
  if (projectAt >= 0 && (!project || project.startsWith("--"))) throw new Error("--project needs a project id");
  return { project, chats, notice: argv.includes("--notice"), apply: argv.includes("--apply") };
}

function toMessage(data: DocumentData): IMessage | undefined {
  const createdAt = data.createdAt;
  const numericCreatedAt = typeof createdAt === "number";
  const createdAtMs = numericCreatedAt ? createdAt : (createdAt as Timestamp | undefined)?.toMillis?.();
  if (typeof createdAtMs !== "number") return undefined;
  const { kind, uid, context_id, problemPath } = data;
  return { kind, uid, context_id, problemPath, createdAtMs, numericCreatedAt };
}

export async function moveChats(db: Firestore, options: IOptions, noticeText: string,
    makeTimestamp: (ms: number) => Timestamp, deleteField: () => unknown) {
  const pendingQuery = (chatPath: string) => {
    const prefix = `${chatPath}/messages/`;
    return db.collection("chatTutorPendingRequests")
      .where("sourcePath", ">=", prefix).where("sourcePath", "<", `${prefix}\uf8ff`).limit(1);
  };
  const noticeFor = async (chat: DocumentReference, read = (query: Query) => query.get()) => {
    const snapshot = await read(chat.collection("messages"));
    const messages = snapshot.docs.flatMap(doc => { const m = toMessage(doc.data()); return m ? [m] : []; });
    return placeNotice(messages, Date.now(), noticeText);
  };

  const refs = options.chats.length
    ? options.chats.map(path => db.doc(path))
    : (await db.collectionGroup("chatTutor").select(...kChatFields).get()).docs.map(doc => doc.ref);
  const counts = { chats: 0, learn: 0, noSession: 0, candidates: 0, moved: 0, skipped: 0, changed: 0 };
  const chats: Array<{ path: string; turn?: number; outcome: Outcome }> = [];

  for (const ref of refs) {
    if (!isChatPath(ref.path)) continue;
    const data = (await ref.get()).data();
    if (!data) {
      chats.push({ path: ref.path, outcome: "skip (no such chat)" });
      counts.skipped++;
      continue;
    }
    counts.chats++;
    if (data.flProtocol === "learn-v1") counts.learn++;
    if (!isOriginalProtocol(data)) {
      if (data.flSessionId === undefined) counts.noSession++;
      continue;
    }
    counts.candidates++;
    let reason = skipReason(data, !(await pendingQuery(ref.path).get()).empty);
    if (!reason && options.notice) {
      const placed = await noticeFor(ref);
      if ("problem" in placed) reason = placed.problem;
    }
    let outcome: Outcome;
    if (reason) {
      outcome = `skip (${reason})`;
    } else if (!options.apply) {
      outcome = "would move";
    } else {
      outcome = await db.runTransaction(async tx => {
        const fresh = (await tx.get(ref)).data();
        if (!isOriginalProtocol(fresh)) return "changed";
        const freshReason = skipReason(fresh!, !(await tx.get(pendingQuery(ref.path))).empty);
        if (freshReason) return `skip (${freshReason})` as const;
        const placed = options.notice ? await noticeFor(ref, query => tx.get(query)) : undefined;
        if (placed && "problem" in placed) return `skip (${placed.problem})` as const;
        tx.update(ref, { flSessionId: deleteField(), flTraceId: deleteField(), flTurn: deleteField() });
        if (placed) {
          const createdAt = placed.numericCreatedAt ? placed.createdAtMs : makeTimestamp(placed.createdAtMs);
          tx.set(ref.collection("messages").doc(kNoticeId), { ...placed.notice, createdAt });
        }
        return "moved";
      });
    }
    if (outcome === "moved") counts.moved++;
    else if (outcome === "changed") counts.changed++;
    else if (outcome !== "would move") counts.skipped++;
    chats.push({ path: ref.path, turn: data.flTurn, outcome });
    console.log(`${outcome}: ${ref.path}`);
  }
  return { counts, chats };
}

async function main() {
  // Imported lazily so the Jest test can import this module without loading firebase-admin or the
  // import.meta-using script-utils module.
  const admin = (await import("firebase-admin")).default;
  const fs = await import("fs");
  const { getScriptRootFilePath } = await import("../lib/script-utils.js");
  const { getRunSource, writeRunRefusal } = await import("../lib/migration-run.js");
  const { kNewSessionMessage } = await import("../../shared/chat-delivery.js");
  const options = parseArgs(process.argv.slice(2));
  const source = getRunSource(getScriptRootFilePath("."));
  const refusal = options.apply ? writeRunRefusal(source) : undefined;
  if (refusal) throw new Error(refusal);
  let project = options.project;
  if (project) {
    admin.initializeApp({ credential: admin.credential.applicationDefault(), projectId: project });
  } else {
    const keyPath = getScriptRootFilePath("serviceAccountKey.json");
    project = JSON.parse(fs.readFileSync(keyPath, "utf8")).project_id as string;
    admin.initializeApp({ credential: admin.credential.cert(keyPath) });
  }
  const db = admin.firestore();
  const learnNewSessions = (await db.doc("settings/chatTutor").get()).data()?.learnNewSessions;
  console.log(`${project}: ${options.apply ? "applying" : "dry run"}; learnNewSessions ${learnNewSessions}`);
  if (options.apply && learnNewSessions !== true) {
    throw new Error("settings/chatTutor.learnNewSessions isn't true, so a moved chat would reopen the original tutor");
  }
  const startedAt = new Date().toISOString();
  const results = await moveChats(db, options, kNewSessionMessage, ms => admin.firestore.Timestamp.fromMillis(ms),
    () => admin.firestore.FieldValue.delete());
  const outputDir = getScriptRootFilePath("output");
  fs.mkdirSync(outputDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const reportPath = `${outputDir}/move-fl-chats-to-learn-${stamp}.json`;
  const run = { project, source, startedAt, endedAt: new Date().toISOString(), learnNewSessions };
  fs.writeFileSync(reportPath, JSON.stringify({ run, options, results }, null, 2));
  console.log(JSON.stringify(results.counts));
  console.log(`report: ${reportPath}`);
  process.exit(0);
}

// Run only when invoked directly (via tsx), never when imported by the Jest test.
if (!process.env.JEST_WORKER_ID) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
