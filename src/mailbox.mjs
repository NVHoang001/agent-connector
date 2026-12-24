// Shared mailbox: one JSON file per message, one empty marker file per (reader, message).
// Nothing is ever rewritten, so three servers can use it at once without locks.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, checkAgent, cleanPath, dataHome, listDir, newId, readJson, writeAtomic } from './common.mjs';
import { aboutFolder } from './workspace.mjs';

const MSG_ID = /^\d{17}-[0-9a-f]{8}$/;
const MAX_BODY = 50000;
const inbox = (agent) => path.join(dataHome(), 'messages', agent);
const marks = (agent) => path.join(dataHome(), 'read', agent);

export function sendMessage(from, { to, body, project, kind = 'message', reply_to }) {
  checkAgent(from, 'sender');
  checkAgent(to, 'to');
  if (to === from) throw new UserError('to must be another agent');
  if (!['message', 'task'].includes(kind)) throw new UserError('kind must be message or task');
  if (typeof body !== 'string' || !body.trim()) throw new UserError('body is empty');
  if (body.length > MAX_BODY) throw new UserError(`body is over ${MAX_BODY} characters; put it in a file in the repo and send the path`);
  if (reply_to && !MSG_ID.test(reply_to)) throw new UserError('reply_to must be a message id');
  const msg = { id: newId(), from, to, kind, project: cleanPath(project), reply_to: reply_to || null, sent_at: new Date().toISOString(), body };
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

export function readMessages(agent, { project, include_read = false, limit = 20 } = {}) {
  limit = Math.min(Math.max(Math.trunc(limit) || 20, 1), 100);
  const all = pending(agent, { project, include_read });
  const messages = include_read ? all.slice(-limit) : all.slice(0, limit);
  fs.mkdirSync(marks(agent), { recursive: true });
  for (const m of messages) fs.writeFileSync(path.join(marks(agent), m.id), '');
  return { messages, remaining: all.length - messages.length };
}
