// One git worktree and branch per task. They live inside the repo, because Codex and Antigravity may
// only write below the folder they were opened in. Nothing here merges, pushes or deletes work.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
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

const argsIn = (cwd, args) => ['-c', 'core.longpaths=true', '-C', cwd, ...args];

function run(cwd, args, timeout) {
  const r = spawnSync('git', argsIn(cwd, args), { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeout || 90000, maxBuffer: 1 << 28, windowsHide: true });
  if (r.error || r.status !== 0) throw new UserError(`git ${args[0]} failed: ${(r.stderr || r.stdout || r.error?.message || 'stopped').trim().slice(-1500)}`);
  return r;
}
/** Fills a worktree without blocking this server, which must still answer the client meanwhile. */
function fill(cwd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn('git', argsIn(cwd, args), { env, stdio: ['ignore', 'ignore', 'pipe'], timeout: FILL, windowsHide: true });
    let err = '';
    p.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-1500); });
    p.on('error', (e) => reject(new UserError(`git ${args[0]} failed: ${e.message}`)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new UserError(`git ${args[0]} failed: ${err.trim() || 'stopped'}`))));
  });
}

/** On Windows git fails when another worktree writes the same content to the shared object store at that moment.
 *  Only for commands that run no hooks: a hook must not run again because of a retry. */
function runWriting(cwd, args) {
  for (let i = 0; ; i++) {
    try { return run(cwd, args, COMMIT); } catch (e) {
      if (i >= 5 || !/^(git [\w-]+ failed: )?error: (unable to write|insufficient permission)[^\n]*objects/m.test(e.message)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + Math.random() * 200);
    }
  }
}
const git = (cwd, ...args) => run(cwd, args).stdout.trim();
const works = (cwd, ...args) => { try { run(cwd, args); return true; } catch { return false; } };
const lines = (text) => text.split('\n').filter(Boolean);

