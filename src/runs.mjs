import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { checkAgent, dataHome, listDir, newId, realPath, samePath, UserError } from './common.mjs';
import { read, update, prune } from './ledger.mjs';
import { coordinatorOf, repoOf } from './workspace.mjs';
import { policy, quote, report, decode, usd } from './model-policy.mjs';

const MAX_CALLS = 6;
const MAX_ACTIVE = 2;
const DURATION = 15 * 60_000;
const MAX_OUTPUT = 128 * 1024;
const hash = text => createHash('sha256').update(text.trim().replace(/\s+/g, ' ')).digest('hex');
const home = () => path.join(dataHome(), 'runs');
const directory = repo => path.join(home(), createHash('sha256').update(process.platform === 'win32' ? repo.toLowerCase() : repo).digest('hex'));
const active = r => r.calls.filter(c => c.status === 'running');
const fail = message => { throw new UserError(message); };

function context(cwd, lead) {
  if (process.env.AGENT_CONNECTOR_CHILD_RUN) fail('An agent child cannot start or extend a discussion.');
  checkAgent(lead);
  const repo = repoOf(realPath(cwd));
  const owner = coordinatorOf(repo);
  if (owner && owner !== lead) fail('Only ' + owner + ' coordinates this repo.');
  return { repo, dir: directory(repo) };
}

export function start(cwd, lead, mode = 'test', budget) {
  const settings = policy(mode, budget);
  const { repo, dir } = context(cwd, lead);
  const id = newId();
  const run = update(dir, old => {
    const now = Date.now();
    if (old && !old.stop && old.deadline > now && old.calls.length < MAX_CALLS) fail('Run already open: ' + old.id);
    if (old && active(old).length && old.deadline > now) fail('Wait for the previous children to exit.');
    return { repo, lead, id, ...settings, deadline: now + DURATION, stop: null, calls: [] };
  });
  prune(dir);
  return run;
}

export function status(cwd) {
  const r = read(directory(repoOf(realPath(cwd))));
  if (!r) fail('No discussion for this repo.');
  return { id: r.id, lead: r.lead, mode: r.mode, repo: r.repo, deadline: new Date(r.deadline).toISOString(),
    used: r.calls.length, active: active(r).length,
    stop: r.stop || (Date.now() >= r.deadline ? 'expired' : r.calls.length >= MAX_CALLS ? 'limit reached' : null),
    budget: report(r),
    calls: r.calls.map(({ agent, model, status, cost, reserve, input_tokens, output_tokens }) =>
      ({ agent, model, status, estimated_usd: usd(cost), allowance_usd: r.limit === null ? null : usd(reserve), input_tokens, output_tokens })) };
}

function stopDir(dir, id) {
  return update(dir, r => {
    if (id && r?.id !== id) fail('Unknown run.');
    if (r && !r.stop) return { ...r, stop: 'cancelled' };
  });
}

export function stop(cwd, id) {
  if (!id) fail('Expected run id.');
  stopDir(directory(repoOf(realPath(cwd))), id);
}

export function stopAll() {
  const errors = [];
  for (const d of listDir(home())) {
    if (d.isDirectory() && /^[a-f0-9]{64}$/.test(d.name)) {
      try { stopDir(path.join(home(), d.name)); } catch (e) { errors.push(e.message); }
    }
  }
  if (errors.length) fail(errors.join('\n'));
}

// Use native binaries, never interpolate the prompt into a shell command.
export function command(agent, prompt, model, reserve) {
  const win = process.platform === 'win32';
  const modules = path.join(process.env.APPDATA || '', 'npm', 'node_modules');
  if (agent === 'claude') return {
    file: win ? path.join(modules, '@anthropic-ai', 'claude-code', 'bin', 'claude.exe') : 'claude',
    format: 'claude',
    args: ['-p', '--model', model, '--max-budget-usd', String(usd(reserve)), '--output-format', 'json', '--safe-mode', '--strict-mcp-config',
      '--no-chrome', '--no-session-persistence', '--disable-slash-commands', '--tools='],
  };
  if (agent === 'codex') return {
    format: 'codex', file: win ? process.execPath : 'codex',
    args: [...(win ? [path.join(modules, '@openai', 'codex', 'bin', 'codex.js')] : []),
      'exec', '--json', '--model', model, '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '-'],
  };
  return { file: win ? path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : 'agy',
    args: ['--model', model, '--no-server', '--sandbox', '--mode', 'plan', '--disable-slash-commands', '-p', prompt], noStdin: true };
}

function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const result = spawnSync(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    if (result.status !== 0) child.kill();
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
  }
}

