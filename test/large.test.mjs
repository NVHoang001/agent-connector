// Faults that show up in large projects: long mail, long tasks, slow checkouts, long paths, late changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { client, makeWorld } from './helpers.mjs';

const HOOK = path.join(import.meta.dirname, '../src/hook.mjs');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8', env: cleanEnv, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };

async function scene(t) {
  const w = makeWorld();
  const c = Object.fromEntries(['claude', 'codex', 'antigravity'].map((a) => [a, client(w, a)]));
  t.after(async () => { await Promise.all(Object.values(c).map((x) => x.close())); w.cleanup(); });
  git(w.repo, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.autocrlf', 'false']]) git(w.repo, 'config', k, v);
  put(path.join(w.repo, 'a.txt'), 'a\n');
  git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-qm', 'initial');
  const ok = async (a, tool, args) => { const r = await c[a].call(tool, args); assert.ok(!r.isError, r.text); return r.text; };
  const no = async (a, tool, args, why) => { const r = await c[a].call(tool, args); assert.ok(r.isError, r.text); assert.match(r.text, why); };
  const add = async (a, extra = {}) => (await ok(a, 'create_task', { title: 'x', project: w.repo, ...extra })).match(/\d{17}-[0-9a-f]{8}/)[0];
  const take = async (a, extra) => { const id = await add(a, extra); await ok(a, 'update_task', { id, status: 'doing' }); return id; };
  const folder = (id) => path.join(w.repo, '.worktrees', id);
  const hook = (a, input) => spawnSync(process.execPath, [HOOK, '--agent', a], { input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: w.repo, ...input }), encoding: 'utf8', env: w.env }).stdout;
  return { w, c, ok, no, add, take, folder, hook };
}
const answer = (text) => JSON.parse(text.slice(text.indexOf('\n') + 1));

test('long mail comes in answers that fit, and nothing is marked read before it was returned', async (t) => {
  const { w, ok, no } = await scene(t);
  const bodies = [`${'ngắn '.repeat(1000)}`, `${'giá vốn 😀 '.repeat(4500)}`, '"'.repeat(30000), ...Array.from({ length: 5 }, (_, i) => `${i} ${'x'.repeat(9000)}`)];
  for (const body of bodies) await ok('codex', 'send_message', { to: 'claude', project: w.repo, body });
  const got = new Map(); let args = { project: w.repo };
  const read = () => (fs.existsSync(path.join(w.data, 'read/claude')) ? fs.readdirSync(path.join(w.data, 'read/claude')).length : 0);
  for (let i = 0; i < 40; i++) {
    const text = await ok('claude', 'read_messages', args);
    if (text === 'No messages.') break;
    assert.ok(Buffer.byteLength(text) < 26000, `${Buffer.byteLength(text)} bytes`);
    assert.ok(Buffer.byteLength(JSON.stringify(text)) < 38000, 'also when escaped once more');
    const r = answer(text);
    for (const m of r.messages) got.set(m.id, (got.get(m.id) || '') + m.body);
    const part = r.messages.find((m) => m.next_from);
    assert.equal(/call again/.test(text), got.size < bodies.length || Boolean(part), 'says whether there is more');
    assert.equal(read(), got.size - (part ? 1 : 0));
    args = part ? { id: part.id, from: part.next_from } : { project: w.repo };
  }
  assert.deepEqual([...got.values()], bodies);
  const newest = answer(await ok('claude', 'read_messages', { project: w.repo, include_read: true }));
  assert.equal(newest.messages.at(-1).body, bodies.at(-1));
  const seen = new Set(); // paging back reaches every message
  for (let before, i = 0; i < 20; i++) {
    const r = answer(await ok('claude', 'read_messages', { project: w.repo, include_read: true, limit: 100, ...(before && { before }) }));
    r.messages.forEach((m) => seen.add(m.id));
    if (!r.remaining) break;
    before = r.messages[0].id;
  }
  assert.equal(seen.size, bodies.length);
  await no('claude', 'read_messages', { id: newest.messages[0].id, from: 999999 }, /from must be/);
  await no('claude', 'read_messages', { id: '../../x' }, /no message/);
});

