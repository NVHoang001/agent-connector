import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const AGENTS = ['claude', 'codex', 'antigravity'];

// Home of the three tools (read only) and home of the connector's own data (read/write).
export const userHome = () => process.env.AGENT_CONNECTOR_USER_HOME || os.homedir();
export const dataHome = () => process.env.AGENT_CONNECTOR_HOME || path.join(os.homedir(), '.agent-connector');

/** An error whose text is meant for the calling agent. */
export class UserError extends Error {}

export function checkAgent(name, field = 'agent') {
  if (!AGENTS.includes(name)) throw new UserError(`${field} must be one of: ${AGENTS.join(', ')}`);
  return name;
}

/** Absolute path with native separators. Accepts D:\x, d:/x and file:///d%3A/x. */
export function cleanPath(p) {
  if (!p) return null;
  let s = String(p).trim();
  if (/^file:/i.test(s)) {
    try { s = fileURLToPath(s); } catch { return null; }
  }
  if (!path.isAbsolute(s)) throw new UserError(`project must be an absolute path, got: ${s}`);
  s = path.resolve(s);
  if (process.platform === 'win32') s = s.replace(/^[a-z]:/, (d) => d.toUpperCase());
  return s;
}

const key = (p) => (process.platform === 'win32' ? p.toLowerCase() : p).replace(/[\\/]+$/, '');

export const samePath = (a, b) => key(a) === key(b);

/** True when child is parent or lies inside it. */
export function isInside(child, parent) {
  const c = key(child);
  const p = key(parent);
  return c === p || c.startsWith(p + path.sep);
}

export const newId = () =>
  `${new Date().toISOString().replace(/[-:.TZ]/g, '')}-${randomBytes(4).toString('hex')}`;

/** Write a file so that readers see either nothing or the whole content. */
export function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let i = 0; ; i++) {
    try { return fs.renameSync(tmp, file); } catch (e) {
      // Windows refuses the rename while another process has the target open.
      if (i >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) { fs.rmSync(tmp, { force: true }); throw e; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}
