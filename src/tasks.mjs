// Task board: one ledger per task. Status: waiting -> doing -> review -> done.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, checkAgent, cleanPath, dataHome, isInside, listDir, needProject, newId } from './common.mjs';
import { read, update } from './ledger.mjs';
import { releaseTask } from './holds.mjs';
import { sendMessage } from './mailbox.mjs';

export const STATUSES = ['waiting', 'doing', 'review', 'done'];
const TASK_ID = /^\d{17}-[0-9a-f]{8}$/;
const home = () => path.join(dataHome(), 'tasks');

function text(value, name, max, required) {
  if (!value?.trim()) {
    if (required) throw new UserError(`${name} is empty`);
    return null;
  }
  if (value.length > max) throw new UserError(`${name} is over ${max} characters`);
  return value.trim();
}

export function createTask(me, a) {
  if (a.for) checkAgent(a.for, 'for');
  const at = new Date().toISOString();
  const task = {
    id: newId(), title: text(a.title, 'title', 200, true), details: text(a.details, 'details', 40000), project: needProject(a.project),
    status: 'waiting', for: a.for || null, owner: null, created_by: me, updated_at: at,
    history: [{ at, by: me, status: 'waiting', note: null }],
  };
  update(path.join(home(), task.id), () => task);
  if (task.for && task.for !== me) {
    sendMessage(me, { to: task.for, kind: 'task', project: task.project, body: `Task ${task.id}: ${task.title}\nRead it with list_tasks (id), take it with update_task (status doing).` });
  }
  return task;
}

/** Why me may not move this task to status, or null when it may. */
function refusal(t, me, status) {
  const move = `${t.status}>${status}`;
  const own = t.owner === me;
  switch (move) {
    case 'waiting>doing': return t.for && t.for !== me ? `it is meant for ${t.for}` : null;
    case 'waiting>done': return t.created_by === me ? null : `only ${t.created_by}, who created it, can close it unstarted`;
    case 'doing>review': case 'doing>done': case 'doing>waiting': return own ? null : `${t.owner} is working on it`;
    case 'review>done': case 'review>doing': return null;
    case 'review>waiting': return own ? null : `only ${t.owner} can give it up; to ask for changes use doing`;
    case 'doing>doing': return own ? 'your agent already took it, maybe in another session' : `${t.owner} already took it`;
    default: return `it is ${t.status}`;
  }
}

export function updateTask(me, { id, status, note }) {
  if (!STATUSES.includes(status)) throw new UserError(`status must be one of: ${STATUSES.join(', ')}`);
  note = text(note, 'note', 10000);
  load(id);
  let before;
  const task = update(path.join(home(), id), (t) => {
    const no = refusal(t, me, status);
    if (no) throw new UserError(`cannot move this task from ${t.status} to ${status}: ${no}`);
    if (t.status === 'review' && status === 'doing' && !note) throw new UserError('say in note what has to change');
    before = t;
    const at = new Date().toISOString();
    const owner = status === 'waiting' ? null : t.owner || (status === 'doing' ? me : null);
    return { ...t, status, owner, updated_at: at, history: [...t.history, { at, by: me, status, note }] };
  });
  // The move is saved by now: trouble with the rest must not look like a failed move.
  const trouble = [];
  const attempt = (f) => { try { return f(); } catch (e) { trouble.push(e.message); return []; } };
  const released = before.owner && ['waiting', 'done'].includes(status) ? attempt(() => releaseTask(id, before.owner)) : [];
  const tell = before.status !== 'waiting' ? [before.owner, before.created_by] : status === 'done' ? [before.for] : [];
  for (const to of new Set(tell)) {
    if (to && to !== me) attempt(() => sendMessage(me, { to, project: task.project, body: `Task ${id} (${task.title}): ${before.status} -> ${status}.${note ? `\n${note}` : ''}` }));
  }
  return { task, released, trouble };
}

function load(id) {
  const task = TASK_ID.test(id) && fs.existsSync(path.join(home(), id)) ? read(path.join(home(), id)) : null;
  if (!task) throw new UserError(`no task with id ${id}`);
  return task;
}

/** Throws unless me is working on this task. */
export function checkWorking(me, id) {
  const t = load(id);
  if (t.owner !== me || t.status === 'done') throw new UserError(`task ${id} is ${t.status}${t.owner ? `, owner ${t.owner}` : ''}; take it with update_task before holding files for it`);
}

/** With id: that task in full. Otherwise a summary of each task, last changed first. */
export function listTasks({ id, project, include_done = false, limit = 30 } = {}) {
  if (id) return [load(id)];
  const want = project ? cleanPath(project) : null;
  limit = Math.min(Math.max(Math.trunc(limit) || 30, 1), 100);
  const all = listDir(home()).filter((d) => TASK_ID.test(d.name)).map((d) => {
    try { return read(path.join(home(), d.name)); } catch (e) { console.error(e.message); return null; } // one damaged task must not hide the others
  });
  return all.filter((t) => t && (include_done || t.status !== 'done') && (!want || isInside(want, t.project) || isInside(t.project, want)))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, limit)
    .map(({ details, history, ...t }) => ({ ...t, last_note: history.findLast((h) => h.note)?.note.slice(0, 300) || null }));
}