test('the worktree of a task stays held until the task ends', async (t) => {
  const { w, ok, take, folder, hook } = await scene(t);
  const id = await take('claude');
  const edit = () => hook('codex', { tool_name: 'apply_patch', tool_input: { command: `*** Update File: ${path.join(folder(id), 'a.txt')}` } });
  const state = () => { const d = path.join(w.data, 'holds'); return JSON.parse(fs.readFileSync(path.join(d, fs.readdirSync(d).filter((f) => f.endsWith('.json')).sort().at(-1)), 'utf8')).holds; };
  assert.ok(Date.parse(state()[0].until) > Date.now() + 3650 * 86400000);
  assert.match(edit(), /until its task ends/);
  await ok('claude', 'hold_files', { project: w.repo, paths: [folder(id)], task: id }); // renewing must not shorten it
  assert.equal(state().length, 1);
  assert.match(edit(), /deny/);
  // A crash after the task was given up, before its hold was released.
  const dir = path.join(w.data, 'tasks', id), last = path.join(dir, fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().at(-1));
  const task = fs.readFileSync(last, 'utf8');
  fs.writeFileSync(last, JSON.stringify({ ...JSON.parse(task), status: 'waiting', owner: null, claim: undefined }));
  assert.equal(edit(), '');
  fs.writeFileSync(last, task);
  assert.match(edit(), /deny/);
  assert.match(await ok('claude', 'update_task', { id, status: 'waiting' }), /Released 1 held/);
  assert.equal(edit(), '');
});

test('hook stops Codex code that writes a held file, not code that reads it or writes others', async (t) => {
  const { w, ok, hook } = await scene(t);
  await ok('claude', 'hold_files', { project: w.repo, paths: ['a.txt'] });
  const js = (code, agent = 'codex') => hook(agent, { tool_name: 'mcp__node_repl__js', tool_input: { code } });
  assert.match(js("await fs.appendFile(path.join(root, 'a.txt'), 'x')"), /"deny".*apply_patch with its absolute path/);
  assert.match(js("const h = await fs.open(path.join(root, 'A.TXT'), 'r+')"), /deny/);
  assert.match(hook('codex', { cwd: undefined, tool_name: 'mcp__node_repl__js', tool_input: { code: "fs.writeFileSync('a.txt', '')" } }), /deny/);
  fs.mkdirSync(path.join(w.repo, 'sub'));
  assert.match(hook('codex', { cwd: path.join(w.repo, 'sub'), tool_name: 'mcp__node_repl__js', tool_input: { code: "fs.writeFileSync('../a.txt', '')" } }), /deny/);
  for (const fine of ["nodeRepl.write(await fs.readFile('a.txt', 'utf8'))", "await fs.writeFile('data.txt', 'x')", "await fs.writeFile('b.txt', 'x')"]) assert.equal(js(fine), '', fine);
  await ok('claude', 'release_files', { project: w.repo });
  assert.equal(js("fs.writeFileSync('a.txt', '')"), '');
});

test('work that changed after the review or is in no commit is not closed silently', async (t) => {
  const { w, ok, no, take, folder } = await scene(t);
  await ok('claude', 'set_coordinator', { project: w.repo, agent: 'claude' });
  const id = await take('codex');
  put(path.join(folder(id), 'b.txt'), 'seen\n');
  await ok('codex', 'update_task', { id, status: 'review', commit: 'seen' });
  put(path.join(folder(id), 'b.txt'), 'late\n');
  await no('claude', 'update_task', { id, status: 'done' }, /1 uncommitted change/);
  git(folder(id), 'commit', '-qam', 'late');
  await no('claude', 'update_task', { id, status: 'done' }, /changed after the review/);
  const lone = await take('claude'); // its owner coordinates, so it could close it alone
  await ok('claude', 'update_task', { id: lone, status: 'review' });
  put(path.join(folder(lone), 'late.txt'), 'late\n');
  await no('claude', 'update_task', { id: lone, status: 'done', commit: 'late' }, /nobody reviewed/);
  await ok('claude', 'update_task', { id, status: 'doing', note: 'hand it in again' });
  await ok('codex', 'update_task', { id, status: 'review' });
  await ok('claude', 'update_task', { id, status: 'done' });

  const own = await take('claude');
  put(path.join(folder(own), 'c.txt'), 'only copy\n');
  await no('claude', 'update_task', { id: own, status: 'done' }, /uncommitted/);
  assert.match(await ok('claude', 'update_task', { id: own, status: 'done', accept_as_is: true }), /Accepted as is: 1 uncommitted/);

  const merged = await take('codex');
  await ok('codex', 'update_task', { id: merged, status: 'review' });
  git(w.repo, 'worktree', 'remove', '--force', folder(merged)); git(w.repo, 'branch', '-D', `task/${merged}`);
  await ok('claude', 'update_task', { id: merged, status: 'done' }); // merged and cleaned up first

  const lost = await take('codex');
  put(path.join(folder(lost), 'd.txt'), 'd\n');
  await ok('codex', 'update_task', { id: lost, status: 'review', commit: 'd' });
  git(w.repo, 'worktree', 'remove', folder(lost)); git(w.repo, 'branch', '-D', `task/${lost}`);
  await no('claude', 'update_task', { id: lost, status: 'done' }, /in no other branch\. If the work was merged/);
});

