import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export const SERVER = fileURLToPath(new URL('../src/server.mjs', import.meta.url));

export const ids = {
  claude: '11111111-1111-4111-8111-111111111111',
  codex: '22222222-2222-7222-8222-222222222222',
  codexZst: '33333333-3333-7333-8333-333333333333',
  codexSub: '44444444-4444-7444-8444-444444444444',
  codexSubZst: '88888888-8888-4888-8888-888888888888',
  ag: '55555555-5555-4555-8555-555555555555',
  agNoText: '66666666-6666-4666-8666-666666666666',
};

const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
const put = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };

// Outside any git repo: taking a task in a test creates a worktree in the repo around it.
const tempRoot = () => {
  const inGit = (p) => fs.existsSync(path.join(p, '.git')) || (path.dirname(p) !== p && inGit(path.dirname(p)));
  const found = [os.tmpdir(), path.join(process.env.LOCALAPPDATA || '/', 'Temp'), '/tmp'].find((p) => fs.existsSync(p) && !inGit(path.resolve(p)));
  if (!found) throw new Error('set TEMP to a folder outside any git repo');
  return found;
};

/** A fake home folder with one repo and sessions of all three tools. */
export function makeWorld() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(tempRoot(), 'agent-connector-')));
  const home = path.join(root, 'home');
  const data = path.join(root, 'data');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });

  put(path.join(home, '.claude/projects', repo.replace(/[^a-z0-9]/gi, '-'), `${ids.claude}.jsonl`), jsonl([
    { type: 'api-request-route', credential: 'SECRET-CREDENTIAL' },
    { type: 'user', isMeta: true, cwd: repo, message: { content: 'META' } },
    { type: 'user', cwd: repo, timestamp: 't1', message: { content: 'chào Claude<system-reminder>HIDDEN</system-reminder>' } },
    { type: 'assistant', cwd: repo, timestamp: 't2', message: { content: [{ type: 'thinking', thinking: 'THOUGHT' }, { type: 'text', text: 'xin chào' }] } },
    { type: 'user', cwd: repo, message: { content: [{ type: 'tool_result', content: 'TOOL-OUTPUT' }] } },
    { type: 'custom-title', customTitle: 'Tên phiên Claude' },
  ]) + '{"type":"user","half-writ');

  const rollout = (id, source, text) => jsonl([
    { type: 'session_meta', payload: { id, cwd: repo, source } },
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ text: 'DEV' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: '<environment_context>ENV' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ text: 'codex trả lời' }] } },
  ]);
  const cx = path.join(home, '.codex/sessions/2026/12/24/rollout-2026-12-24T10-00-00-');
  put(`${cx}${ids.codex}.jsonl`, rollout(ids.codex, 'exec', 'chào Codex'));
  put(`${cx}${ids.codexZst}.jsonl.zst`, zlib.zstdCompressSync(rollout(ids.codexZst, 'exec', 'phiên nén')));
  put(`${cx}${ids.codexSub}.jsonl`, rollout(ids.codexSub, { subagent: 'review' }, 'INTERNAL'));
  put(`${cx}${ids.codexSubZst}.jsonl.zst`, zlib.zstdCompressSync(rollout(ids.codexSubZst, { subagent: 'review' }, 'INTERNAL')));
  put(path.join(home, '.codex/session_index.jsonl'), jsonl([{ id: ids.codex, thread_name: 'Tên phiên Codex' }]));

  const ag = path.join(home, '.gemini/antigravity');
  put(path.join(ag, 'brain', ids.ag, '.system_generated/logs/transcript_full.jsonl'), jsonl([
    { type: 'USER_INPUT', content: '<USER_REQUEST>\nchào Antigravity\n</USER_REQUEST>\n<ADDITIONAL_METADATA>METADATA</ADDITIONAL_METADATA>' },
    { type: 'PLANNER_RESPONSE', content: 'ag trả lời', thinking: 'THOUGHT' },
    { type: 'RUN_COMMAND', content: 'TOOL-OUTPUT' },
  ]));
  const db = new DatabaseSync(path.join(ag, 'conversation_summaries.db'));
  db.exec('pragma journal_mode=wal; create table conversation_summaries (conversation_id text, title text, preview text, workspace_uris text, last_modified_time text)');
  const uri = `file:///${repo.replaceAll('\\', '/').replace(':', '%3A')}`;
  const ins = db.prepare('insert into conversation_summaries values (?,?,?,?,?)');
  ins.run(ids.ag, 'Tên phiên AG', '', JSON.stringify([uri]), '2026-12-24 01:02:03.1234567+00:00');
  ins.run(ids.agNoText, '', 'mất transcript', JSON.stringify([uri]), '2026-05-01 01:02:03.1234567+00:00');
  db.close();

  const env = { ...process.env, AGENT_CONNECTOR_USER_HOME: home, AGENT_CONNECTOR_HOME: data };
  return { root, home, data, repo, env, cleanup: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

/** Minimal MCP client. */
export function client(world, agent, cwd = world.repo) {
  const p = spawn(process.execPath, [SERVER, '--agent', agent], { env: world.env, cwd, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  const other = [];
  let n = 0;
  readline.createInterface({ input: p.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } else other.push(m);
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++n;
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 20000);
    waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
    p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const call = async (name, args = {}) => {
    const { result } = await rpc('tools/call', { name, arguments: args });
    return { text: result.content[0].text, isError: !!result.isError };
  };
  return { rpc, call, other, raw: (s) => p.stdin.write(s), process: p, close: () => new Promise((r) => { p.on('exit', r); p.stdin.end(); }) };
}

/** Every file below dir with its size and time, to prove nothing was touched. */
export function snapshot(dir) {
  return fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => {
    const s = fs.statSync(path.join(dir, f));
    return s.isFile() ? `${f}|${s.size}|${s.mtimeMs}` : f;
  });
}
