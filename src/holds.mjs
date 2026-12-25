// File holds: while one agent holds a file or folder, hook.mjs stops the other agents' edits to it.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, cleanPath, dataHome, isInside, needProject, realPath, samePath } from './common.mjs';
import { prune, read, update } from './ledger.mjs';

const HOURS = 4;
// The worktree of a task stays held until the task is done or given up, however long that takes.
// A far date instead of a missing one, so that servers still running older code honour it too.
const TASK_END = '9999-12-31T00:00:00.000Z';
const MAX_PATHS = 100;
const MAX_NOTE = 300;
const ledger = () => path.join(dataHome(), 'holds');
const unexpired = (state) => (state?.holds || []).filter((h) => Date.parse(h.until) > Date.now());
const active = (state) => unexpired(state).filter((h) => h.until !== TASK_END || !taskEnded(h));

/** A crash between ending a task and releasing its worktree must not leave a hold that nobody can clear. */
function taskEnded(h) {
  let t;
  try { t = read(path.join(dataHome(), 'tasks', h.task)); } catch { return false; } // unreadable: keep the protection
  return !t || t.owner !== h.by || t.status === 'done' || t.claim !== h.claim;
}

export const untilText = (h) => (h.until === TASK_END ? 'its task ends' : new Date(h.until).toLocaleString('sv').slice(0, 16));

export const describe = (h) => `${h.path} is held by ${h.by} until ${untilText(h)}${h.note ? ` (${h.note})` : ''}`;

function pathsIn(project, paths) {
  const root = realPath(needProject(project));
  if (!fs.existsSync(root)) throw new UserError(`project folder does not exist: ${root}`);
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_PATHS || paths.some((p) => typeof p !== 'string' || !p.trim())) {
    throw new UserError(`paths must be a list of 1 to ${MAX_PATHS} file or folder paths`);
  }
  const all = paths.map((p) => {
    p = p.trim();
    if (/[*?]/.test(p.replace(/^\\\\\?\\/, ''))) throw new UserError(`patterns do not work, give the file or its folder: ${p}`);
    const given = cleanPath(/^file:/i.test(p) || path.isAbsolute(p) ? p : path.resolve(root, p));
    const full = given && realPath(given);
    if (!full || !isInside(full, root) || samePath(full, root)) throw new UserError(`not a file or folder inside project: ${p}`);
    return full;
  });
  return all.filter((p, i) => all.findIndex((q) => samePath(p, q)) === i);
}

/** All paths or none. Holding again what you already hold renews it, with its task and note unless new ones are given. */
export function holdFiles(me, { project, paths, task, note, claim, untilTaskEnds = false }) {
  const full = pathsIn(project, paths);
  if (note?.length > MAX_NOTE) throw new UserError(`note is over ${MAX_NOTE} characters`);
  let mine;
  update(ledger(), (state) => {
    const now = active(state);
    const taken = now.filter((h) => h.by !== me && full.some((p) => isInside(p, h.path) || isInside(h.path, p)));
    if (taken.length) throw new UserError(`nothing was held, because:\n${taken.map(describe).join('\n')}`);
    const soon = new Date(Date.now() + HOURS * 3600000).toISOString();
    mine = full.map((p) => {
      const old = now.find((h) => h.by === me && samePath(p, h.path));
      if (old?.until === TASK_END && !untilTaskEnds) return old;
      const until = untilTaskEnds ? TASK_END : soon;
      return { path: p, by: me, task: task || old?.task || null, note: note || old?.note || null, until, claim: task ? claim : old?.claim };
    });
    return { holds: [...now.filter((h) => h.by !== me || !full.some((p) => samePath(p, h.path))), ...mine] };
  });
  prune(ledger());
  return mine;
}

/** Releases this agent's own holds: the given paths and what lies below them, or all in the project.
 *  Without paths the worktrees of unfinished tasks stay held: they end with their task, and an agent that
 *  tidies up after one piece of work must not open another session's worktree to everybody. */
export function releaseFiles(me, { project, paths }) {
  const full = paths ? pathsIn(project, paths) : [realPath(needProject(project))];
  const gone = release((h) => h.by === me && full.some((p) => isInside(h.path, p)) && (paths || h.until !== TASK_END || taskEnded(h)));
  if (!gone.length) {
    const wider = active(read(ledger())).find((h) => h.by === me && full.some((p) => isInside(p, h.path)));
    if (wider && wider.until !== TASK_END) throw new UserError(`you hold the whole folder ${wider.path}; release that`);
    if (wider && paths) throw new UserError(`${wider.path} is the worktree of an unfinished task and stays held until the task is done or given up`);
  }
  return gone;
}

export const releaseTask = (task, by, claim) => release((h) => h.task === task && h.by === by && (!claim || h.claim === claim));

function release(matches) {
  let gone;
  update(ledger(), (state) => {
    const now = unexpired(state);
    gone = now.filter(matches);
    return gone.length ? { holds: now.filter((h) => !matches(h)) } : undefined;
  });
  return gone;
}

export function listHolds({ project } = {}) {
  const want = project ? realPath(cleanPath(project)) : null;
  return active(read(ledger())).filter((h) => !want || isInside(h.path, want) || isInside(want, h.path));
}

/** Holds of other agents that forbid changing these absolute paths. */
export function blocking(me, files) {
  const real = files.map(realPath);
  return active(read(ledger())).filter((h) => h.by !== me && real.some((f) => isInside(f, h.path) || isInside(h.path, f)));
}
