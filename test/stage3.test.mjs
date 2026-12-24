import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { client, makeWorld } from './helpers.mjs';
import { holdFiles, listHolds } from '../src/holds.mjs';
import { prune, read, update } from '../src/ledger.mjs';

const HOOK = fileURLToPath(new URL('../src/hook.mjs', import.meta.url));
let w; let c;
before(() => {
  w = makeWorld();
  process.env.AGENT_CONNECTOR_HOME = w.data;
  c = { claude: client(w, 'claude'), codex: client(w, 'codex'), antigravity: client(w, 'antigravity') };
});
beforeEach(() => fs.rmSync(w.data, { recursive: true, force: true }));
after(async () => { await Promise.all(Object.values(c).map((x) => x.close())); w.cleanup(); });

const ok = async (agent, tool, args) => { const r = await c[agent].call(tool, args); assert.ok(!r.isError, r.text); return r.text; };
const no = async (agent, tool, args, why) => { const r = await c[agent].call(tool, args); assert.ok(r.isError, r.text); assert.match(r.text, why); };
const create = async (agent, args) => (await ok(agent, 'create_task', { project: w.repo, title: 'việc', ...args })).match(/\d{17}-[0-9a-f]{8}/)[0];
const board = async (args = {}) => JSON.parse((await ok('claude', 'list_tasks', args)).split('\n').slice(1).join('\n'));
const inbox = (agent) => ok(agent, 'read_messages', {});

test('a task goes through take, review, changes, done, and the others are told', async () => {
  const id = await create('claude', { for: 'codex', details: 'CHI-TIẾT' });
  assert.match(await inbox('codex'), new RegExp(id));
  await no('antigravity', 'update_task', { id, status: 'doing' }, /meant for codex/);
  await ok('codex', 'update_task', { id, status: 'doing' });
  await no('claude', 'update_task', { id, status: 'review' }, /codex is working/);
  await ok('codex', 'update_task', { id, status: 'review', note: 'xong, test đạt' });
  assert.match(await inbox('claude'), /doing -> review.*xong, test đạt/s);
  await no('claude', 'update_task', { id, status: 'doing' }, /note/);
  await ok('claude', 'update_task', { id, status: 'doing', note: 'thiếu test' });
  assert.match(await inbox('codex'), /thiếu test/);
  assert.equal((await board({ id })).owner, 'codex');
  await ok('codex', 'update_task', { id, status: 'review' });
  await ok('claude', 'update_task', { id, status: 'done' });
  await no('codex', 'update_task', { id, status: 'doing' }, /it is done/);
  assert.equal((await board()).tasks.length, 0);
  const full = await board({ id });
  assert.equal(full.details, 'CHI-TIẾT');
  assert.deepEqual(full.history.map((h) => h.status), ['waiting', 'doing', 'review', 'doing', 'review', 'done']);
});

test('list_tasks filters by project; bad ids and input are refused', async () => {
  await create('claude');
  assert.equal((await board({ project: path.join(w.root, 'other') })).tasks.length, 0);
  assert.equal((await board({ project: w.repo })).tasks[0].details, undefined);
  await no('claude', 'update_task', { id: '../../x', status: 'doing' }, /no task/);
  await no('claude', 'list_tasks', { id: '20260101000000000-00000000' }, /no task/);
  await no('claude', 'create_task', { title: ' ', project: w.repo }, /title is empty/);
  await no('claude', 'create_task', { title: 'x', project: '' }, /project must be/);
});

test('racing for one task: exactly one agent gets it', async () => {
  const ids = await Promise.all(Array.from({ length: 15 }, () => create('claude')));
  const takes = await Promise.all(ids.flatMap((id) => Object.values(c).map((x) => x.call('update_task', { id, status: 'doing' }))));
  assert.equal(takes.filter((r) => !r.isError).length, ids.length);
  for (const r of takes.filter((x) => x.isError)) assert.match(r.text, /already took it/);
});

test('racing for one file: exactly one agent holds it; other files are not lost', async () => {
  for (let i = 0; i < 8; i++) {
    const r = await Promise.all(Object.entries(c).flatMap(([a, x]) => [
      x.call('hold_files', { project: w.repo, paths: [`same${i}.txt`] }), x.call('hold_files', { project: w.repo, paths: [`${a}${i}.txt`] })]));
    assert.equal(r.filter((x) => !x.isError).length, 4);
  }
  assert.equal(listHolds().length, 32);
});

