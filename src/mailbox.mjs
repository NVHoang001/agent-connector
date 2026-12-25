// Shared mailbox: one JSON file per message, one empty marker file per (reader, message).
// Nothing is ever rewritten, so three servers can use it at once without locks.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { update } from './ledger.mjs';
import { UserError, checkAgent, cleanPath, dataHome, listDir, newId, readJson, writeAtomic } from './common.mjs';
import { aboutFolder } from './workspace.mjs';

const MSG_ID = /^\d{17}-[0-9a-f]{8}$/;
const MAX_BODY = 50000;
const inbox = (agent) => path.join(dataHome(), 'messages', agent);
const marks = (agent) => path.join(dataHome(), 'read', agent);
export const MAX_REPLIES = 6;

// Reserve before publishing. A crash may cost a turn, but cannot grant extra turns.
// All branches compete for the same slots, including replies from other processes.
function reserveReply(msg) {
  const parent = readJson(path.join(inbox(msg.from), `${msg.reply_to}.json`));
  if (parent?.id !== msg.reply_to || parent.to !== msg.from) {
    throw new UserError('reply_to must identify a message in your inbox');
  }
  msg.project ??= parent.project;
  // Older messages have no thread metadata. Start counting at that message.
  const root = parent.thread_id ?? parent.id;
  if (!MSG_ID.test(root)) throw new UserError('invalid discussion id');
  const key = createHash('sha256').update(JSON.stringify([
    msg.from, msg.to, msg.body.trim().replace(/\s+/g, ' '),
  ])).digest('hex');
  const state = update(path.join(dataHome(), 'discussions', root), (previous) => {
    const keys = previous ? previous.keys : [];
    if (!Array.isArray(keys)) throw new UserError('damaged discussion ledger');
    if (keys.length >= MAX_REPLIES || keys.includes(key)) {
      const reason = keys.length >= MAX_REPLIES ? 'reply limit reached' : 'duplicate reply';
      throw new UserError(`Discussion stopped: ${reason}. Do not retry or start another thread. Summarize unresolved points for the user.`);
    }
    return { keys: [...keys, key] };
  });
  msg.thread_id = root;
  msg.reply_number = state.keys.length;
}

export function sendMessage(from, { to, body, project, kind = 'message', reply_to }) {
  checkAgent(from, 'sender');
  checkAgent(to, 'to');
  if (to === from) throw new UserError('to must be another agent');
  if (!['message', 'task'].includes(kind)) throw new UserError('kind must be message or task');
  if (typeof body !== 'string' || !body.trim()) throw new UserError('body is empty');
  if (body.length > MAX_BODY) throw new UserError(`body is over ${MAX_BODY} characters; put it in a file in the repo and send the path`);
  if (reply_to != null && !MSG_ID.test(reply_to)) throw new UserError('reply_to must be a message id');
  if (project?.length > 1000) throw new UserError('project is not a path');
  const msg = { id: newId(), from, to, kind, project: cleanPath(project), reply_to: reply_to || null, sent_at: new Date().toISOString(), body };
  if (reply_to) reserveReply(msg);
  writeAtomic(path.join(inbox(to), `${msg.id}.json`), JSON.stringify(msg, null, 2));
  return msg;
}

/** Oldest first. A message with no project is visible everywhere. */
export function pending(agent, { project, include_read = false } = {}) {
  checkAgent(agent);
  const about = project ? aboutFolder(project) : null;
  const seen = new Set(listDir(marks(agent)).map((d) => d.name));
  return listDir(inbox(agent))
    .map((d) => d.name.replace(/\.json$/, ''))
    .filter((id) => MSG_ID.test(id) && (include_read || !seen.has(id)))
    .sort()
    .map((id) => readJson(path.join(inbox(agent), `${id}.json`)))
    .filter((m) => m && (!about || !m.project || about(m.project)));
}

// Codex shows an agent about 40 KB of one tool answer and silently cuts the middle out. Whatever is
// marked as read must have fitted, so an answer stays below that.
const MAX_ANSWER = 24000;
// A client may escape the answer once more before it cuts, which doubles a text full of quotes.
const size = (m) => {
  const text = JSON.stringify(m, null, 1);
  return Math.max(Buffer.byteLength(text), 0.7 * Buffer.byteLength(JSON.stringify(text)));
};

/** The part of a long body that fits, from a character offset. next is null when the end is reached. */
function partOf(m, from) {
  const { body, ...rest } = m;
  if (!Number.isInteger(from) || from < 0 || from >= body.length) throw new UserError(`from must be between 0 and ${body.length - 1}`);
  let low = 1, high = body.length - from; // the longest piece that fits
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (size({ ...rest, body: body.slice(from, from + middle) }) <= MAX_ANSWER) low = middle; else high = middle - 1;
  }
  let end = from + low;
  if (end < body.length && end - from > 1 && /[\uD800-\uDBFF]/.test(body[end - 1])) end--; // keep a surrogate pair whole
  return { ...rest, body: body.slice(from, end), body_from: from, body_length: body.length, next_from: end < body.length ? end : null };
}

/** Marks as read only what is returned to its end. With id: that message, from a character offset. before: only messages older than that id. */
export function readMessages(agent, { project, include_read = false, limit = 20, id, from = 0, before } = {}) {
  limit = Math.min(Math.max(Math.trunc(limit) || 20, 1), 100);
  let messages, remaining = 0;
  if (id) {
    const m = MSG_ID.test(id) ? readJson(path.join(inbox(agent), `${id}.json`)) : null;
    if (!m) throw new UserError(`no message with id ${id} in your inbox`);
    messages = [partOf(m, from)];
    remaining = pending(agent, { project: project || m.project }).filter((other) => other.id !== id).length;
  } else {
    const all = pending(agent, { project, include_read }).filter((m) => !before || m.id < before);
    const wanted = include_read ? all.slice(-limit).reverse() : all.slice(0, limit); // most wanted first
    messages = [];
    let used = 0;
    for (const m of wanted) {
      used += size(m);
      if (used > MAX_ANSWER) break;
      messages.push(m);
    }
    if (!messages.length && wanted.length) messages = [partOf(wanted[0], 0)];
    remaining = all.length - messages.length;
    if (include_read) messages.reverse();
  }
  fs.mkdirSync(marks(agent), { recursive: true });
  for (const m of messages) if (m.next_from == null) fs.writeFileSync(path.join(marks(agent), m.id), '');
  return { messages, remaining };
}