test('a worktree whose creation was cut off is completed, unless its creator still runs', async (t) => {
  const { w, ok, no, take, folder } = await scene(t);
  const id = await take('claude');
  await ok('claude', 'update_task', { id, status: 'waiting' });
  const meta = path.join(w.repo, '.git/worktrees', id);
  // What a killed "git worktree add" leaves: some files, a lock, no index and no ready mark.
  for (const f of ['index', 'agent-connector-ready']) fs.rmSync(path.join(meta, f));
  fs.writeFileSync(path.join(meta, 'index.lock'), '');
  fs.rmSync(path.join(folder(id), 'a.txt'));
  fs.writeFileSync(`${folder(id)}.pid`, String(process.pid));
  await no('codex', 'update_task', { id, status: 'doing' }, /not created completely/);
  const old = new Date(Date.now() - 2 * 3600000);
  fs.utimesSync(`${folder(id)}.pid`, old, old); // the number now belongs to another program
  await ok('codex', 'update_task', { id, status: 'doing' });
  assert.equal(fs.readFileSync(path.join(folder(id), 'a.txt'), 'utf8'), 'a\n');
  assert.equal(git(folder(id), 'status', '--porcelain'), '');
  assert.ok(!fs.existsSync(`${folder(id)}.pid`));
});

test('completing a cut-off worktree never resets a link to the main folder', async (t) => {
  const { w, ok, no, add, folder } = await scene(t);
  const id = await add('codex');
  git(w.repo, 'switch', '-qc', `task/${id}`);
  fs.mkdirSync(path.join(w.repo, '.worktrees'));
  fs.symlinkSync(w.repo, folder(id), 'junction');
  put(path.join(w.repo, 'a.txt'), 'USER WORK');
  fs.rmSync(path.join(w.repo, '.git/index'));
  await no('codex', 'update_task', { id, status: 'doing' }, /failed/);
  assert.equal(fs.readFileSync(path.join(w.repo, 'a.txt'), 'utf8'), 'USER WORK');
  fs.unlinkSync(folder(id));
});

test('paths too long for Windows defaults still get a worktree', { skip: process.platform !== 'win32' }, async (t) => {
  const { w, ok, add, folder } = await scene(t);
  const room = 245 - w.repo.length;
  const file = path.join('d'.repeat(Math.floor(room / 2)), 'f'.repeat(room - Math.floor(room / 2) - 2));
  put(path.join(w.repo, file), 'long\n');
  git(w.repo, 'add', '-A'); git(w.repo, 'commit', '-qm', 'long');
  const id = await add('codex');
  assert.match(await ok('codex', 'update_task', { id, status: 'doing' }), /1 file\(s\) have paths over/);
  assert.ok(fs.existsSync(path.join(folder(id), file)));
  assert.equal(git(folder(id), 'status', '--porcelain'), '');
});

test('new files that look like secrets are not committed unasked', async (t) => {
  const { ok, no, take, folder } = await scene(t);
  const id = await take('claude'), at = (f) => path.join(folder(id), f);
  const harmless = ['.env-example', '.env.example', 'id_rsa_test.pub', 'secret.example.yaml', 'secretary.json', 'secrets.schema.json'];
  for (const f of ['.env', ...harmless, 'conf/server.key', 'b.txt']) put(at(f), 'x\n');
  git(folder(id), 'add', 'conf/server.key'); // staged by hand first
  put(at('prod.env'), 'x\n'); git(folder(id), 'add', '-N', 'prod.env');
  await no('claude', 'update_task', { id, status: 'review', commit: 'c' }, /prod\.env/);
  git(folder(id), 'rm', '-q', '--cached', 'prod.env'); fs.rmSync(at('prod.env'));
  await no('claude', 'update_task', { id, status: 'review', commit: 'c' }, /\.env, conf\/server\.key\. Add/);
  put(at('.gitignore'), '.env\n');
  await ok('claude', 'update_task', { id, status: 'review', commit: 'c', allow_secret_files: true });
  assert.deepEqual(git(folder(id), 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), [...harmless, '.gitignore', 'b.txt', 'conf/server.key'].sort());
});