test('holds: all or none, folders cover files, release and expiry', async () => {
  await ok('codex', 'hold_files', { project: w.repo, paths: ['src'], note: 'sửa API' });
  await no('claude', 'hold_files', { project: w.repo, paths: ['free.txt', 'SRC/a.js'] }, /nothing was held.*held by codex.*sửa API/s);
  await no('claude', 'hold_files', { project: w.repo, paths: ['.'] }, /not a file or folder inside/);
  await no('claude', 'hold_files', { project: w.repo, paths: ['../x'] }, /not a file or folder inside/);
  await no('claude', 'hold_files', { project: w.repo, paths: [] }, /paths must be/);
  assert.match(await ok('claude', 'release_files', { project: w.repo }), /held nothing/);
  assert.equal(listHolds().length, 1);
  await ok('codex', 'release_files', { project: w.repo });
  await ok('claude', 'hold_files', { project: w.repo, paths: ['src/a.js'] });
  update(path.join(w.data, 'holds'), (s) => ({ holds: s.holds.map((h) => ({ ...h, until: '2020-01-01T00:00:00.000Z' })) }));
  await ok('codex', 'hold_files', { project: w.repo, paths: ['src/a.js'] });
});

test('finishing or giving up a task releases its files only', async () => {
  for (const end of ['waiting', 'done']) {
    const id = await create('codex');
    await ok('codex', 'update_task', { id, status: 'doing' });
    await ok('codex', 'hold_files', { project: w.repo, paths: ['a', 'b'], task: id });
    await ok('codex', 'hold_files', { project: w.repo, paths: ['c'] });
    assert.match(await ok('codex', 'update_task', { id, status: end }), /Released 2/);
    assert.deepEqual(listHolds().map((h) => path.basename(h.path)), ['c']);
  }
});

