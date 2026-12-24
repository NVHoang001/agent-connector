#!/usr/bin/env node
import fs from 'node:fs';
import { start, ask, status, stop, stopAll } from './runs.mjs';

const [action, lead, id, agent, model] = process.argv.slice(2);
const cwd = process.cwd();
try {
  if (process.env.AGENT_CONNECTOR_CHILD_RUN) throw new Error('Nested discussion commands are disabled.');
  switch (action) {
    case 'start': start(cwd, lead, id); break; // third argument selects the mode
    case 'ask': {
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
      }
      break;
    }
    case 'status': break;
    case 'stop': stop(cwd, lead); break; // first argument is the run id
    case 'stop-all': stopAll(); console.log('Stop requested for all discussions.'); process.exit(0);
    default: throw new Error('Usage: discuss.mjs start LEAD [test|plan] | ask LEAD RUN_ID AGENT [MODEL] < question.txt | status | stop RUN_ID | stop-all');
  }
  const report = JSON.stringify(status(cwd));
  if (action === 'ask') console.error(report);
  else console.log(report);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
