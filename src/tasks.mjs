// Task board: one ledger per task. Status: waiting -> doing -> review -> done.
// Where the user chose a coordinator, only that agent accepts or returns work and frees stuck tasks.
import fs from 'node:fs';
import path from 'node:path';
import { MAX_ANSWER, UserError, answerSize, checkAgent, dataHome, listDir, needProject, newId, pieceEnd, realPath, samePath } from './common.mjs';
import { read, update } from './ledger.mjs';
import { holdFiles, releaseTask } from './holds.mjs';
import { sendMessage } from './mailbox.mjs';
import { aboutFolder, coordinatorOf, repoOf } from './workspace.mjs';
import { checkRecovery, commitWorktree, inspectWorktree, openWorktree, STARTED, stillRuns, unsettledWork } from './worktree.mjs';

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
  const project = repoOf(realPath(needProject(a.project)));
  const task = {
    id: newId(), title: text(a.title, 'title', 200, true), details: text(a.details, 'details', 40000), project,
    git_required: fs.existsSync(path.join(project, '.git')),
    status: 'waiting', for: a.for || null, owner: null, worktree: null, created_by: me, updated_at: at,
    history: [{ at, by: me, status: 'waiting', note: null }],
  };
  update(path.join(home(), task.id), () => task);
  const { trouble, attempt } = afterwards();
  if (task.for && task.for !== me) {
    attempt(() => sendMessage(me, { to: task.for, kind: 'task', project: task.project, body: `Task ${task.id}: ${task.title}\nRead it with list_tasks (id), take it with update_task (status doing).` }));
  }
  attempt(() => {
    const lead = coordinatorOf(task.project);
    if (lead && lead !== me && lead !== task.for) sendMessage(me, { to: lead, project: task.project, body: `New task on the board, ${task.id}: ${task.title}` });
  });
  return { ...task, trouble };
}

/** For steps after the main change is saved: their trouble is reported, but must not look like a failed change. */
function afterwards() {
  const trouble = [];
  return { trouble, attempt: (f) => { try { return f(); } catch (e) { trouble.push(e.message); return []; } } };
}

/** Why me may not move this task to status, or null when it may. */
function refusal(t, me, status, lead) {
  const move = `${t.status}>${status}`;
  const own = t.owner === me;
  switch (move) {
    case 'waiting>doing': return t.for && t.for !== me ? `it is meant for ${t.for}` : null;
    case 'waiting>done': return t.created_by === me || lead === me ? null : `only ${t.created_by}, who created it, can close it unstarted`;
    case 'doing>done': if (own && lead && lead !== me) return `${lead} coordinates this repo and accepts the work; use review`; // falls through
    case 'doing>review': return own ? null : `${t.owner} is working on it`;
    case 'doing>waiting': return own || lead === me ? null : `${t.owner} is working on it`;
    case 'review>done': case 'review>doing': return !lead || lead === me ? null : `${lead} coordinates this repo and decides on finished work`;
    case 'review>waiting': return own || lead === me ? null : `only ${t.owner} can give it up; to ask for changes use doing`;
    case 'doing>doing': return !own ? `${t.owner} already took it` : `your agent already took it, maybe in another session. ${t.preparing
      ? 'Its worktree is still being created, which takes minutes in a large repo: look again with list_tasks and this id. If the session that took it was closed, give it up (waiting) and take it again'
      : t.worktree ? `If it was you, for instance because your tool stopped waiting for the answer, go on in its worktree ${t.worktree.path}` : 'If it was you, go on'}`;
    default: return `it is ${t.status}`;
  }
}

// A timeout alone is not proof that Git stopped. Only return abandoned work
// to waiting, after checking the owning process and Git's own locks.
function recoverable(t, status, note, commit) {
  const lock = t.committing;
  if (!lock) return;
  if (Date.now() >= lock.until && status === 'waiting' && note && !commit) {
    if (!stillRuns(lock.pid, lock.started_at)) {
      checkRecovery(t.worktree);
      return lock.token;
    }
  }
  throw new UserError('Git operation in progress. If the owner process died, inspect Git and return to waiting with a note after 15 minutes.');
}

