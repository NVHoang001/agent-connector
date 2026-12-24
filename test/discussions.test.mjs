import test from 'node:test';
import assert from 'node:assert/strict';
import { client, makeWorld } from './helpers.mjs';

test('discussion budget survives restart and covers parallel branches across three agents', async (t) => {
  const w = makeWorld();
  const c = Object.fromEntries(['codex', 'claude', 'antigravity'].map(a => [a, client(w, a)]));
  t.after(async () => {
    await Promise.all(Object.values(c).map(x => x.close()));
    w.cleanup();
  });
  const send = (from, to, body, reply_to, project) =>
    c[from].call('send_message', { to, body, reply_to, project });
  const id = result => {
    assert.equal(result.isError, false, result.text);
    return result.text.match(/Sent message (\S+)/)[1];
  };
  const root = id(await send('codex', 'claude', 'question', undefined, w.repo));
  assert.match((await send('antigravity', 'codex', 'wrong parent', root)).text, /inbox/);
  const first = id(await send('claude', 'antigravity', 'check this', root));
  assert.match((await send('claude', 'antigravity', ' check  this ', root)).text, /duplicate/);
  const second = id(await send('antigravity', 'codex', 'evidence', first));
  const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => i % 2
    ? send('claude', 'codex', 'branch ' + i, root)
    : send('codex', 'claude', 'branch ' + i, second)));
  assert.equal(answers.filter(r => !r.isError).length, 4);
  assert.equal(answers.filter(r => r.isError && /limit reached/.test(r.text)).length, 8);
  await c.claude.close();
  c.claude = client(w, 'claude');
  assert.match((await send('claude', 'codex', 'again', root)).text, /limit reached/);
  const messages = (await Promise.all(Object.values(c).map(async agent => {
    const { text } = await agent.call('read_messages', { project: w.repo });
    return JSON.parse(text.slice(text.indexOf('{'))).messages;
  }))).flat();
  assert.equal(messages.length, 7);
  assert.deepEqual(messages.filter(m => m.thread_id === root && m.project === w.repo)
    .map(m => m.reply_number).sort(), [1, 2, 3, 4, 5, 6]);
  const other = id(await send('codex', 'claude', 'unrelated'));
  assert.match((await send('claude', 'codex', 'another answer', other)).text, /Reply 1\/6/);
});
