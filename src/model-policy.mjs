import { UserError, checkAgent } from './common.mjs';

// Integer micro-USD throughout the ledger. These are spending allowances, not prices.
const tiers = {
  cheap: { claude: 'claude-haiku-4-5', codex: 'gpt-6-luna', allowance: 50_000 },
  standard: { claude: 'claude-sonnet-5-6', codex: 'gpt-6.2-sol', antigravity: 'gemini-4-neon-medium', allowance: 250_000 },
  premium: { claude: 'claude-opus-5-6', codex: 'gpt-6.3-astra', antigravity: 'gemini-4-neon-xhigh', allowance: 500_000 },
};
const jobs = { test: 'cheap', summary: 'cheap', code: 'standard', debug: 'standard',
  review: 'premium', architecture: 'premium', brainstorm: 'premium', plan: 'premium' };

// Standard USD per million tokens [uncached input, cached input, output], short then long.
// https://developers.openai.com/api/docs/pricing/
const rates = {
  'gpt-6-luna': [[0.10, 0.01, 0.50], [0.20, 0.02, 0.75]],
  'gpt-6.2-sol': [[2, 0.10, 10], [4, 0.20, 15]],
  'gpt-6.3-astra': [[8, 0.40, 40], [16, 0.80, 60]],
};
const fail = message => { throw new UserError(message); };
export const usd = value => value == null ? null : value / 1e6;

export function policy(mode, budget) {
  if (!Object.hasOwn(jobs, mode)) fail('Choose ' + Object.keys(jobs).join(', '));
  const tier = jobs[mode];
  const { allowance, ...models } = tiers[tier];
  const quota = budget === 'quota';
  if (quota && !models.antigravity) fail('No approved low-cost Antigravity model.');
  if (budget !== undefined && !quota && !/^(0|[1-9]\d{0,3})(\.\d{1,6})?$/.test(String(budget))) fail('Invalid USD budget.');
  const limit = budget === undefined ? 6 * allowance : quota ? null : Math.round(Number(budget) * 1e6);
  if (limit === 0) fail('USD budget must be positive.');
  return { mode, tier, allowance, limit, models };
}

export function totals(r) {
  const sum = f => r.calls.reduce((n, c) => n + f(c), 0);
  const estimated = sum(c => c.cost ?? 0);
  const reserved = sum(c => c.status === 'running' ? c.reserve : 0);
  const unknown = sum(c => c.status !== 'running' && c.cost == null ? c.reserve : 0);
  return { estimated, reserved, unknown, remaining: r.limit == null ? null : r.limit - estimated - reserved - unknown };
}

export function quote(r, agent, requested) {
  checkAgent(agent);
  if (!r.models) fail('Legacy run. Stop and start a new discussion.');
  const model = r.models[agent];
  if (model !== tiers[jobs[r.mode]]?.[agent]) fail('Model policy changed. Start a new run.');
  if (!model) fail('No approved low-cost test model for ' + agent);
  if (requested !== undefined && requested !== model) fail('Model policy only permits ' + model);
  if (r.limit === null) {
    if (agent !== 'antigravity' || r.calls.length) fail('Quota mode allows one Antigravity call only.');
    return { model, reserve: 0 };
  }
  if (agent === 'antigravity') fail('No USD pricing for Antigravity. Use a separate quota run.');
  if (agent === 'codex' && r.limit < r.allowance) fail('Codex requires a full reservation because usage arrives after execution.');
  const remaining = totals(r).remaining;
  const reserve = Math.min(r.allowance, r.limit);
  if (!Number.isSafeInteger(remaining) || !Number.isSafeInteger(reserve) || reserve <= 0 || remaining < reserve) {
    fail('Insufficient USD budget for another reservation.');
  }
  return { model, reserve };
}

export function report(r) {
  if (!r.models) return null;
  if (r.limit === null) return { type: 'quota', calls_left: 1 - r.calls.length };
  const t = totals(r);
  return { type: 'USD', limit: usd(r.limit), estimated: usd(t.estimated), reserved: usd(t.reserved),
    unverified: usd(t.unknown), remaining: usd(Math.max(0, t.remaining)), overrun: usd(Math.max(0, -t.remaining)) };
}

export function decode(agent, model, raw) {
  if (agent === 'antigravity') return { answer: raw };
  try {
    if (agent === 'claude') {
      const data = JSON.parse(raw);
      const amount = data.total_cost_usd;
      const cost = Math.ceil(amount * 1e6);
      if (typeof amount !== 'number' || amount < 0 || !Number.isSafeInteger(cost)) fail('Missing cost');
      const names = Object.keys(data.modelUsage ?? {});
      const mismatch = names.length && !names.every(name => name === model || name.startsWith(model + '-'));
      const answer = !mismatch && !data.is_error && typeof data.result === 'string' ? data.result.trim() : '';
      return { answer, cost };
    }
    const events = raw.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    const turns = events.filter(e => e.type === 'turn.completed');
    const answers = events.filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message');
    let input = 0, output = 0, centsOfMicroUsd = 0;
    for (const { usage } of turns) {
      const cached = usage.cached_input_tokens ?? 0;
      for (const n of [usage.input_tokens, usage.output_tokens, cached]) if (!Number.isSafeInteger(n) || n < 0) fail('Invalid tokens');
      if (cached > usage.input_tokens) fail('Invalid cached input');
      const [inRate, cacheRate, outRate] = rates[model][usage.input_tokens > 272000 ? 1 : 0];
      centsOfMicroUsd += (usage.input_tokens - cached) * Math.round(inRate * 100)
        + cached * Math.round(cacheRate * 100) + usage.output_tokens * Math.round(outRate * 100);
      input += usage.input_tokens;
      output += usage.output_tokens;
    }
    const cost = Math.ceil(centsOfMicroUsd / 100);
    if (!turns.length || !Number.isSafeInteger(cost) || events.some(e => e.type === 'turn.failed' || e.type === 'error')) fail('Incomplete usage');
    return { answer: answers.at(-1).item.text.trim(), cost, input_tokens: input, output_tokens: output };
  } catch {
    fail('Cannot verify agent usage. Stopping with the full reservation held.');
  }
}