export async function updateTask(me, { id, status, note, commit, allow_secret_files = false, accept_as_is = false }) {
  if (!STATUSES.includes(status)) throw new UserError(`status must be one of: ${STATUSES.join(', ')}`);
  note = text(note, 'note', 10000);
  commit = text(commit, 'commit', 5000);
  const initial = load(id);
  const dir = path.join(home(), id);
  const token = newId();
  const recovery = recoverable(initial, status, note, commit);
  const check = (t) => {
    if (t.committing && t.committing.token !== recovery) throw new UserError('Git operation in progress.');
    const no = refusal(t, me, status, coordinatorOf(t.project));
    if (no) throw new UserError(`cannot move this task from ${t.status} to ${status}: ${no}`);
    if (t.preparing && status !== 'waiting') throw new UserError('Worktree setup in progress.');
    if (initial.history.length !== t.history.length) throw new UserError('Task changed. Read it again.');
    if (t.status === 'review' && status === 'doing' && !note) throw new UserError('say in note what has to change');
  };
  // Before a commit is made: closing a task must not hide work that nobody reviewed or that is in no commit.
  let unsettled = null;
  if (status === 'done' && initial.worktree && !commit) {
    check(initial);
    unsettled = unsettledWork(initial.worktree, initial.status === 'review' ? initial.review : null);
    if (unsettled && !accept_as_is) {
      throw new UserError(`not closed: ${unsettled}. ${fs.existsSync(initial.worktree.path) ? 'Have it committed and handed in again (status doing, then review), or look at exactly that and repeat with accept_as_is.' : 'If the work was merged or is not needed, repeat with accept_as_is; otherwise tell the user.'}`);
    }
  }
  let committed = null, review, before, task;
  if (commit && initial.status === 'review' && status === 'done') {
    throw new UserError('not committed: a commit now would add work nobody reviewed. Send it back with doing and a note, then hand it in again with commit.');
  }
  const guard = Boolean(commit || (initial.worktree && status === 'review'));
  if (guard) {
    update(dir, t => {
      check(t);
      if (t.owner !== me || !t.worktree) throw new UserError('commit works only for a task of yours that has a worktree');
      return { ...t, committing: { token, pid: process.pid, started_at: STARTED, until: Date.now() + 900000 } };
    });
  }
  try {
    if (commit) committed = commitWorktree(initial.worktree, commit, allow_secret_files);
    if (initial.worktree && status === 'review') review = inspectWorktree(initial.worktree);
    task = update(dir, t => {
      if (guard) {
        if (t.committing?.token !== token) throw new UserError('Git reservation changed. Inspect Git before continuing.');
      } else check(t);
      before = t;
      const at = new Date().toISOString();
      const owner = status === 'waiting' ? null : t.owner || (status === 'doing' ? me : null);
      const preparing = t.status === 'waiting' && status === 'doing' ? token : undefined;
      const claim = preparing || (owner ? t.claim : undefined);
      return { ...t, status, owner, preparing, claim, committing: undefined, review, updated_at: at,
        history: [...t.history, { at, by: me, status, note, review }] };
    });
  } catch (e) {
    if (guard) update(dir, t => t.committing?.token === token ? { ...t, committing: undefined } : undefined);
    throw e;
  }
  const { trouble, attempt } = afterwards();
  const released = before.owner && ['waiting', 'done'].includes(status) ? attempt(() => releaseTask(id, before.owner, before.claim)) : [];
  let worktree = null;
  if (task.preparing) {
    let held = false;
    try {
      const made = await openWorktree(task); // may take a while; the coordinator can take the task back meanwhile
      if (made) {
        if (load(id).preparing !== token) throw new UserError('the task was taken back during worktree setup');
        holdFiles(me, { project: task.project, paths: [made.path], task: id, note: 'worktree of this task', claim: token, untilTaskEnds: true });
        held = true;
      }
      task = update(dir, t => {
        if (t.preparing !== token) throw new UserError('the task was taken back during worktree setup');
        return { ...t, preparing: undefined, worktree: made ? { path: made.path, branch: made.branch } : null };
      });
      worktree = made;
    } catch (e) {
      if (held) attempt(() => releaseTask(id, me, token));
      update(dir, t => {
        if (t.preparing !== token) return;
        const at = new Date().toISOString();
        return { ...t, status: 'waiting', owner: null, preparing: undefined, claim: undefined, updated_at: at,
          history: [...t.history, { at, by: me, status: 'waiting', note: 'Worktree setup failed.' }] };
      });
      throw new UserError(`Worktree setup failed. Do not edit the main folder. Check the task before retrying. ${e.message}`);
    }
  }
  const summary = review ? ` HEAD ${review.head}, ${review.uncommitted} uncommitted change(s).` : '';
  const tell = before.status !== 'waiting' ? [before.owner, before.created_by, coordinatorOf(task.project)] : status === 'done' ? [before.for] : [];
  for (const to of new Set(tell)) {
    if (to && to !== me) attempt(() => sendMessage(me, { to, project: task.project, body: `Task ${id} (${task.title}): ${before.status} -> ${status}.${summary}${note ? `\n${note}` : ''}` }));
  }
  return { task, released, trouble, worktree, committed, unsettled };
}

