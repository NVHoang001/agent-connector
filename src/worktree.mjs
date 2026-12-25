// One git worktree and branch per task. They live inside the repo, because Codex and Antigravity may
// only write below the folder they were opened in. Nothing here merges, pushes or deletes work.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { UserError, realPath, samePath } from './common.mjs';
import { repoOf } from './workspace.mjs';

const DIR = '.worktrees';

const READY = 'agent-connector-ready';

// Inherited GIT_DIR, GIT_INDEX_FILE and the like would point git at another repo or index.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));

// Filling a new worktree of a large repo takes minutes. Stopping git halfway leaves a broken folder, so
// that one step gets an hour.
const FILL = 3600000;
const COMMIT = 900000; // large files and the repo's own hooks take their time too

function run(cwd, args, timeout) {
  const r = spawnSync('git', ['-c', 'core.longpaths=true', '-C', cwd, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeout || 90000, maxBuffer: 1 << 28, windowsHide: true });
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
  const maker = `${folder}.pid`; // who is creating the folder, while it is being created
  let reused = fs.existsSync(folder);
  if (reused) {
    checkOwn(folder, branch);
    if (!fs.existsSync(readyFile(folder)) && !finish(folder, maker)) throw new UserError(`${folder} was not created completely. Do not work or commit there. If another agent took this task moments ago, it may still be being created: give the task up and take it again in a minute. Otherwise ask the user to remove it with: git worktree remove --force "${folder}"`);
  } else {
    if (!works(repo, 'check-ignore', '-q', `${DIR}/`)) {
      const exclude = git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude');
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, `\n/${DIR}/\n`);
    }
    const old = works(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`);
    reused = old;
    fs.mkdirSync(path.dirname(folder), { recursive: true });
    fs.writeFileSync(maker, String(process.pid));
    try {
      run(repo, ['worktree', 'add', ...(old ? [folder, branch] : ['-b', branch, folder, 'HEAD'])], FILL);
      fs.writeFileSync(readyFile(folder), ''); // missing when this process was stopped halfway
    } finally { fs.rmSync(maker, { force: true }); }
  }
  const long = longPaths(repo, folder);
  return {
    path: folder, branch, reused, base: git(folder, 'log', '-1', '--format=%h %s').slice(0, 100),
    uncommitted: reused ? lines(git(folder, 'status', '--porcelain', '--untracked-files=all')).length : 0,
    uncommitted_in_main: lines(git(repo, 'status', '--porcelain')).length,
    long_paths: long,
  };
}

/** Files Windows programs may not open in the worktree. Without this setting the agent's own git would call them deleted. */
function longPaths(repo, folder) {
  if (process.platform !== 'win32') return 0;
  const long = git(folder, 'ls-files', '-z').split('\0').filter((f) => f && folder.length + 1 + f.length > 259).length;
  if (long) git(repo, 'config', 'core.longpaths', 'true');
  return long;
}

/** Completes a worktree whose creation was cut off, for instance because the session was closed. False when that is not safe. */
function finish(folder, maker) {
  // A link to another checkout, such as the main folder, must never be reset.
  if (!samePath(realPath(folder), folder) || !fs.statSync(path.join(folder, '.git')).isFile()) return false;
  const made = fs.statSync(maker, { throwIfNoEntry: false });
  // After the time limit the number must belong to another program: Windows reuses them.
  if (made && Date.now() - made.mtimeMs < FILL && alive(Number(fs.readFileSync(maker, 'utf8')))) return false;
  const inGit = (name) => git(folder, 'rev-parse', '--path-format=absolute', '--git-path', name);
  // Git writes the index last. Without one the files were never complete, so no agent was sent here.
  if (!fs.existsSync(inGit('index'))) {
    try { fs.rmSync(inGit('index.lock'), { force: true }); } catch { return false; } // a git that still runs has it open
    run(folder, ['reset', '--hard', 'HEAD'], FILL);
  } else if (fs.existsSync(inGit('index.lock')) || git(folder, '--no-optional-locks', 'status', '--porcelain')) return false; // someone worked here
  fs.writeFileSync(readyFile(folder), '');
  fs.rmSync(maker, { force: true });
  return true;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

/** What would go unnoticed if the task were closed now, or null. review is the snapshot taken when the work was handed in. */
export function unsettledWork({ path: folder, branch }, review) {
  const repo = path.dirname(path.dirname(folder));
  if (!works(repo, 'rev-parse', '--git-dir')) return `the repo could not be checked: ${repo}`;
  let head, uncommitted = 0;
  if (fs.existsSync(folder)) {
    try { ({ head, uncommitted } = inspectWorktree({ path: folder, branch })); } catch (e) { return `its worktree could not be checked (${e.message})`; }
  } else if (works(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`)) {
    head = git(repo, 'rev-parse', `refs/heads/${branch}`);
  } else if (!review?.head || !works(repo, 'cat-file', '-e', review.head) || !git(repo, 'branch', '-a', '--contains', review.head)) {
    return `its worktree and branch are gone, and ${review?.head ? `the reviewed commit ${review.head.slice(0, 10)} is in no other branch` : 'it was not reviewed'}`;
  }
  const found = [];
  if (review?.uncommitted && !fs.existsSync(folder)) found.push(`${review.uncommitted} uncommitted change(s) seen at the review were in the worktree, which is gone`);
  if (head && review?.head && review.head !== head) found.push(`the branch changed after the review, from ${review.head.slice(0, 10)} to ${head.slice(0, 10)}`);
  if (uncommitted) found.push(`${uncommitted} uncommitted change(s) exist only in ${folder}`);
  return found.join('; ') || null;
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
export function commitWorktree({ path: folder, branch }, message, allowSecrets = false) {
  checkOwn(folder, branch);
  if (!fs.existsSync(readyFile(folder))) throw new UserError('worktree was not created completely');
  if (git(folder, 'ls-files', '--unmerged')) throw new UserError('not committed: the worktree has unresolved merge conflicts');
  const secrets = allowSecrets ? [] : newFiles(folder).filter(looksSecret);
  if (secrets.length) {
    throw new UserError(`not committed: these new files look like secrets: ${secrets.slice(0, 20).join(', ')}. Add them to .gitignore (and unstage them with git rm --cached if they were added), or ask the user and repeat with allow_secret_files.`);
  }
  const warnings = lines(run(folder, ['add', '-A'], COMMIT).stderr).filter((l) => !/(LF|CRLF) will be replaced by/.test(l) && !l.startsWith('hint:'));
  const done = !works(folder, 'diff', '--cached', '--quiet');
  if (done) run(folder, ['commit', '-m', message], COMMIT);
  const left = lines(git(folder, 'status', '--porcelain'));
  return { done, left: [...warnings, ...left.map((l) => `not committed: ${l.trim()}`)].slice(0, 20) };
}

/** Files that the next commit would bring under version control. */
function newFiles(folder) {
  const names = (...args) => git(folder, ...args).split('\0').filter(Boolean);
  return [...names('ls-files', '-z', '--others', '--exclude-standard'), ...names('diff', '-z', '--cached', '--no-renames', '--diff-filter=A', '--name-only'),
    ...names('diff', '-z', '--no-renames', '--diff-filter=A', '--name-only')]; // the last: git add -N
}

function looksSecret(file) {
  const name = path.posix.basename(file).toLowerCase().replace(/\.(bak|old|orig)$/, '');
  if (/[._-](example|sample|template|dist|schema)(\.\w+)?$|\.pub$/.test(name)) return false;
  return /^\.env(rc|[._-].+)?$|\.env$|\.(pem|key|pfx|p12|jks|keystore|ppk)$|^id_(rsa|dsa|ecdsa|ed25519)([._-].*)?$|^\.(netrc|npmrc|pypirc|git-credentials|pgpass)$|^credentials(\.(json|ya?ml|toml))?$|^(client[-_]?)?secrets?([._-].*)?\.(json|ya?ml|toml)$|^\.htpasswd$|^service[-_]?account.*\.json$/.test(name);
}