function execute(spec, cwd, run, prompt, cancelled, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted || cancelled()) fail('Run stopped before launch.');
    const child = spawn(spec.file, spec.args, {
      cwd, windowsHide: true, detached: process.platform !== 'win32',
      env: { ...process.env, AGENT_CONNECTOR_CHILD_RUN: run.id },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let reason;
    const chunks = [];
    let size = 0;
    function abort(message) {
      if (reason) return;
      reason = message;
      terminate(child);
    }
    const interrupt = () => abort('interrupted');
    signal?.addEventListener('abort', interrupt, { once: true });
    const timer = setTimeout(() => abort('expired'), Math.max(1, run.deadline - Date.now()));
    const poll = setInterval(() => {
      try { if (cancelled()) abort('cancelled'); } catch { abort('cannot verify run'); }
    }, 500);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', buf => {
      size += buf.length;
      if (size > MAX_OUTPUT) abort('output limit reached');
      else if (stream === child.stdout) chunks.push(buf);
    });
    child.on('error', e => { reason ??= e; });
    child.stdin.on('error', () => {}); // a CLI may exit before reading stdin
    child.stdin.end(spec.noStdin ? undefined : prompt);
    child.once('close', code => {
      clearInterval(poll);
      clearTimeout(timer);
      signal?.removeEventListener('abort', interrupt);
      const answer = Buffer.concat(chunks).toString('utf8').trim();
      if (reason instanceof Error) reject(reason);
      else if (reason || !answer || (code !== 0 && !spec.format)) reject(new UserError(reason || 'Agent failed or returned no answer (exit ' + code + ').'));
      else resolve({ raw: answer, code });
    });
  });
}

// Each ask requires a separate lead decision. Never interpret a model reply as a command.
export async function ask(cwd, lead, id, agent, question, { launch = command, signal, model } = {}) {
  const { repo, dir } = context(cwd, lead);
  checkAgent(agent);
  if (agent === lead) fail('Lead cannot call itself.');
  if (!id || !question?.trim() || question.length > 12000 || question.includes('\0')) fail('Expected run id and 1–12000 characters.');
  const input = hash(question);
  const token = newId();
  const run = update(dir, r => {
    if (!r || r.id !== id || r.lead !== lead || !samePath(r.repo, repo)) fail('Unknown run or wrong lead.');
    if (r.stop || Date.now() >= r.deadline) fail('Run stopped or expired.');
    if (r.calls.length >= MAX_CALLS) fail('Call limit reached.');
    if (active(r).length >= MAX_ACTIVE) fail('Two agents already running.');
    const previous = r.calls.findLast(c => c.agent === agent && c.input === input);
    if (previous && previous.status !== 'retryable') fail('Duplicate question. Summarize instead.');
    const allocation = quote(r, agent, model);
    return { ...r, calls: [...r.calls, { token, agent, ...allocation, input, status: 'running' }] };
  });
  const cancelled = () => {
    const now = read(dir);
    return now?.id !== id || now.stop || Date.now() >= run.deadline;
  };
  const call = run.calls.at(-1);
  let answer, usage = {}, transient = false;
  try {
    const prompt = 'Give one advisory answer using the supplied context. No tools, edits, delegation or messages. Follow the repo verification rules.\n' + question;
    const spec = launch(agent, prompt, call.model, call.reserve);
    const { raw, code } = await execute(spec, cwd, run, prompt, cancelled, signal);
    if (spec.format) {
      const decoded = decode(agent, call.model, raw);
      const { answer: result, ...measured } = decoded;
      usage = measured;
      if (code !== 0 || !result) fail('Agent failed or returned an unexpected model.');
      answer = result;
    } else answer = raw;
  } catch (e) {
    // Only retry a known temporary failure to spawn, never a possibly billable model call.
    transient = e.code === 'EAGAIN' && !run.calls.some(c => c.status === 'retryable');
    if (transient) usage.cost = 0;
    throw e;
  } finally {
    const output = answer && hash(answer);
    const final = update(dir, r => {
      if (r?.id !== id) fail('Run replaced.');
      const repeated = output && r.calls.some(c => c.agent === agent && c.output === output);
      const retryable = transient && !r.calls.some(c => c.status === 'retryable');
      const result = answer ? 'finished' : retryable ? 'retryable' : 'failed';
      const calls = r.calls.map(c => c.token === token ? { ...c, ...usage, output, status: result } : c);
      const stop = r.stop || (Date.now() >= r.deadline ? 'expired' : usage.cost > call.reserve ? 'allowance exceeded'
        : result === 'failed' ? 'agent failed' : repeated ? 'repeated answer' : r.limit === null ? 'quota used' : null);
      return { ...r, stop, calls };
    });
    if (answer && final.stop && !['repeated answer', 'quota used', 'allowance exceeded'].includes(final.stop)) fail('Run stopped: ' + final.stop);
  }
  return answer;
}