function load(id) {
  const task = TASK_ID.test(id) && fs.existsSync(path.join(home(), id)) ? read(path.join(home(), id)) : null;
  if (!task) throw new UserError(`no task with id ${id}`);
  return task;
}

/** Throws unless me is working on this task. */
export function checkWorking(me, id) {
  const t = load(id);
  if (t.preparing) throw new UserError('Worktree setup in progress.');
  if (t.owner !== me || t.status === 'done') throw new UserError(`task ${id} is ${t.status}${t.owner ? `, owner ${t.owner}` : ''}; take it with update_task before holding files for it`);
  return t.claim;
}

// Stream the latest versions so closed tasks and large histories are not kept in RAM.
export function* taskRecords(onError = e => console.error(e.message), skip) {
  for (const d of listDir(home())) {
    if (!TASK_ID.test(d.name) || skip?.has(d.name)) continue;
    try {
      const t = read(path.join(home(), d.name));
      if (t) yield t;
    } catch (e) { onError(e); }
  }
}

// Done is terminal. Cache only ids, in this server, for open-task summaries.
// Health checks, explicit ids and history requests always read the ledger.
const closed = new Set();
let closedHome;

/** One task in full. A long one comes as text in pages, what the reader needs first: state, last entry, details, older entries. */
export function showTask(id, from) {
  const task = load(id);
  const whole = JSON.stringify(task, null, 1);
  if (!from && answerSize(whole) <= MAX_ANSWER) return whole;
  const { details, history, ...state } = task;
  const entry = (h, i) => `--- history ${i + 1} of ${history.length}: ${h.at} ${h.by} -> ${h.status}${h.review ? `, HEAD ${h.review.head}, ${h.review.uncommitted} uncommitted` : ''}\n${h.note || '(no note)'}`;
  const [last, ...older] = history.map(entry).reverse();
  const text = [JSON.stringify(state, null, 1), last, `--- details\n${details || '(none)'}`, ...older].join('\n');
  const end = pieceEnd(text, from || 0, (piece) => answerSize(piece) <= MAX_ANSWER);
  return `Task ${id}, changed ${task.updated_at}, characters ${from || 0} to ${end} of ${text.length}. `
    + `${end < text.length ? `Not complete: call again with id and from ${end}. ` : 'This is the end. '}If the change time differs from the previous page, start again without from.\n${text.slice(from || 0, end)}`;
}

/** For the coordinator the user just chose: messages about these tasks went to the one before. Returns what waits, or null. */
export function handOver(me, repo, lead) {
  const count = {};
  for (const t of taskRecords()) if (t.status !== 'done' && samePath(t.project, repo)) count[t.status] = (count[t.status] || 0) + 1;
  const open = STATUSES.filter((s) => count[s]).map((s) => `${count[s]} ${s}`).join(', ');
  if (!open) return null;
  if (lead !== me) sendMessage(me, { to: lead, project: repo, body: `You now coordinate this repo. Open tasks: ${open}. See them with list_tasks; those in review wait for your decision.` });
  return open;
}

/** A summary of each task, last changed first, and how many match in all. */
export function listTasks({ project, include_done = false, limit = 30, skip = 0 } = {}) {
  const about = project ? aboutFolder(project) : null;
  limit = Math.min(Math.max(Math.trunc(limit) || 30, 1), 100);
  if (closedHome !== home()) { closed.clear(); closedHome = home(); }
  const all = [];
  for (const { details, history, ...t } of taskRecords(undefined, include_done ? undefined : closed)) {
    if (t.status === 'done') {
      if (closed.size < 10000) closed.add(t.id);
      if (!include_done) continue;
    }
    if (about && !about(t.project)) continue;
    const more = details?.length > 200 && { details_cut: `${details.length} characters in all; read them with list_tasks and this id` };
    all.push({ ...t, ...(details && { details_start: details.slice(0, 200) }), ...more, last_note: history.findLast(h => h.note)?.note.slice(0, 300) || null });
  }
  skip = Math.max(Math.trunc(skip) || 0, 0);
  return { total: all.length, tasks: all.sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(skip, skip + limit) };
}
