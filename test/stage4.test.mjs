import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { client, makeWorld } from './helpers.mjs';

const HOOK = fileURLToPath(new URL('../src/hook.mjs', import.meta.url));
let w; let c; let repo; let n = 0;
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

before(() => {
  w = makeWorld();
  process.env.AGENT_CONNECTOR_HOME = w.data;
  c = { claude: client(w, 'claude'), codex: client(w, 'codex'), antigravity: client(w, 'antigravity') };
});
beforeEach(() => {
  fs.rmSync(w.data, { recursive: true, force: true });
  repo = path.join(w.root, `repo${++n}`);
  write(path.join(repo, 'a.txt'), 'hai\n');
  git(repo, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.autocrlf', 'false']]) git(repo, 'config', k, v);
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
});
after(async () => { await Promise.all(Object.values(c).map((x) => x.close())); w.cleanup(); });

const ok = async (agent, tool, args) => { const r = await c[agent].call(tool, args); assert.ok(!r.isError, r.text); return r.text; };
const no = async (agent, tool, args, why) => { const r = await c[agent].call(tool, args); assert.ok(r.isError, r.text); assert.match(r.text, why); };
const create = async (agent, args) => (await ok(agent, 'create_task', { project: repo, title: 'việc', ...args })).match(/\d{17}-[0-9a-f]{8}/)[0];
const move = (agent, id, status, more) => [agent, 'update_task', { id, status, ...more }];
const workspace = async (agent, project = repo) => JSON.parse((await ok(agent, 'get_workspace', { project })).split('\n').slice(1).join('\n'));
const hook = (agent, input) => {
  const r = spawnSync(process.execPath, [HOOK, '--agent', agent], { env: w.env, encoding: 'utf8', input: JSON.stringify({ cwd: repo, ...input }) });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  return r.stdout;
};
const edit = (agent, file) => hook(agent, { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file } });

test('parallel tasks get separate worktrees; the main folder and branch stay as they were', async () => {
  const ids = [await create('claude'), await create('claude'), await create('claude')];
  const agents = ['claude', 'codex', 'antigravity'];
  const texts = await Promise.all(agents.map((a, i) => ok(...move(a, ids[i], 'doing'))));
  const tasks = (await workspace('claude')).tasks;
  assert.equal(new Set(tasks.map((t) => t.worktree.path)).size, 3);
  for (const [i, a] of agents.entries()) {
    const { worktree } = tasks.find((t) => t.id === ids[i]);
    assert.ok(texts[i].includes(worktree.path));
    write(path.join(worktree.path, 'a.txt'), `${a}\n`);
    assert.match(edit(a === 'claude' ? 'codex' : 'claude', path.join(worktree.path, 'a.txt')), /deny/);
    assert.match(await ok(...move(a, ids[i], 'review', { commit: `việc của ${a}` })), /Committed/);
    assert.equal(git(repo, 'show', `${worktree.branch}:a.txt`), a);
  }
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'hai\n');
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(git(repo, 'log', '--oneline', 'main').split('\n').length, 1);
});

test('uncommitted work in the main folder is pointed out and never committed', async () => {
  write(path.join(repo, 'dirty.txt'), 'x');
  const id = await create('claude');
  assert.match(await ok(...move('claude', id, 'doing')), /1 uncommitted change\(s\) that are NOT in it/);
  assert.match(await ok(...move('claude', id, 'review', { commit: 'm' })), /Nothing to commit/);
  assert.match(git(repo, 'status', '--porcelain'), /\?\? dirty.txt/);
});

test('given up work is kept and the next agent continues in it', async () => {
  const id = await create('claude');
  await ok(...move('codex', id, 'doing'));
  const { path: folder } = (await workspace('claude')).tasks[0].worktree;
  write(path.join(folder, 'half.txt'), 'x');
  await ok(...move('codex', id, 'waiting', { note: 'dở' }));
  write(path.join(repo, 'a.txt'), 'main moved');
  git(repo, 'commit', '-qam', 'new main');
  const response = await ok(...move('claude', id, 'doing'));
  assert.ok(response.includes(folder));
  assert.match(response, /reused.*1 uncommitted/i);
  assert.doesNotMatch(response, /started from|new main/);
  assert.ok(fs.existsSync(path.join(folder, 'half.txt')));
  assert.deepEqual((await workspace('claude')).held_files.map((h) => h.by), ['claude']);
});

