// What the agents share about one repo: the coordinator the user chose, which rule files each tool
// loads by itself, and who edited last. hook.mjs calls most of this, so it starts no other program.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AGENTS, UserError, cleanPath, dataHome, isInside, needProject, readJson, realPath, samePath, writeAtomic } from './common.mjs';
import { read, update } from './ledger.mjs';

const ledger = () => path.join(dataHome(), 'workspaces');
const RECENT_MS = 15 * 60000;

/** Folder of the git checkout (main folder or worktree) that holds p; p itself outside git. */
export function checkoutOf(p) {
  for (let at = p; ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return at;
    if (path.dirname(at) === at) return p;
  }
}

/** Main folder of the repo that holds p, also when p is in one of its worktrees. */
export function repoOf(p) {
  const top = checkoutOf(p);
  let link;
  try { link = fs.readFileSync(path.join(top, '.git'), 'utf8'); } catch { return top; } // a folder, or no git
  const main = link.match(/^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/)?.[1];
  return main ? realPath(path.resolve(top, main)) : top;
}

/** Test for items stored with a project: true when it is about the folder p, or about the repo p is a worktree of. */
export function aboutFolder(p) {
  const wants = [cleanPath(p), repoOf(realPath(cleanPath(p)))];
  return (project) => wants.some((w) => isInside(w, project) || isInside(project, w));
}

export function setCoordinator(me, { project, agent }) {
  const repo = repoOf(realPath(needProject(project)));
  if (!fs.existsSync(repo)) throw new UserError(`project folder does not exist: ${repo}`);
  if (agent !== 'none' && !AGENTS.includes(agent)) throw new UserError(`agent must be one of: ${AGENTS.join(', ')}, none`);
  update(ledger(), (state) => {
    const others = (state?.repos || []).filter((r) => !samePath(r.project, repo));
    return { repos: agent === 'none' ? others : [...others, { project: repo, coordinator: agent, set_by: me, set_at: new Date().toISOString() }] };
  });
  return repo;
}

/** The agent the user chose for the repo that holds p, or null. */
export function coordinatorOf(p) {
  const repo = repoOf(realPath(p));
  const git = fs.existsSync(path.join(repo, '.git')); // a repo inside another repo has its own coordinator
  return (read(ledger())?.repos || []).filter((r) => (git ? samePath(repo, r.project) : isInside(repo, r.project)))
    .sort((a, b) => b.project.length - a.project.length)[0]?.coordinator || null;
}

// Measured on the real tools: none of them loads another tool's file.
const RULES = {
  claude: ['CLAUDE.md', '.claude/CLAUDE.md'],
  codex: ['AGENTS.md'],
  antigravity: ['AGENTS.md', 'GEMINI.md'],
};

/** Rule files of the checkout that this agent's tool does not load, when it loads none at all. */
export function unseenRules(agent, p) {
  const top = checkoutOf(p);
  const has = (f) => fs.existsSync(path.join(top, f));
  if (RULES[agent].some(has)) return [];
  return [...new Set(Object.values(RULES).flat())].filter(has).map((f) => path.join(top, f));
}

const editMark = (agent, top) => path.join(dataHome(), 'edits', agent, `${createHash('sha1').update(top.toLowerCase()).digest('hex')}.json`);

export function recordEdit(agent, file) {
  const top = checkoutOf(realPath(file));
  writeAtomic(editMark(agent, top), JSON.stringify({ folder: top, at: new Date().toISOString() }));
}

/** Other agents that edited in the same checkout in the last 15 minutes. */
export function recentEditors(agent, p) {
  const top = checkoutOf(realPath(p));
  return AGENTS.filter((a) => a !== agent).map((a) => ({ agent: a, minutes: Math.floor((Date.now() - Date.parse(readJson(editMark(a, top))?.at)) / 60000) }))
    .filter((e) => e.minutes * 60000 < RECENT_MS); // NaN when there is no mark
}
