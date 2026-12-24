import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './helpers.mjs';
import { start, status, ask, stop, stopAll, command } from '../src/runs.mjs';
import { setCoordinator } from '../src/workspace.mjs';
import { update } from '../src/ledger.mjs';

let w, repo, id;
const cli = fileURLToPath(new URL('../src/discuss.mjs', import.meta.url));
const fake = code => () => ({ file: process.execPath, args: ['-e', code] });
const echo = fake("process.stdin.pipe(process.stdout)");
const send = (question, launch = echo, agent = 'claude') => ask(repo, 'codex', id, agent, question, { launch });
beforeEach(() => {
  w = makeWorld();
  repo = w.repo;
  process.env.AGENT_CONNECTOR_HOME = w.data;
  process.env.AGENT_CONNECTOR_USER_HOME = w.home;
  id = start(repo, 'codex').id;
});
afterEach(() => w.cleanup());

test('per-repo lead, nesting, duplicate input and restart', async () => {
  setCoordinator('codex', { project: repo, agent: 'codex' });
  assert.throws(() => start(repo, 'claude'), /coordinates/);
  assert.throws(() => start(repo, 'codex'), /already open/);
  await assert.rejects(send('self', echo, 'codex'), /itself/);
  await assert.rejects(ask(repo, 'codex', 'other', 'claude', 'test'), /Unknown/);
  assert.match(await send('review this'), /review this/);
  await assert.rejects(send('review  this'), /Duplicate/);
  const nested = fake(`const r = require('node:child_process').spawnSync(process.execPath, [${JSON.stringify(cli)}, 'start', 'claude'], {encoding:'utf8'}); console.log(r.stderr)`);
  assert.match(await send('attempt recursion', nested), /Nested/);
  assert.equal(status(repo).used, 2);
  const snapshot = execFileSync(process.execPath, [cli, 'status'], { cwd: repo, env: w.env, stdio: 'pipe' });
  assert.equal(JSON.parse(snapshot).used, 2);
  stop(repo, id);
  await assert.rejects(send('late'), /stopped/);
  assert.notEqual(start(repo, 'codex').id, id);
});

test('two concurrent children, six calls total and no seventh launch', async () => {
  const one = send('one');
  const two = send('two');
  await assert.rejects(send('third'), /already running/);
  await Promise.all([one, two]);
  for (let i = 3; i <= 5; i++) await send(String(i));
  const results = await Promise.allSettled([send('six'), send('seven')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(status(repo).used, 6);
  assert.equal(status(repo).active, 0);
  assert.equal(status(repo).stop, 'limit reached');
});

test('same answer ends a run even if the lead changes the question', async () => {
  const fixed = fake("console.log('unchanged')");
  await send('first', fixed);
  await send('second', fixed);
  assert.equal(status(repo).stop, 'repeated answer');
  await assert.rejects(send('third'), /stopped/);
});

test('deadline kills a hanging child and failed attempts consume budget', async () => {
  const root = path.join(w.data, 'runs');
  update(path.join(root, fs.readdirSync(root)[0]), r => ({ ...r, deadline: Date.now() + 400 }));
  await assert.rejects(send('hang', fake('setInterval(()=>{}, 10000)')), /expired|cancelled/);
  assert.equal(status(repo).used, 1);
  assert.equal(status(repo).active, 0);
  assert.equal(status(repo).stop, 'expired');
});

test('stop-all cancels running calls in separate repos', async () => {
  const other = path.join(w.root, 'other');
  fs.mkdirSync(other);
  const second = start(other, 'claude');
  const launch = fake('setInterval(()=>{}, 10000)');
  const replies = Promise.allSettled([send('hang', launch), ask(other, 'claude', second.id, 'codex', 'hang', { launch })]);
  await pause(100);
  stopAll();
  assert.ok((await replies).every(r => r.status === 'rejected'));
  for (const folder of [repo, other]) {
    assert.equal(status(folder).stop, 'cancelled');
    assert.equal(status(folder).active, 0);
  }
});

test('agent errors or excessive output stop further launches', async () => {
  await assert.rejects(send('too long', fake("console.log('x'.repeat(200000))")), /output limit/);
  assert.equal(status(repo).stop, 'agent failed');
  id = start(repo, 'codex').id;
  await assert.rejects(send('error', fake('process.exit(1)')), /exit 1/);
  assert.equal(status(repo).used, 1);
  await assert.rejects(send('different'), /stopped/);
});

test('independent supervisors race for the last slot and only one child actually starts', async () => {
  for (let i = 0; i < 5; i++) await send(String(i));
  const module = new URL('../src/runs.mjs', import.meta.url).href;
  const log = path.join(repo, 'starts');
  const code = "require('node:fs').appendFileSync('starts','x'); console.log('final')";
  const run = question => promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    `import { ask } from ${JSON.stringify(module)};
    await ask(process.cwd(), 'codex', '${id}', 'claude', '${question}', {
      launch: () => ({ file: process.execPath, args: ['-e', ${JSON.stringify(code)}] })
    });`], { cwd: repo, env: w.env });
  const attempts = await Promise.allSettled([run('A'), run('B'), run('C')]);
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter(r => /Call limit/.test(r.reason?.stderr)).length, 2);
  assert.equal(fs.readFileSync(log, 'utf8'), 'x');
});