test('commit is refused for others, on another branch, and leaves the task where it was', async () => {
  const id = await create('claude');
  await no(...move('claude', id, 'doing', { commit: 'm' }), /only for a task of yours/);
  await ok(...move('codex', id, 'doing'));
  await no(...move('claude', id, 'review', { commit: 'm' }), /codex is working/);
  const { path: folder } = (await workspace('claude')).tasks[0].worktree;
  git(folder, 'switch', '-qc', 'khac');
  write(path.join(folder, 'x.txt'), 'x');
  await no(...move('codex', id, 'review', { commit: 'm' }), /not on task/);
  assert.equal((await workspace('claude')).tasks[0].status, 'doing');
});

test('a folder that stopped being the worktree is never committed: the main folder is safe', async () => {
  const id = await create('claude');
  await ok(...move('codex', id, 'doing'));
  const { path: folder, branch } = (await workspace('claude')).tasks[0].worktree;
  fs.rmSync(path.join(folder, '.git'));
  git(repo, 'worktree', 'prune');
  git(repo, 'switch', '-q', branch);
  write(path.join(repo, 'cua-nguoi-dung.txt'), 'x');
  await no(...move('codex', id, 'review', { commit: 'm' }), /no longer a git worktree/);
  assert.equal(git(repo, 'log', '--oneline', branch).split('\n').length, 1);
  assert.match(git(repo, 'status', '--porcelain'), /cua-nguoi-dung/);
  await ok(...move('codex', id, 'waiting'));
  await no(...move('claude', id, 'doing'), /no longer a git worktree/);
});

test('inherited git variables do not redirect the commit', async () => {
  write(path.join(repo, 'cua-nguoi-dung.txt'), 'x');
  const odd = client({ ...w, env: { ...w.env, GIT_DIR: path.join(repo, '.git'), GIT_WORK_TREE: repo, GIT_INDEX_FILE: path.join(repo, '.git/index') } }, 'codex');
  const id = await create('claude');
  await odd.call('update_task', { id, status: 'doing' });
  const { path: folder, branch } = (await workspace('claude')).tasks[0].worktree;
  write(path.join(folder, 'viec.txt'), 'x');
  assert.match((await odd.call('update_task', { id, status: 'review', commit: 'm' })).text, /Committed/);
  await odd.close();
  assert.equal(git(repo, 'show', '--name-only', '--format=', branch), 'viec.txt');
  assert.match(git(repo, 'status', '--porcelain'), /^\?\? cua-nguoi-dung\.txt$/);
});

test('half-created worktree and unresolved conflicts are refused, left out files are named', async () => {
  const id = await create('claude');
  await ok(...move('codex', id, 'doing'));
  const { path: folder } = (await workspace('claude')).tasks[0].worktree;
  write(path.join(folder, 'trong/x.txt'), 'x');
  git(path.join(folder, 'trong'), 'init', '-q');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com']]) git(path.join(folder, 'trong'), 'config', k, v);
  git(path.join(folder, 'trong'), 'add', '-A'); git(path.join(folder, 'trong'), 'commit', '-qm', 'x');
  assert.match(await ok(...move('codex', id, 'review', { commit: 'm' })), /look at this:.*embedded git repository/s);
  await ok(...move('codex', id, 'doing', { note: 'n' }));
  git(folder, 'switch', '-qc', 'kia', 'HEAD~1'); write(path.join(folder, 'a.txt'), 'kia\n'); git(folder, 'commit', '-qam', 'kia');
  git(folder, 'switch', '-q', `task/${id}`); write(path.join(folder, 'a.txt'), 'nay\n'); git(folder, 'commit', '-qam', 'nay');
  assert.throws(() => git(folder, 'merge', 'kia'));
  await no(...move('codex', id, 'review', { commit: 'm' }), /unresolved merge conflicts/);
  await ok(...move('codex', id, 'waiting'));
  fs.rmSync(git(folder, 'rev-parse', '--path-format=absolute', '--git-path', 'agent-connector-ready'));
  await no(...move('claude', id, 'doing'), /not created completely/);
});

