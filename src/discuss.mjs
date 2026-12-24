#!/usr/bin/env node
import fs from 'node:fs';
import { start, ask, status, stop, stopAll } from './runs.mjs';
import { policy, quote, usd } from './model-policy.mjs';

const [action, ...args] = process.argv.slice(2);
const cwd = process.cwd();
const print = data => console.log(JSON.stringify(data));

async function main() {
  if (process.env.AGENT_CONNECTOR_CHILD_RUN) throw new Error('Nested discussion commands are disabled.');
  switch (action) {
    case 'preview': {
      const [job, agent, budget] = args;
      const settings = policy(job, budget);
      const selection = quote({ ...settings, calls: [] }, agent);
      const quota = settings.limit === null;
      return print({ job, agent, model: selection.model, limit_usd: usd(settings.limit),
        allowance_usd: quota ? null : usd(selection.reserve), max_calls: quota ? 1 : 6 });
    }
    case 'start': {
      const [lead, job, budget] = args;
      start(cwd, lead, job, budget);
      break;
    }
    case 'ask': {
      const [lead, id, agent, model] = args;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      process.on('SIGINT', cancel);
      process.on('SIGTERM', cancel);
      try {
        const answer = await ask(cwd, lead, id, agent, fs.readFileSync(0, 'utf8'), { signal: controller.signal, model });
        console.log(answer);
      } finally {
        process.off('SIGINT', cancel);
        process.off('SIGTERM', cancel);
        try { console.error(JSON.stringify(status(cwd))); } catch { /* preserve the original error */ }
      }
      return;
    }
    case 'status': break;
    case 'stop': stop(cwd, args[0]); break;
    case 'stop-all': stopAll(); console.log('Stop requested for all discussions.'); return;
    default: throw new Error('Usage: discuss.mjs preview JOB AGENT [USD|quota] | start LEAD JOB [USD|quota] | ask LEAD RUN_ID AGENT < question.txt | status | stop RUN_ID | stop-all');
  }
  print(status(cwd));
}
try { await main(); } catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
