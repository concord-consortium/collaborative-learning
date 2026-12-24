// Public Learn stream verifier, pinned from examples/quest/quest.ts at 88692e7281ca37d1ccbcb25c70014494d6540fae.
// Transport validation only; teaching text is preserved verbatim.
// Differences from that copy:
// - questReceipt requires its seven keys and accepts keys added after them (upstream requires exactly the seven).
// - A later safety_update for the same turn can raise the level, never lower it (upstream has no safety_update),
//   so the level returned is the turn's final level: the highest of its safety_status and any safety_update.
// - presentationPacket: a reply from CLUE's native releases carries only the display part, which holds the packet
//   (upstream requires conversation and display).
// - Only the stream verifier is vendored: upstream's parseQuestResponse, execute and main are left out.
// - CRLF is normalized with replace(/\r\n/g) rather than replaceAll, with the same behavior.
// - The safety receipt check is the exported isSafetyReceipt, so the early-reply watcher checks receipts the same way.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
function questReceipt(q: Row) {
  const keys = ['mode', 'posture', 'composition_hash', 'turn_index', 'team_dialog', 'repairs', 'validation_failures'];
  return q && typeof q === 'object' && !Array.isArray(q) && keys.every(k => Object.prototype.hasOwnProperty.call(q, k))
    && typeof q.mode === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/.test(q.mode) && ['guided', 'feedback', 'explain', 'diagnostic'].includes(q.posture)
    && typeof q.composition_hash === 'string' && /^[a-f0-9]{64}$/.test(q.composition_hash) && Number.isSafeInteger(q.turn_index) && q.turn_index >= 0 && typeof q.team_dialog === 'boolean'
    && ['repairs', 'validation_failures'].every(k => Array.isArray(q[k]) && q[k].length <= 64 && q[k].every((v: unknown) => typeof v === 'string' && /^[a-z_]+(?::[a-z_]+)?$/.test(v)));
}
export function isSafetyReceipt(s: Row | undefined) {
  return !!s && s.schema_version === 1 && ['unknown', 'clear', 'watch', 'warning', 'critical'].includes(s.level)
    && s.evaluated === (s.level !== 'unknown') && ['none', 'support', 'escalate'].includes(s.response_action) && ['governed_turn', 'backstop'].includes(s.source);
}
const rank = (level: unknown) => ['clear', 'watch', 'warning', 'critical'].indexOf(level as string);
function verify(result: Row, requireEnd = false, presentationPacket = false) {
  const s = result.safety_status, c = result.commercial;
  if (!result.request_id || !result.session_id || result.stop_reason !== 'end_turn' || typeof result.session_ended !== 'boolean'
    || requireEnd && !result.session_ended || !questReceipt(result.quest)
    || s?.type !== 'safety_status' || !isSafetyReceipt(s)
    || !c || !['listing', 'band', 'rate_version'].every(k => typeof c[k] === 'string' && c[k])
    || ![0, 1].includes(c.billable_units) || !Number.isSafeInteger(c.charge?.amount_micro_usd) || c.charge.amount_micro_usd < 0 || c.charge.currency !== 'USD'
    || !['settled', 'released', 'reserved'].includes(c.settlement) || (c.billable_units === 0 && c.charge.amount_micro_usd !== 0)
    || (c.settlement === 'released' && c.billable_units !== 0) || !Array.isArray(result.parts) || result.parts.length > 4096
    || result.parts.some((p: Row) => !(['conversation', 'display'].includes(p.part) || result.quest.team_dialog && p.part === 'frame') || typeof p.text !== 'string')
    || (presentationPacket && result.parts.some((p: Row) => p.part !== 'display'))
    || !(presentationPacket ? ['display'] : ['conversation', 'display']).every(part => result.parts.some((p: Row) => p.part === part && p.text.trim()))) throw new Error('Incomplete or unverified Learn result; recover the original request');
  // Project only public fields. Never return unknown events or raw internal carriers.
  return { request_id: result.request_id, session_id: result.session_id, parts: result.parts.map((p: Row) => ({ part: p.part, text: p.text })),
    safety_status: Object.fromEntries(['type', 'schema_version', 'evaluated', 'level', 'response_action', 'source'].map(k => [k, s[k]])), quest: result.quest,
    commercial: { ...Object.fromEntries(['listing', 'band', 'rate_version', 'billable_units', 'settlement'].map(k => [k, c[k]])), charge: { amount_micro_usd: c.charge.amount_micro_usd, currency: c.charge.currency } },
    session_ended: result.session_ended, stop_reason: result.stop_reason };
}
export function parseQuestStream(source: string, requireEnd = false, expectedSession?: string, presentationPacket = false) {
  let request: string | undefined, session: string | undefined, safety: Row | undefined, quest: Row | undefined;
  let ended = false, complete = false, commercial: Row | undefined;
  const parts: { part: string; text: string }[] = [];
  for (const frame of source.replace(/\r\n/g, '\n').split('\n\n')) {
    const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) continue;
    const event = JSON.parse(data);
    if (complete || event.type === 'error') throw new Error('Interrupted or invalid stream; recover original request ' + (request ?? ''));
    if (event.type === 'metadata') {
      if (request || typeof event.request_id !== 'string' || typeof event.sessionId !== 'string' || expectedSession && event.sessionId !== expectedSession) throw new Error('Invalid stream identity');
      request = event.request_id; session = event.sessionId;
    } else {
      if (!request) throw new Error('Missing stream identity');
      if (event.type === 'content') { parts.push({ part: event.part, text: event.text }); }
      else if (event.type === 'safety_status') { if (safety) throw new Error('Duplicate safety receipt'); safety = event; }
      // A later safety_update has the same fields. It only raises the level, for this same turn.
      else if (event.type === 'safety_update') { if (safety && rank(event.level) > rank(safety.level)) safety = { ...event, type: 'safety_status' }; }
      else if (event.type === 'quest_receipt') { if (quest) throw new Error('Duplicate Learn receipt'); quest = event.receipt; }
      else if (event.type === 'session_ended') { if (event.sessionId !== session) throw new Error('Invalid closeout identity'); ended = true; }
      else if (event.type === 'done') {
        if (event.sessionId !== session || event.commercial?.request_id !== request || event.stopReason !== 'end_turn') throw new Error('Invalid final identity');
        commercial = event.commercial; complete = true;
      }
    }
  }
  if (!complete) throw new Error('Incomplete stream; recover original request ' + (request ?? ''));
  return verify({ request_id: request, session_id: session, parts, safety_status: safety, quest, commercial, session_ended: ended, stop_reason: 'end_turn' }, requireEnd, presentationPacket);
}
/* eslint-enable @typescript-eslint/no-explicit-any */
