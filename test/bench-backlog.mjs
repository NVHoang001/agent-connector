// Synthetic backlog. Build files directly so setup time excludes thousands of disk flushes.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { makeWorld } from './helpers.mjs';
import { listTasks } from '../src/tasks.mjs';
import { pending } from '../src/mailbox.mjs';

const w = makeWorld();
process.env.AGENT_CONNECTOR_HOME = w.data;
process.env.AGENT_CONNECTOR_USER_HOME = w.home;
const inbox = path.join(w.data, 'messages', 'codex');
const read = path.join(w.data, 'read', 'codex');
function median(fn, expected) {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    assert.equal(fn().length, expected);
    samples.push(Math.round(performance.now() - start));
  }
  return samples.sort((a,b) => a-b)[2];
}
try {
  fs.mkdirSync(inbox, { recursive:true });
  fs.mkdirSync(read, { recursive:true });
  for (let i = 0; i < 1000; i++) {
    const id = '20261224000000000-' + i.toString(16).padStart(8,'0');
    const task = path.join(w.data, 'tasks', id);
    fs.mkdirSync(task, { recursive:true });
    const row = { id, project:w.repo, updated_at:new Date().toISOString(), status:i < 990 ? 'done' : 'doing', history:[], details:'x'.repeat(2000) };
    fs.writeFileSync(path.join(task,'00000001.json'), JSON.stringify(row));
    fs.writeFileSync(path.join(inbox, id + '.json'), JSON.stringify({ id, project:w.repo, from:'claude', to:'codex', body:'x'.repeat(1000) }));
    if (i < 990) fs.writeFileSync(path.join(read,id), '');
  }
  const start = performance.now();
  assert.equal(listTasks({ project:w.repo }).tasks.length, 10);
  console.log({ cold_tasks_ms: Math.round(performance.now() - start),
    tasks_1000_open_10_ms: median(() => listTasks({ project:w.repo }).tasks, 10),
    messages_1000_unread_10_ms: median(() => pending('codex',{project:w.repo}), 10),
    messages_1000_all_ms: median(() => pending('codex',{project:w.repo,include_read:true}), 1000) });
} finally { w.cleanup(); }
