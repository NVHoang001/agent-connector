// One git worktree and branch per task. They live inside the repo, because Codex and Antigravity may
// only write below the folder they were opened in. Nothing here merges, pushes or deletes.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { UserError, realPath, samePath } from './common.mjs';
import { repoOf } from './workspace.mjs';

const DIR = '.worktrees';

const READY = 'agent-connector-ready';

// Inherited GIT_DIR, GIT_INDEX_FILE and the like would point git at another repo or index.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));

function run(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000, maxBuffer: 1 << 28, windowsHide: true });
  if (r.error || r.status !== 0) throw new UserError(`git ${args[0]} failed: ${(r.stderr || r.stdout || r.error?.message || 'stopped').trim().slice(-1500)}`);
  return r;
}
const git = (cwd, ...args) => run(cwd, args).stdout.trim();
const works = (cwd, ...args) => { try { run(cwd, args); return true; } catch { return false; } };
const lines = (text) => text.split('\n').filter(Boolean);

/** Creates the task's worktree from the main folder's last commit, or finds the one an earlier owner left. Null outside git. */
export function openWorktree(task) {
  const repo = repoOf(realPath(task.project));
  if (!fs.statSync(repo, { throwIfNoEntry: false })?.isDirectory()) throw new UserError('project folder is missing');
  if (!fs.lstatSync(path.join(repo, '.git'), { throwIfNoEntry: false })) {
    if (task.git_required || task.worktree) throw new UserError('the original Git checkout is missing');
    return null;
  }
  const branch = `task/${task.id}`;
  const folder = path.join(repo, DIR, task.id);
  let reused = fs.existsSync(folder);
  if (reused) {
    checkOwn(folder, branch);
    if (!fs.existsSync(readyFile(folder))) throw new UserError(`${folder} was not created completely. Do not work or commit there. If another agent took this task moments ago, it may still be being created: give the task up and take it again in a minute. Otherwise ask the user to remove it with: git worktree remove --force "${folder}"`);
  } else {
    if (!works(repo, 'check-ignore', '-q', `${DIR}/`)) {
      const exclude = git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude');
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, `\n/${DIR}/\n`);
    }
    const old = works(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`);
    reused = old;
    git(repo, 'worktree', 'add', ...(old ? [folder, branch] : ['-b', branch, folder, 'HEAD']));
    fs.writeFileSync(readyFile(folder), ''); // missing when git was stopped halfway
  }
  return {
    path: folder, branch, reused, base: git(folder, 'log', '-1', '--format=%h %s').slice(0, 100),
    uncommitted: reused ? lines(git(folder, 'status', '--porcelain', '--untracked-files=all')).length : 0,
    uncommitted_in_main: lines(git(repo, 'status', '--porcelain')).length,
  };
}

const readyFile = (folder) => git(folder, 'rev-parse', '--path-format=absolute', '--git-path', READY);

export function inspectWorktree({ path: folder, branch }) {
  checkOwn(folder, branch);
  if (!fs.existsSync(readyFile(folder))) throw new UserError('worktree was not created completely');
  return {
    head: git(folder, 'rev-parse', 'HEAD'),
    uncommitted: lines(git(folder, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=all')).length,
  };
}

export function checkRecovery(worktree) {
  const folder = worktree.path;
  checkOwn(folder, worktree.branch);
  for (const item of ['index.lock', 'HEAD.lock', `refs/heads/${worktree.branch}.lock`]) {
    if (fs.existsSync(git(folder, 'rev-parse', '--path-format=absolute', '--git-path', item))) {
      throw new UserError('Git lock present. Inspect the worktree before recovery.');
    }
  }
}

/** Throws unless folder is itself a checkout of branch. A folder that lost its .git would send git up to the main folder, with the user's own work in it. */
function checkOwn(folder, branch) {
  if (!fs.existsSync(path.join(folder, '.git')) || !samePath(realPath(path.resolve(git(folder, 'rev-parse', '--show-toplevel'))), realPath(folder))) {
    throw new UserError(`${folder} is no longer a git worktree; nothing was committed. Tell the user.`);
  }
  const on = git(folder, 'branch', '--show-current');
  if (on !== branch) throw new UserError(`not committed: ${folder} is on "${on}", not on ${branch}`);
}

/** Commits everything in the worktree on its own branch. Returns whether there was a commit, and what git left out. */
export function commitWorktree({ path: folder, branch }, message) {
  checkOwn(folder, branch);
  if (!fs.existsSync(readyFile(folder))) throw new UserError('worktree was not created completely');
  if (git(folder, 'ls-files', '--unmerged')) throw new UserError('not committed: the worktree has unresolved merge conflicts');
  const warnings = lines(run(folder, ['add', '-A']).stderr).filter((l) => !/(LF|CRLF) will be replaced by/.test(l) && !l.startsWith('hint:'));
  const done = !works(folder, 'diff', '--cached', '--quiet');
  if (done) git(folder, 'commit', '-m', message);
  const left = lines(git(folder, 'status', '--porcelain'));
  return { done, left: [...warnings, ...left.map((l) => `not committed: ${l.trim()}`)].slice(0, 20) };
}
