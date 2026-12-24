// Optional benchmark. Each measurement uses a fresh reader and synthetic data only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { makeWorld } from './helpers.mjs';

const w = makeWorld();
const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const root = path.join(w.home, '.codex', 'sessions');
const reader = new URL('../src/sessions.mjs', import.meta.url).href;
const body = JSON.stringify({ type: 'tool', data: 'x'.repeat(8192 - 26) });
const block = Buffer.from((body + '\n').repeat(128));
const message = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{text:'done'}] } });
function* generate(size) {
  yield JSON.stringify({ type:'session_meta', payload:{source:'exec', cwd:w.repo} }) + '\n';
  for (let i = 0; i < size; ++i) yield block;
  yield message;
}

try {
  for (const size of [100, 500]) {
    for (const zipped of [false, true]) {
      const file = path.join(root, 'rollout-benchmark-' + id + '.jsonl' + (zipped ? '.zst' : ''));
      const stages = zipped ? [zlib.createZstdCompress()] : [];
      await pipeline(generate(size), ...stages, fs.createWriteStream(file));
      const raw = execFileSync(process.execPath, ['--max-old-space-size=64', '--input-type=module', '-e', `
        import { readSession, listSessions } from '${reader}';
        const rss = process.resourceUsage().maxRSS, time = performance.now();
        const page = await readSession({ agent:'codex', id:'${id}', max_chars:500 });
        const ms = Math.round(performance.now()-time);
        const listed = listSessions({agent:'codex'}).sessions.some(s => s.id === '${id}');
        console.log(JSON.stringify({ ms, listed, extraPeakMiB:(process.resourceUsage().maxRSS-rss)/1024,
          text:page.messages[0].text, total:page.total }));
      `], { cwd:w.repo, env:w.env, encoding:'utf8', windowsHide:true });
      const result = JSON.parse(raw);
      assert.equal(result.text, 'done');
      assert.equal(result.total, 1);
      assert.equal(result.listed, true);
      console.log(JSON.stringify({ format:path.extname(file), MiB:Math.round(size * block.length / 2**20), ...result }));
      fs.unlinkSync(file);
    }
  }
} finally { w.cleanup(); }
