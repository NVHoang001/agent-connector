// Shared state that several processes change at once. A ledger is a folder of numbered files; the
// highest number is the current state. A change writes the next number, and creating that file
// fails when another process got there first, so exactly one of two racing changes wins and the
// other one is decided again on the new state.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { UserError, listDir } from './common.mjs';

const VERSION = /^\d{8}\.json$/;
const fileOf = (dir, n) => path.join(dir, `${String(n).padStart(8, '0')}.json`);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const versions = (dir) => listDir(dir).map((d) => d.name).filter((f) => VERSION.test(f)).map((f) => parseInt(f, 10)).sort((a, b) => a - b);

function readVersion(dir, n) {
  const text = fs.readFileSync(fileOf(dir, n), 'utf8');
  try { return JSON.parse(text); } catch { throw new UserError(`damaged file, ask the user to look at it: ${fileOf(dir, n)}`); }
}

/** Current state, or null when nothing was written yet. */
export function read(dir) {
  return current(dir).state;
}

function current(dir) {
  const n = versions(dir).at(-1) || 0;
  return { n, state: n ? readVersion(dir, n) : null };
}

/** change(state) returns the new state, or undefined to leave it as it is. It may run several times. */
export function update(dir, change) {
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 200; i++) {
    const { n, state } = current(dir);
    const next = change(state);
    if (next === undefined) return state;
    if (createOnce(fileOf(dir, n + 1), JSON.stringify(next, null, 2))) return next;
    pause(Math.random() * 10);
  }
  throw new UserError('too many agents are changing this at once; try again');
}

/** Creates a complete file, or returns false when it already exists. */
function createOnce(file, text) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, { flush: true });
  try {
    for (let i = 0; ; i++) {
      try { fs.linkSync(tmp, file); return true; } catch (e) {
        if (e.code === 'EEXIST') return false;
        if (i >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
        pause(10);
      }
    }
  } finally {
    // The change is already decided, so a leftover temporary file must not turn it into an error.
    try { fs.rmSync(tmp, { force: true, maxRetries: 5 }); } catch { /* another process has it open */ }
  }
}

/** Deletes versions replaced more than a day ago; a younger one could still be in use by a slow process. */
export function prune(dir) {
  const all = versions(dir);
  for (const [i, n] of all.slice(0, -1).entries()) {
    try {
      if (Date.now() - fs.statSync(fileOf(dir, all[i + 1])).mtimeMs < 86400000) return;
      fs.rmSync(fileOf(dir, n), { force: true });
    } catch { return; } // another process is pruning too
  }
}