test('project given as a subfolder or another worktree is the same repo', async () => {
  fs.mkdirSync(path.join(repo, 'pkg'));
  const other = path.join(w.root, `ngoai${n}`);
  git(repo, 'worktree', 'add', '-q', '-b', 'khac', other);
  for (const project of [path.join(repo, 'pkg'), other]) {
    const id = await create('claude', { project });
    const text = await ok(...move('codex', id, 'doing'));
    assert.doesNotMatch(text, /failed/);
    const seen = await workspace('claude', project);
    assert.match(await ok('claude', 'list_tasks', { project }), new RegExp(id));
    assert.ok(seen.tasks.some((t) => t.id === id) && seen.held_files.some((h) => h.path.endsWith(id)));
  }
  await create('claude', { project: other, for: 'antigravity' });
  assert.match(hook('codex', { cwd: other, hook_event_name: 'UserPromptSubmit' }), /^$/);
  assert.match(hook('antigravity', { workspacePaths: [other] }), /1 unread/);
  assert.match(await ok('antigravity', 'read_messages', { project: other }), /Task/);
  const inner = path.join(repo, 'inner');
  fs.mkdirSync(inner); git(inner, 'init', '-q');
  await ok('claude', 'set_coordinator', { project: repo, agent: 'codex' });
  assert.match((await workspace('claude', inner)).coordinator, /none/);
});

test('taking a task back while its worktree is being created leaves no hold', async () => {
  write(path.join(repo, '.git/hooks/post-checkout'), '#!/bin/sh\nsleep 2\n');
  await ok('claude', 'set_coordinator', { project: repo, agent: 'claude' });
  const id = await create('claude');
  const taking = c.codex.call('update_task', { id, status: 'doing' });
  while ((await workspace('claude')).tasks[0].status !== 'doing') await new Promise((r) => setTimeout(r, 50));
  await ok(...move('claude', id, 'waiting'));
  assert.match((await taking).text, /taken back/);
  assert.deepEqual((await workspace('claude')).held_files, []);
});

test('only a non-Git folder can proceed without a worktree', async () => {
  const plain = await create('claude', { project: w.repo });
  assert.match(await ok(...move('claude', plain, 'doing')), /no worktree: hold the files/);
  const empty = path.join(w.root, `empty${n}`);
  fs.mkdirSync(empty); git(empty, 'init', '-q');
  const id = await create('claude', { project: empty });
  const failed = await c.claude.call('update_task', { id, status: 'doing' });
  assert.ok(failed.isError);
  assert.match(failed.text, /git worktree failed/);
  assert.doesNotMatch(failed.text, /hold_files/);
  const board = await workspace('claude', empty);
  assert.equal(board.tasks[0].status, 'waiting');
  assert.equal(board.tasks[0].owner, null);
  assert.deepEqual(board.held_files, []);
  git(empty, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '--allow-empty', '-qm', 'initial');
  assert.match(await ok(...move('claude', id, 'doing')), /Work only/);
});

test('coordinator: chosen per repo, also seen from a worktree, decides on finished work', async () => {
  const id = await create('claude');
  await ok(...move('antigravity', id, 'doing'));
  const { path: folder } = (await workspace('claude')).tasks[0].worktree;
  await ok('claude', 'set_coordinator', { project: folder, agent: 'codex' });
  for (const p of [repo, folder]) assert.equal((await workspace('claude', p)).coordinator, 'codex');
  assert.match((await workspace('claude', w.repo)).coordinator, /none/);
  assert.match(hook('codex', {}), /chose you as coordinator/);
  assert.match(hook('claude', { cwd: folder }), /chose codex as coordinator/);
  await no(...move('antigravity', id, 'done'), /codex coordinates/);
  await ok(...move('antigravity', id, 'review'));
  assert.match(await ok('codex', 'read_messages', {}), /doing -> review/);
  await no(...move('claude', id, 'done'), /codex coordinates/);
  assert.match(await ok(...move('codex', id, 'done')), /Ask the user before merging/);
  const stuck = await create('claude');
  assert.match(await ok('codex', 'read_messages', {}), /New task/);
  await ok(...move('claude', stuck, 'doing'));
  await ok(...move('codex', stuck, 'waiting'));
  await ok('claude', 'set_coordinator', { project: repo, agent: 'none' });
  assert.match((await workspace('claude')).coordinator, /none/);
});

test('hook points to rule files the tool does not load, and only those', async () => {
  assert.equal(hook('codex', {}), '');
  write(path.join(repo, 'CLAUDE.md'), 'x');
  assert.equal(hook('claude', {}), '');
  assert.match(hook('codex', { cwd: path.join(repo, 'src') }), /rules are in .*CLAUDE\.md/);
  assert.deepEqual(Object.keys((await workspace('claude')).rule_files_not_loaded_by), ['codex', 'antigravity']);
  write(path.join(repo, 'AGENTS.md'), 'x');
  assert.equal(hook('codex', {}), '');
});

