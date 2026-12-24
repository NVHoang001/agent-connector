import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeWorld } from './helpers.mjs';
import { pending, readMessages, sendMessage } from '../src/mailbox.mjs';

const HOOK = fileURLToPath(new URL('../src/hook.mjs', import.meta.url));
let w;
before(() => { w = makeWorld(); process.env.AGENT_CONNECTOR_HOME = w.data; });
beforeEach(() => fs.rmSync(w.data, { recursive: true, force: true }));
after(() => w.cleanup());

const run = (agent, input) => {
  const r = spawnSync(process.execPath, [HOOK, '--agent', agent], { env: w.env, encoding: 'utf8', input: typeof input === 'string' ? input : JSON.stringify(input) });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const injected = (out) => JSON.parse(out).injectSteps?.[0].systemMessage.systemMessage;

test('hook announces count, senders and tasks without the text, and leaves messages unread', () => {
  sendMessage('codex', { to: 'claude', body: 'BODY-ONE', project: w.repo });
  sendMessage('antigravity', { to: 'claude', body: 'BODY-TWO', project: w.repo, kind: 'task' });
  const out = run('claude', { cwd: w.repo });
  assert.match(out, /2 unread message\(s\) for you from codex, antigravity, 1 of them task/);
  assert.doesNotMatch(out, /BODY/);
  assert.equal(run('claude', { cwd: w.repo }), out);
  assert.equal(pending('claude').length, 2);
  readMessages('claude', { project: w.repo });
  assert.equal(run('claude', { cwd: w.repo }), '');
});

test('hook stays silent about other repos and other agents', () => {
  sendMessage('claude', { to: 'codex', body: 'x', project: path.join(w.root, 'other') });
  assert.equal(run('codex', { cwd: w.repo }), '');
  assert.equal(run('codex', {}), '');
  assert.equal(run('claude', { cwd: path.join(w.root, 'other') }), '');
  sendMessage('claude', { to: 'codex', body: 'no repo' });
  assert.match(run('codex', { cwd: w.repo }), /1 unread/);
  assert.match(run('codex', {}), /1 unread/);
});

test('antigravity: right JSON shape, once per turn, each message counted once', () => {
  const input = { workspacePaths: [w.repo, path.join(w.repo, 'sub')], cwd: w.root };
  assert.equal(run('antigravity', input), '{}');
  sendMessage('codex', { to: 'antigravity', body: 'x', project: w.repo });
  assert.match(injected(run('antigravity', { ...input, invocationNum: 0 })), /1 unread/);
  assert.match(injected(run('antigravity', input)), /1 unread/);
  assert.equal(run('antigravity', { ...input, invocationNum: 1 }), '{}');
});

test('hook never fails the turn on bad input', () => {
  sendMessage('codex', { to: 'claude', body: 'x' });
  for (const bad of ['', 'not json', 'null', '{"cwd":"rel/path"}']) {
    assert.equal(run('claude', bad), '');
    assert.equal(run('antigravity', bad), '{}');
  }
});