test('holds that would protect nothing are refused; other spellings of a path are the same file', async () => {
  for (const p of ['src/**', '*.js']) await no('codex', 'hold_files', { project: w.repo, paths: [p] }, /patterns do not work/);
  await no('codex', 'hold_files', { project: path.join(w.root, 'nope'), paths: ['a'] }, /does not exist/);
  await no('codex', 'hold_files', { project: w.repo, paths: ['a'], note: 'x'.repeat(301) }, /note is over/);
  const link = path.join(w.root, 'link');
  if (!fs.existsSync(link)) fs.symlinkSync(w.repo, link, 'junction');
  const spellings = [link];
  if (process.platform === 'win32') spellings.push(`\\\\?\\${w.repo}`, w.repo.replace(/^([A-Z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll('\\', '/'));
  await ok('codex', 'hold_files', { project: spellings.at(-1), paths: ['src/a.js', './src/A.js'.replace('A', process.platform === 'win32' ? 'A' : 'a')] });
  assert.equal(listHolds().length, 1);
  for (const s of spellings) {
    await no('claude', 'hold_files', { project: s, paths: ['src/a.js'] }, /held by codex/);
    assert.match(hook('claude', edits.claude(`${s}/src/a.js`)), /deny/, s);
  }
  assert.match(hook('antigravity', { ...edits.antigravity('src/a.js'), cwd: undefined, workspacePaths: [w.repo] }), /deny/);
});

test('a folder that contains a held file cannot be held or deleted by another agent', async () => {
  await ok('claude', 'hold_files', { project: w.repo, paths: ['src/a.js'] });
  await no('codex', 'hold_files', { project: w.repo, paths: ['src'] }, /held by claude/);
  assert.match(hook('antigravity', { hookEventName: 'PreToolUse', cwd: w.repo, toolCall: { name: 'delete_file', args: { Path: path.join(w.repo, 'src') } } }), /deny/);
  await ok('claude', 'hold_files', { project: w.repo, paths: ['lib'] });
  await no('claude', 'release_files', { project: w.repo, paths: ['lib/x.js'] }, /whole folder/);
});

test('holds for a task need that task, and renewing keeps the link', async () => {
  const id = await create('claude');
  const hold = (agent, args) => [agent, 'hold_files', { project: w.repo, paths: ['a'], ...args }];
  await no(...hold('codex', { task: 'nope' }), /no task/);
  await no(...hold('codex', { task: id }), /take it/);
  await ok('codex', 'update_task', { id, status: 'doing' });
  await no(...hold('claude', { task: id }), /owner codex/);
  await ok(...hold('codex', { task: id, note: 'n' }));
  await ok(...hold('codex'));
  assert.equal(listHolds()[0].note, 'n');
  await ok('codex', 'update_task', { id, status: 'review' });
  await no('claude', 'update_task', { id, status: 'waiting' }, /only codex/);
  assert.match(await ok('claude', 'update_task', { id, status: 'done' }), /Released 1/);
});

test('damage in one place stays there', async () => {
  const [good, bad] = [await create('claude'), await create('claude')];
  fs.writeFileSync(path.join(w.data, 'tasks', bad, '00000002.json'), '');
  assert.deepEqual((await board()).tasks.map((t) => t.id), [good]);
  await ok('codex', 'update_task', { id: good, status: 'doing' });
  fs.mkdirSync(path.join(w.data, 'holds'), { recursive: true });
  fs.writeFileSync(path.join(w.data, 'holds', '00000001.json'), '');
  assert.match(await ok('codex', 'update_task', { id: good, status: 'done' }), /now done.*move is saved.*damaged/s);
  assert.match(await inbox('claude'), /doing -> done/);
});

test('ledger keeps recent versions and prunes old ones', () => {
  const dir = path.join(w.data, 'x');
  for (let i = 1; i <= 5; i++) update(dir, () => ({ i }));
  prune(dir);
  assert.equal(fs.readdirSync(dir).length, 5);
  for (const f of fs.readdirSync(dir).slice(0, 3)) fs.utimesSync(path.join(dir, f), 1e9, 1e9);
  prune(dir);
  assert.deepEqual(fs.readdirSync(dir), ['00000003.json', '00000004.json', '00000005.json']);
  assert.equal(read(dir).i, 5);
});

const hook = (agent, input) => {
  const r = spawnSync(process.execPath, [HOOK, '--agent', agent], { env: w.env, encoding: 'utf8', input: JSON.stringify(input) });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const edits = {
  claude: (file) => ({ hook_event_name: 'PreToolUse', cwd: w.repo, tool_name: 'Edit', tool_input: { file_path: file } }),
  codex: (file) => ({ hook_event_name: 'PreToolUse', cwd: w.repo, tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Add File: new.txt\n+x\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch` } }),
  antigravity: (file) => ({ hookEventName: 'PreToolUse', cwd: w.repo, toolCall: { name: 'edit_file', args: { Path: file, Target: 'a', Replacement: 'b' } } }),
};

test('hook stops edits to files another agent holds, and nothing else', () => {
  const file = path.join(w.repo, 'src', 'a.js');
  for (const [me, edit] of Object.entries(edits)) {
    fs.rmSync(w.data, { recursive: true, force: true });
    const free = me === 'antigravity' ? '{}' : '';
    const other = me === 'claude' ? 'codex' : 'claude';
    assert.equal(hook(me, edit(file)), free);
    holdFiles(me, { project: w.repo, paths: ['src'] });
    assert.equal(hook(me, edit(file)), free, 'own hold');
    fs.rmSync(w.data, { recursive: true, force: true });
    holdFiles(other, { project: w.repo, paths: ['src'] });
    for (const f of [file, 'src/a.js']) {
      const out = JSON.parse(hook(me, edit(f)));
      assert.equal(me === 'antigravity' ? out.decision : out.hookSpecificOutput.permissionDecision, 'deny');
      assert.match(JSON.stringify(out), new RegExp(`held by ${other}`));
    }
    assert.equal(hook(me, edit(path.join(w.repo, 'b.js'))), free);
  }
});

test('hook: moves and deletes in a patch count, reading does not, damage does not block', () => {
  holdFiles('claude', { project: w.repo, paths: ['a.js'] });
  const patch = (body) => hook('codex', { ...edits.codex('x'), tool_input: { command: body } });
  assert.match(patch('*** Begin Patch\n*** Update File: z.js\n*** Move to: a.js\n*** End Patch'), /deny/);
  assert.match(patch('*** Begin Patch\n*** Delete File: a.js\n*** End Patch'), /deny/);
  assert.equal(hook('antigravity', { hookEventName: 'PreToolUse', cwd: w.repo, toolCall: { name: 'read_file', args: { Path: path.join(w.repo, 'a.js') } } }), '{}');
  fs.writeFileSync(path.join(w.data, 'holds', '00000099.json'), '{');
  assert.equal(hook('codex', edits.codex('a.js')), '');
});