/** Creates the task's worktree from the main folder's last commit, or finds the one an earlier owner left. Null outside git. */
export async function openWorktree(task) {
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
    if (!fs.existsSync(readyFile(folder)) && !await finish(folder, maker)) throw new UserError(`${folder} was not created completely. Do not work or commit there. If another agent took this task moments ago, it may still be being created: take it again in a minute. Otherwise ask the user to look for files worth keeping in it and then remove it with: git worktree remove --force --force "${folder}"`);
  } else {
    if (!works(repo, 'check-ignore', '-q', `${DIR}/`)) {
      const exclude = git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude');
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, `\n/${DIR}/\n`);
    }
    const old = works(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`);
    reused = old;
    if (!old) {
      if (!works(repo, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}')) throw new UserError('git worktree failed: the repo has no commit yet, and a worktree starts from one. Ask the user to make the first commit.');
      if (underWay(repo) === 'rebase') throw new UserError('a rebase (or git am) is under way in the main folder, so its commit is only a step in between. Ask the user to finish or abort it first.');
    }
    fs.mkdirSync(path.dirname(folder), { recursive: true });
    if (!claimMaker(maker)) throw new UserError(`${folder} is still being created by an earlier attempt. Take the task again in a minute.`);
    try {
      await fill(repo, ['worktree', 'add', ...(old ? [folder, branch] : ['-b', branch, folder, 'HEAD'])]);
      fs.writeFileSync(readyFile(folder), ''); // missing when this process was stopped halfway
    } finally { fs.rmSync(maker, { force: true }); }
  }
  const long = longPaths(repo, folder);
  return {
    submodules: submodules(folder).filter((s) => !fs.existsSync(path.join(folder, s, '.git'))),
    sparse: spawnSync('git', argsIn(folder, ['config', '--get', '--type=bool', 'core.sparseCheckout']), { encoding: 'utf8', env, windowsHide: true }).stdout?.trim() === 'true',
    main_state: reused ? null : underWay(repo) || (works(repo, 'symbolic-ref', '--quiet', 'HEAD') ? null : 'no branch (detached HEAD)'),
    path: folder, branch, reused, base: git(folder, 'log', '-1', '--format=%h %s').slice(0, 100),
    uncommitted: reused ? lines(git(folder, 'status', '--porcelain', '--untracked-files=all')).length : 0,
    behind: reused ? behindMain(repo, folder) : null,
    uncommitted_in_main: lines(git(repo, 'status', '--porcelain')).length,
    long_paths: long,
  };
}

/** An unfinished Git operation in the main folder, or null. */
function underWay(repo) {
  const has = (name) => fs.existsSync(git(repo, 'rev-parse', '--path-format=absolute', '--git-path', name));
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
  return has('MERGE_HEAD') ? 'an unfinished merge' : has('CHERRY_PICK_HEAD') ? 'an unfinished cherry-pick' : null;
}

const submodules = (folder) => git(folder, 'ls-files', '-z', '--stage').split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1));

/** Submodule folders that were never filled but have files in them. Git does not mention those files anywhere,
 *  and removing the worktree deletes them. */
const strayFolders = (folder) => submodules(folder).filter((s) => {
  const at = path.join(folder, s);
  return !fs.existsSync(path.join(at, '.git')) && fs.statSync(at, { throwIfNoEntry: false })?.isDirectory() && fs.readdirSync(at).length;
});

/** How far the branch lacks commits of the main folder's branch, or null when it has them all. */
function behindMain(repo, folder) {
  try {
    const main = git(repo, 'rev-parse', 'HEAD');
    const commits = Number(git(folder, 'rev-list', '--count', `HEAD..${main}`));
    return commits ? { commits, main: main.slice(0, 10) } : null;
  } catch { return null; } // only a hint: the main folder may be on a branch without commits
}

/** Files Windows programs may not open in the worktree. Without this setting the agent's own git would call them deleted. */
function longPaths(repo, folder) {
  if (process.platform !== 'win32') return 0;
  const long = git(folder, 'ls-files', '-z').split('\0').filter((f) => f && folder.length + 1 + f.length > 259).length;
  if (long) git(repo, 'config', 'core.longpaths', 'true');
  return long;
}

/** Completes a worktree whose creation was cut off, for instance because the session was closed. False when that is not safe. */
async function finish(folder, maker) {
  if (!claimMaker(maker)) return false;
  try { return await complete(folder); } finally { fs.rmSync(maker, { force: true }); }
}

/** Marks this process as the one that fills the worktree. False when another attempt still runs, also one of this process. */
function claimMaker(maker) {
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(maker, `${process.pid} ${STARTED}`, { flag: 'wx' }); return true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const made = fs.statSync(maker, { throwIfNoEntry: false });
    const [pid, started] = made ? fs.readFileSync(maker, 'utf8').split(' ').map(Number) : [];
    if (made && Date.now() - made.mtimeMs < FILL && stillRuns(pid, started)) return false;
    fs.rmSync(maker, { force: true });
  }
  return false;
}

async function complete(folder) {
  // A link to another checkout, such as the main folder, must never be reset.
  if (!samePath(realPath(folder), folder) || !fs.statSync(path.join(folder, '.git')).isFile()) return false;
  const inGit = (name) => git(folder, 'rev-parse', '--path-format=absolute', '--git-path', name);
  // Git writes the index last. Without one the files were never complete, so no agent was sent here.
  if (!fs.existsSync(inGit('index'))) {
    try { fs.rmSync(inGit('index.lock'), { force: true }); } catch { return false; } // a git that still runs has it open
    await fill(folder, ['reset', '--hard', 'HEAD']);
  } else if (fs.existsSync(inGit('index.lock')) || git(folder, '--no-optional-locks', 'status', '--porcelain')) return false; // someone worked here
  fs.writeFileSync(readyFile(folder), '');
  works(folder, 'worktree', 'unlock', folder); // git locks a worktree while it creates it, and a locked one cannot be removed
  return true;
}

/** When this process started, by the same clock that dates it in the system's process list. */
export const STARTED = Math.round(performance.timeOrigin);

/** Whether the process with this number that started at the given time still runs. Windows gives numbers of
 *  ended processes to new ones, so one that started later is another program. In doubt: true. */
export function stillRuns(pid, started) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return false; }
  if (!started) return true;
  const [cmd, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CreationDate.ToUniversalTime().ToString('o')`]]
    : ['ps', ['-o', 'lstart=', '-p', String(pid)]];
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000, windowsHide: true });
  return !(Date.parse(r.stdout?.trim()) > started + 60000); // NaN when unknown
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
    uncommitted: lines(git(folder, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=all')).length + strayFolders(folder).length,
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
  const stray = strayFolders(folder);
  if (stray.length) throw new UserError(`not committed: Git ignores the files in these submodule folders, because the submodule is not set up in this worktree: ${stray.slice(0, 20).join(', ')}. Move them out, or tell the user; work on a submodule needs git submodule update --init there first.`);
  const secrets = allowSecrets ? [] : newFiles(folder).filter(looksSecret);
  if (secrets.length) {
    throw new UserError(`not committed: these new files look like secrets: ${secrets.slice(0, 20).join(', ')}. Add them to .gitignore (and unstage them with git rm --cached if they were added), or ask the user and repeat with allow_secret_files.`);
  }
  let added;
  try { added = runWriting(folder, ['add', '-A']); } catch (e) {
    throw /sparse-checkout/.test(e.message) ? new UserError(`not committed: new files lie outside the folders of this sparse checkout. Move them, or tell the user. ${e.message}`) : e;
  }
  const warnings = lines(added.stderr).filter((l) => !/(LF|CRLF) will be replaced by/.test(l) && !l.startsWith('hint:'));
  const done = !works(folder, 'diff', '--cached', '--quiet');
  // Stores the folder objects first, with retries, so that the commit itself, which runs hooks, needs none.
  if (done) runWriting(folder, ['write-tree']);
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