test('hook warns about another agent in the same folder, not about one in a worktree', async () => {
  const id = await create('codex');
  await ok(...move('codex', id, 'doing'));
  const { path: folder } = (await workspace('codex')).tasks[0].worktree;
  const patch = (cwd) => hook('codex', { cwd, hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: a.txt\n*** End Patch' } });
  assert.equal(patch(folder), '');
  assert.equal(hook('claude', {}), '');
  assert.equal(patch(repo), '');
  assert.match(hook('claude', {}), /codex edited files in this folder 0 minute/);
  assert.equal(hook('codex', {}), '');
  const mark = path.join(w.data, 'edits/codex');
  for (const f of fs.readdirSync(mark)) write(path.join(mark, f), JSON.stringify({ at: new Date(Date.now() - 16 * 60000).toISOString() }));
  assert.equal(hook('claude', {}), '');
});

test('coordinator cannot reassign during commit and failed Git releases the reservation', async () => {
  await ok('codex', 'set_coordinator', { project: repo, agent: 'codex' });
  const id = await create('codex');
  await ok(...move('claude', id, 'doing'));
  const folder = (await workspace('codex')).tasks[0].worktree.path;
  write(path.join(folder, 'a.txt'), 'changed');
  const hookFile = path.join(repo, '.git/hooks/pre-commit');
  write(hookFile, '#!/bin/sh\ntouch .entered\nfor i in 1 2 3 4 5 6 7 8; do test -e .release && exit 1; sleep 1; done\nexit 1\n');
  fs.chmodSync(hookFile, 0o755);
  const moving = c.claude.call('update_task', { id, status: 'review', commit: 'deliberate failure' });
  let during;
  try {
    for (let i = 0; i < 100 && !fs.existsSync(path.join(folder, '.entered')); i++) await new Promise(r => setTimeout(r, 50));
    assert.ok(fs.existsSync(path.join(folder, '.entered')));
    during = await c.codex.call('update_task', { id, status: 'waiting' });
  } finally {
    write(path.join(folder, '.release'), '');
    assert.ok((await moving).isError);
  }
  assert.ok(during.isError);
  assert.match(during.text, /in progress/);
  const task = (await workspace('codex')).tasks[0];
  assert.equal(task.owner, 'claude');
  assert.equal(task.committing, undefined);
  await ok(...move('codex', id, 'waiting'));
  assert.equal(git(repo, 'log', '-1', '--format=%s'), 'init');
});

test('review records the worktree HEAD and warns about uncommitted changes', async () => {
  const id = await create('claude');
  await ok(...move('codex', id, 'doing'));
  const folder = (await workspace('claude')).tasks[0].worktree.path;
  write(path.join(folder, 'pending'), 'not committed');
  const response = await ok(...move('codex', id, 'review'));
  assert.match(response, /1 uncommitted/);
  const review = (await workspace('claude')).tasks[0].review;
  assert.equal(review.head, git(folder, 'rev-parse', 'HEAD'));
  assert.equal(review.uncommitted, 1);
  assert.match(await ok('claude', 'read_messages', { project: repo }), /1 uncommitted/);
});

test('expired reservation requires a dead process, a recovery note and no Git locks', async () => {
  const { update } = await import('../src/ledger.mjs');
  const id = await create('claude');
  await ok(...move('claude', id, 'doing'));
  const folder = (await workspace('codex')).tasks[0].worktree.path;
  const lock = git(folder, 'rev-parse', '--path-format=absolute', '--git-path', 'index.lock');
  const mark = pid => update(path.join(w.data, 'tasks', id), t => ({ ...t, committing: { token: 'stale', pid, until: 1 } }));
  const recovery = move('claude', id, 'waiting', { note: 'inspected worktree' });
  mark(process.pid);
  await no(...recovery, /in progress/);
  const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  assert.equal(exited.status, 0);
  mark(exited.pid);
  await no(...move('claude', id, 'waiting'), /in progress/);
  write(lock, '');
  await no(...recovery, /Git lock/);
  fs.unlinkSync(lock);
  await ok(...recovery);
  assert.equal((await workspace('codex')).tasks[0].status, 'waiting');
});

test('health check is read-only, catches review drift and needs no session scan', async () => {
  const id = await create('claude');
  await ok(...move('codex', id, 'doing'));
  await ok(...move('codex', id, 'review'));
  const quick = JSON.parse((await ok('claude', 'get_workspace', { project: repo, include_sessions: false })).split('\n').slice(1).join('\n'));
  assert.ok(!Object.hasOwn(quick, 'recent_sessions'));
  const folder = quick.tasks[0].worktree.path;
  const health = async deep => JSON.parse(await ok('claude', 'workspace_health', { project: repo, deep }));
  assert.equal((await health(false)).git_checked, 0);
  assert.equal((await health(true)).status, 'ok');
  git(folder, 'commit', '-qm', 'later', '--allow-empty');
  write(path.join(folder, 'pending.txt'), 'keep me');
  await ok('codex', 'release_files', { project: repo, paths: [folder] });
  const before = await workspace('claude');
  const report = await health(true);
  assert.equal(report.status, 'attention');
  const reasons = report.issues.map(i => i.reason).join(' ');
  assert.match(reasons, /hold is missing/);
  assert.match(reasons, /HEAD is missing or changed/);
  assert.match(reasons, /uncommitted work/);
  assert.deepEqual((await workspace('claude')).tasks, before.tasks);
  assert.equal(fs.readFileSync(path.join(folder, 'pending.txt'), 'utf8'), 'keep me');
  const orphan = path.join(repo, '.worktrees', '20261224000000000-ffffffff');
  fs.mkdirSync(orphan);
  assert.match(JSON.stringify(await health(false)), /without a readable task/);
  assert.ok(fs.existsSync(orphan));
});

test('scratch integration: clean merge, conflicting worktree, abort preserves both branches', async () => {
  const first = await create('codex'), second = await create('codex');
  await Promise.all([ok(...move('claude', first, 'doing')), ok(...move('antigravity', second, 'doing'))]);
  const { tasks } = await workspace('codex');
  const work = id => tasks.find(t => t.id === id).worktree;
  for (const [id, owner] of [[first, 'claude'], [second, 'antigravity']]) {
    write(path.join(work(id).path, 'a.txt'), owner + '\n');
    await ok(...move(owner, id, 'review', { commit: owner }));
  }
  assert.equal(git(repo, 'show', 'HEAD:a.txt'), 'hai');
  // Only the disposable test fixture performs integration. The connector never merges.
  git(repo, 'merge', '--no-ff', '-m', 'scratch integration', work(first).branch);
  const accepted = git(repo, 'rev-parse', 'HEAD');
  assert.equal(git(repo, 'show', 'HEAD:a.txt'), 'claude');
  assert.throws(() => git(repo, 'merge', '--no-ff', '-m', 'scratch conflict', work(second).branch));
  assert.match(git(repo, 'status', '--porcelain'), /UU a.txt/);
  git(repo, 'merge', '--abort');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), accepted);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  for (const [id, owner] of [[first, 'claude'], [second, 'antigravity']]) {
    assert.equal(git(repo, 'show', work(id).branch + ':a.txt'), owner);
  }
});

