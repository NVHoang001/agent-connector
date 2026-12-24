import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { client, ids, makeWorld, snapshot } from './helpers.mjs';

let w; let c;
before(() => { w = makeWorld(); c = { claude: client(w, 'claude'), codex: client(w, 'codex'), ag: client(w, 'antigravity') }; });
after(async () => { await Promise.all(Object.values(c).map((x) => x.close())); w.cleanup(); });

test('protocol: initialize, unknown method, bad JSON, notification', async () => {
  const r = await c.claude.rpc('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(r.result.protocolVersion, '2025-06-18');
  c.claude.raw('{"jsonrpc":"2.0","method":"notifications/initialized"}\nnot json\n');
  assert.equal((await c.claude.rpc('nope')).error.code, -32601);
  assert.deepEqual(c.claude.other.map((m) => m.error.code), [-32700]);
  const names = (await c.claude.rpc('tools/list')).result.tools.map((t) => t.name);
  for (const n of ['list_sessions', 'read_session', 'send_message', 'read_messages']) assert.ok(names.includes(n), n);
});

test('list_sessions sees all three tools, filters by project, hides internals', async () => {
  const { sessions, warnings } = JSON.parse((await c.codex.call('list_sessions', { project: w.repo.toLowerCase() })).text);
  assert.equal(warnings, undefined);
  const by = Object.fromEntries(sessions.map((s) => [s.id, s]));
  assert.equal(by[ids.claude].title, 'Tên phiên Claude');
  assert.equal(by[ids.codex].title, 'Tên phiên Codex');
  assert.equal(by[ids.codexZst].title, 'phiên nén');
  assert.equal(by[ids.ag].title, 'Tên phiên AG');
  assert.equal(by[ids.agNoText].readable, false);
  assert.equal(by[ids.codexSub], undefined);
  assert.equal(by[ids.codexSubZst], undefined);
  const none = JSON.parse((await c.codex.call('list_sessions', { project: path.join(w.root, 'other') })).text);
  assert.equal(none.sessions.length, 0);
});

test('internal Codex sessions cannot be read by id in either format', async () => {
  for (const id of [ids.codexSub, ids.codexSubZst]) {
    for (const agent of ['codex', undefined]) {
      const result = await c.claude.call('read_session', { id, agent });
      assert.ok(result.isError);
      assert.doesNotMatch(result.text, /INTERNAL/);
    }
  }
});

test('read_session returns only what was said', async () => {
  for (const [id, said] of [[ids.claude, 'xin chào'], [ids.codex, 'chào Codex'], [ids.codexZst, 'phiên nén'], [ids.ag, 'ag trả lời']]) {
    const { text, isError } = await c.ag.call('read_session', { id });
    assert.ok(!isError && text.includes(said), text);
    assert.doesNotMatch(text, /SECRET|META|HIDDEN|THOUGHT|TOOL-OUTPUT|DEV|ENV|METADATA/);
  }
  const gone = await c.ag.call('read_session', { id: ids.agNoText });
  assert.ok(gone.isError && gone.text.includes('no readable transcript'));
  assert.ok((await c.ag.call('read_session', { id: '../../.credentials' })).isError);
});

test('read_session pages back without losing a message', async () => {
  const { readSession } = await import('../src/sessions.mjs');
  const fs = await import('node:fs');
  const id = '77777777-7777-4777-8777-777777777777';
  const rows = Array.from({ length: 30 }, (_, i) => JSON.stringify({ type: 'user', cwd: w.repo, message: { content: `m${i} ${'x'.repeat(i === 15 ? 2000 : 90)}` } }));
  fs.writeFileSync(path.join(w.home, '.claude/projects', w.repo.replace(/[^a-z0-9]/gi, '-'), `${id}.jsonl`), rows.join('\n'));
  process.env.AGENT_CONNECTOR_USER_HOME = w.home;
  const seen = [];
  for (let b; ;) {
    const r = await readSession({ id, max_chars: 500, before: b });
    seen.unshift(...r.messages.map((m) => m.index));
    if (r.older_before === null) break;
    b = r.older_before;
  }
  assert.deepEqual(seen, Array.from({ length: 30 }, (_, i) => i));
});

test('messages travel in all six directions and are read once', async () => {
  const pairs = [['claude', 'codex'], ['claude', 'antigravity'], ['codex', 'claude'], ['codex', 'antigravity'], ['antigravity', 'claude'], ['antigravity', 'codex']];
  const of = (a) => c[a === 'antigravity' ? 'ag' : a];
  await Promise.all(pairs.map(([a, b]) => of(a).call('send_message', { to: b, body: `từ ${a} tới ${b}`, project: w.repo, kind: 'task' })));
  assert.equal((await of('codex').call('read_messages', { project: path.join(w.root, 'other') })).text, 'No messages.');
  for (const me of ['claude', 'codex', 'antigravity']) {
    const { text } = await of(me).call('read_messages', { project: w.repo });
    for (const [a, b] of pairs) assert.equal(text.includes(`từ ${a} tới ${b}`), b === me);
    assert.equal((await of(me).call('read_messages')).text, 'No messages.');
    assert.ok((await of(me).call('read_messages', { include_read: true })).text.includes('từ'));
  }
});

test('bad input gives a clear error and the server lives on', async () => {
  assert.match((await c.claude.call('send_message', { to: 'claude', body: 'x' })).text, /another agent/);
  assert.match((await c.claude.call('send_message', { to: 'gpt', body: 'x' })).text, /one of/);
  assert.match((await c.claude.call('send_message', { to: 'codex', body: 'x', project: 'rel/path' })).text, /absolute/);
  assert.match((await c.claude.call('send_message', { to: 'codex', body: 'x', projet: 'D:/x' })).text, /unknown argument/);
  assert.match((await c.claude.call('send_message', { to: 'codex' })).text, /missing/);
  assert.equal((await c.claude.rpc('ping')).error, undefined);
});

test('200 parallel sends from three processes lose nothing', async () => {
  const jobs = Array.from({ length: 200 }, (_, i) => c[i % 2 ? 'claude' : 'ag'].call('send_message', { to: 'codex', body: `n${i}` }));
  assert.ok((await Promise.all(jobs)).every((r) => !r.isError));
  const got = new Set();
  for (let i = 0; i < 2; i++) for (const m of JSON.parse((await c.codex.call('read_messages', { limit: 100 })).text.split('\n').slice(1).join('\n')).messages) got.add(m.body);
  assert.equal(got.size, 200);
});

test('session folders are never written to', async () => {
  const before_ = snapshot(w.home);
  const fresh = client(w, 'claude');
  await fresh.call('list_sessions');
  for (const id of [ids.claude, ids.codex, ids.codexZst, ids.ag]) await fresh.call('read_session', { id });
  await fresh.close();
  assert.deepEqual(snapshot(w.home), before_);
});

test('plain and compressed session pages preserve UTF-8 across chunk boundaries and skip partial lines', async () => {
  const fs = await import('node:fs');
  const zlib = await import('node:zlib');
  const dir = path.join(w.home, '.codex', 'sessions');
  const header = JSON.stringify({ type: 'session_meta', payload: { source: 'exec', cwd: w.repo } }) + '\n';
  const message = text => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text }] } });
  const prefix = header + message('A').split('A"')[0];
  const text = 'x'.repeat(262143 - Buffer.byteLength(prefix)) + '🌿';
  const raw = header + message(text) + '\n' + message('Việt Nam') + '\n' + '{"incomplete":';
  for (const zipped of [false, true]) {
    const id = zipped ? '99999999-9999-4999-8999-999999999999' : 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const file = path.join(dir, 'rollout-test-' + id + '.jsonl' + (zipped ? '.zst' : ''));
    fs.writeFileSync(file, zipped ? zlib.zstdCompressSync(raw) : raw);
    const result = await c.codex.call('read_session', { agent: 'codex', id, max_chars: 500 });
    assert.match(result.text, /1 of 2 messages.*before=1/);
    assert.match(result.text, /Việt Nam/);
    const first = await c.codex.call('read_session', { agent: 'codex', id, max_chars: 500, before: 1 });
    assert.ok(first.text.includes('[cut: ' + (text.length - 500) + ' more characters]'));
  }
});