test('only one explicit retry after a temporary launch error', async () => {
  const unavailable = () => { throw Object.assign(new Error('busy'), { code: 'EAGAIN' }); };
  await assert.rejects(send('try', unavailable), /busy/);
  assert.equal(status(repo).calls[0].status, 'retryable');
  await assert.rejects(send('try', unavailable), /busy/);
  await assert.rejects(send('try', echo), /stopped/);
  assert.equal(status(repo).used, 2);
});

test('cancellation terminates the child and its descendant', async () => {
  const marker = path.join(repo, 'descendant.pid');
  const code = `const p = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], {stdio:'ignore'});
    require('node:fs').writeFileSync('descendant.pid', String(p.pid));
    setTimeout(()=>{}, 10000);`;
  const done = assert.rejects(send('nested process', fake(code)), /cancelled/);
  for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await pause(50);
  stop(repo, id);
  await done;
  const pid = Number(fs.readFileSync(marker, 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('model policy is fixed per run and rejected requests cost no calls', async () => {
  const options = { launch: echo, model: 'claude-opus-5-6' };
  await assert.rejects(ask(repo, 'codex', id, 'claude', 'premium', options), /policy only/);
  await assert.rejects(send('unknown price', echo, 'antigravity'), /No approved/);
  assert.equal(status(repo).used, 0);
  await send('cheap test');
  assert.equal(status(repo).calls[0].model, 'claude-haiku-4-5');
  stop(repo, id);
  id = start(repo, 'codex', 'plan').id;
  await send('automatic');
  await assert.rejects(ask(repo, 'codex', id, 'claude', 'implicit', { launch: echo, model: 'auto' }), /policy only/);
  await ask(repo, 'codex', id, 'claude', 'design', options);
  await assert.rejects(ask(repo, 'codex', id, 'claude', 'unavailable', { launch: echo, model: 'claude-fable-5-2' }), /policy only/);
  assert.equal(status(repo).used, 2);
  assert.equal(status(repo).calls[0].model, options.model);
  assert.equal(status(repo).calls[1].model, options.model);
  for (const a of ['claude', 'codex', 'antigravity']) {
    const { args } = command(a, 'test', 'chosen-model', 50000);
    assert.equal(args[args.indexOf('--model') + 1], 'chosen-model');
  }
});

const metered = (agent, data) => () => ({
  ...fake('console.log(' + JSON.stringify(data) + ')')(), format: agent,
});
const claudeResult = (total_cost_usd, result = 'ok') => metered('claude', JSON.stringify({
  result, total_cost_usd, modelUsage: { 'claude-haiku-4-5-20251001': {} },
}));

test('reserve before launch, settle measured cost, block if another reservation will not fit', async () => {
  stop(repo, id);
  id = start(repo, 'codex', 'test', '0.08').id;
  const one = send('one', claudeResult(0.02));
  assert.equal(status(repo).budget.reserved, 0.05);
  await assert.rejects(send('two', echo), /Insufficient/);
  assert.equal(await one, 'ok');
  assert.equal(status(repo).budget.remaining, 0.06);
  await send('two', claudeResult(0.03, 'other'));
  await assert.rejects(send('three', echo), /Insufficient/);
  assert.deepEqual(status(repo).budget, {
    type: 'USD', limit: 0.08, estimated: 0.05, reserved: 0, unverified: 0, remaining: 0.03, overrun: 0,
  });
  assert.equal(status(repo).used, 2);
  const snapshot = execFileSync(process.execPath, [cli, 'status'], { cwd: repo, env: w.env });
  assert.deepEqual(JSON.parse(snapshot).budget, status(repo).budget);
});

test('bad usage keeps the reservation, exceeding the allowance stops the run', async () => {
  await assert.rejects(send('bad', claudeResult(-1)), /Cannot verify/);
  assert.equal(status(repo).budget.unverified, 0.05);
  assert.equal(status(repo).stop, 'agent failed');
  id = start(repo, 'codex', 'test', '0.01').id;
  await send('over', claudeResult(0.013));
  assert.equal(status(repo).budget.overrun, 0.003);
  assert.equal(status(repo).stop, 'allowance exceeded');
  await assert.rejects(send('again'), /stopped/);
});

test('Codex JSONL returns only the final response and adds usage across turns', async () => {
  stop(repo, id);
  id = start(repo, 'claude', 'plan', '1.00').id;
  const raw = [
    { type: 'item.completed', item: { type: 'command_execution', text: 'internal' } },
    { type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 50 } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'answer' } },
    { type: 'turn.completed', usage: { input_tokens: 900, cached_input_tokens: 40, output_tokens: 50 } },
  ].map(e => JSON.stringify(e)).join('\n');
  assert.equal(await ask(repo, 'claude', id, 'codex', 'design', { launch: metered('codex', raw) }), 'answer');
  assert.equal(status(repo).calls[0].model, 'gpt-6.3-astra');
  assert.equal(status(repo).budget.estimated, 0.011696);
  assert.equal(status(repo).calls[0].input_tokens, 1000);
  await assert.rejects(ask(repo, 'claude', id, 'codex', 'bad', { launch: metered('codex', '{}') }), /Cannot verify/);
  assert.equal(status(repo).budget.unverified, 0.5);
});

test('unknown pricing requires explicit quota mode, one call maximum', async () => {
  stop(repo, id);
  for (const invalid of ['0', 'Infinity', '-5', '1e4', '0.0000001']) assert.throws(() => start(repo, 'codex', 'plan', invalid), /budget/);
  id = start(repo, 'codex', 'brainstorm').id;
  await assert.rejects(send('idea', echo, 'antigravity'), /No USD/);
  stop(repo, id);
  id = start(repo, 'codex', 'brainstorm', 'quota').id;
  const first = send('idea', echo, 'antigravity');
  await assert.rejects(send('second', echo, 'antigravity'), /one Antigravity/);
  await first;
  assert.deepEqual(status(repo).budget, {type:'quota', calls_left:0});
  assert.equal(status(repo).calls[0].estimated_usd, null);
  assert.equal(status(repo).calls[0].model, 'gemini-4-neon-xhigh');
});

test('preview needs no run and never starts a model', () => {
  for (const [job, expected] of [['test','gpt-6-luna'], ['summary','gpt-6-luna'], ['code','gpt-6.2-sol'],
    ['debug','gpt-6.2-sol'], ['review','gpt-6.3-astra'], ['plan','gpt-6.3-astra'], ['architecture','gpt-6.3-astra'], ['brainstorm','gpt-6.3-astra']]) {
    const out = execFileSync(process.execPath, [cli, 'preview', job, 'codex'], { cwd: w.root, env: w.env });
    assert.equal(JSON.parse(out).model, expected);
  }
  assert.equal(status(repo).used, 0);
  const { args } = command('claude', '', 'claude-haiku-4-5', 30000);
  assert.equal(args[args.indexOf('--max-budget-usd') + 1], '0.03');
  assert.ok(command('codex', '', 'gpt-6-luna', 50000).args.includes('--json'));
});

test('a failing CLI can still report a billable result', async () => {
  const launch = () => ({ format: 'claude', ...fake("console.log(JSON.stringify({total_cost_usd:0.007,is_error:true})); process.exitCode=1")() });
  await assert.rejects(send('failure', launch), /Agent failed/);
  assert.equal(status(repo).budget.estimated, 0.007);
  assert.equal(status(repo).budget.unverified, 0);
  assert.equal(status(repo).calls[0].status, 'failed');
});

test('two supervisors cannot both claim the same remaining money', async () => {
  stop(repo, id);
  id = start(repo, 'codex', 'test', '0.05').id;
  const module = new URL('../src/runs.mjs', import.meta.url).href;
  const log = path.join(repo, 'money');
  const code = "require('node:fs').appendFileSync('money','x'); console.log(JSON.stringify({total_cost_usd:0.01,result:'ok'}))";
  const run = question => promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    `import { ask } from ${JSON.stringify(module)};
    await ask(process.cwd(), 'codex', '${id}', 'claude', '${question}', {
      launch: () => ({ format: 'claude', file: process.execPath, args: ['-e', ${JSON.stringify(code)}] })
    });`], { cwd: repo, env: w.env });
  const results = await Promise.allSettled([run('A'), run('B')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => /Insufficient USD/.test(r.reason?.stderr)).length, 1);
  assert.equal(fs.readFileSync(log, 'utf8'), 'x');
  assert.equal(status(repo).budget.remaining, 0.04);
});

test('Codex Standard pricing changes only above 272k and rejects impossible cache counts', async () => {
  const { decode } = await import('../src/model-policy.mjs');
  const measure = (input_tokens, cached_input_tokens) => decode('codex', 'gpt-6-luna', [
    JSON.stringify({ type: 'item.completed', item: {type:'agent_message',text:'ok'} }),
    JSON.stringify({ type: 'turn.completed', usage:{input_tokens, cached_input_tokens, output_tokens: 100} }),
  ].join('\n')).cost;
  assert.equal(measure(272000, 0), 27250);
  assert.equal(measure(272001, 0), 54476);
  assert.equal(measure(1000, 1000), 60);
  assert.throws(() => measure(1000, 1001), /Cannot verify/);
});