test('storage is opt-in, skips junctions and never removes old temporary files', async () => {
  const root = path.join(repo, '.worktrees');
  const old = path.join(w.data, 'cache', 'leftover.tmp');
  write(old, 'abc');
  fs.utimesSync(old, new Date(0), new Date(0));
  write(path.join(root, 'keep'), '1234');
  fs.symlinkSync(w.home, path.join(root, 'link'), 'junction');
  const basic = JSON.parse(await ok('codex', 'workspace_health', { project: repo }));
  assert.equal(basic.storage, undefined);
  const { storage } = JSON.parse(await ok('codex', 'workspace_health', { project: repo, storage: true }));
  assert.equal(storage.repo_worktrees.bytes, 4);
  assert.equal(storage.repo_worktrees.skipped, 1);
  assert.equal(storage.shared_all_repos.cache.old_temp_files, 1);
  assert.equal(fs.readFileSync(old, 'utf8'), 'abc');
});

test('cached terminal tasks stay available by id and through history queries', async () => {
  const id = await create('claude');
  await ok(...move('claude', id, 'done'));
  for (let i = 0; i < 2; i++) assert.doesNotMatch(await ok('codex', 'list_tasks', { project: repo }), new RegExp(id));
  assert.match(await ok('codex', 'list_tasks', { id }), new RegExp(id));
  assert.match(await ok('codex', 'list_tasks', { project: repo, include_done: true }), new RegExp(id));
  const next = await create('claude');
  assert.match(await ok('codex', 'list_tasks', { project: repo }), new RegExp(next));
});