test('a Codex session is dated by its last record, since Codex leaves the file time behind', async () => {
  const fs = await import('node:fs');
  const line = (at, text) => JSON.stringify({ timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text }] } }) + '\n';
  const put = (id, mtime, at) => {
    const file = path.join(w.home, '.codex', 'sessions', `rollout-time-${id}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { source: 'vscode', cwd: w.repo } }) + '\n' + line(at, 'bắt đầu'));
    fs.utimesSync(file, new Date(mtime), new Date(mtime));
    return file;
  };
  const long = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', short = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const started = '2030-01-01T10:00:00.000Z', ended = '2030-01-01T12:00:00.000Z';
  const file = put(long, started, started);
  put(short, '2030-01-01T11:00:00.000Z', '2030-01-01T11:00:00.000Z');
  const list = async (limit) => JSON.parse((await c.claude.call('list_sessions', { agent: 'codex', limit })).text).sessions;
  assert.deepEqual((await list(2)).map((s) => s.id), [short, long]);
  fs.appendFileSync(file, line(ended, 'vẫn đang làm'));
  fs.utimesSync(file, new Date(started), new Date(started));
  assert.deepEqual((await list(1)).map((s) => [s.id, s.updated_at]), [[long, ended]]);
  // Never listed before, started long ago and resumed just now.
  const resumed = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', now = '2030-01-01T13:00:00.000Z';
  const old = put(resumed, '2020-01-01T10:00:00.000Z', '2020-01-01T10:00:00.000Z');
  fs.appendFileSync(old, line(now, 'làm tiếp'));
  fs.utimesSync(old, new Date('2020-01-01T10:00:00.000Z'), new Date('2020-01-01T10:00:00.000Z'));
  assert.deepEqual((await list(1)).map((s) => [s.id, s.updated_at]), [[resumed, now]]);
});
