// Read-only access to the session files of the three tools.
// Only user and assistant text leaves this module: thinking, tool results and
// internal records (some hold credentials) are dropped here.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { AGENTS, UserError, answerSize, checkAgent, cleanPath, dataHome, isInside, listDir, pieceEnd, readJson, userHome, writeAtomic } from './common.mjs';

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HEAD = 256 * 1024;
const TAIL = 64 * 1024;
const READ_SIZE = 64 * 1024;

const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };
const mtime = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
const safePath = (p) => { try { return cleanPath(p); } catch { return null; } };
const oneLine = (s, n = 100) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** Parsed records near the start and the end of a file, without loading all of it.
 *  Opens the file once: Windows can take a second to open a file that just changed. */
function edges(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const part = (len, pos) => {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, pos);
      return new StringDecoder('utf8').write(buf).split('\n');
    };
    const head = part(Math.min(HEAD, size), 0);
    const tail = size > TAIL ? part(TAIL, size - TAIL).slice(1) : head;
    if (size > HEAD) head.pop();
    const recs = (lines) => lines.map(parse).filter(Boolean);
    return { head: recs(head), tail: recs(tail) };
  } finally { fs.closeSync(fd); }
}

function* chunks(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(READ_SIZE);
    let remaining = fs.fstatSync(fd).size;
    while (remaining > 0) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, remaining), null);
      if (!n) break;
      remaining -= n;
      yield buf.subarray(0, n);
    }
  } finally { fs.closeSync(fd); }
}

/** Drop each record as soon as its adapter has seen it, including large tool results. */
function recordReader(accept) {
  const decoder = new StringDecoder('utf8');
  let partial = '';
  return chunk => {
    const text = chunk ? decoder.write(chunk) : decoder.end() + '\n';
    let start = 0;
    for (let end; (end = text.indexOf('\n', start)) !== -1; start = end + 1) {
      const obj = parse(partial + text.slice(start, end));
      partial = '';
      if (obj) accept(obj);
    }
    partial += text.slice(start);
  };
}

function records(file, accept) {
  const feed = recordReader(accept);
  for (const chunk of chunks(file)) feed(chunk);
  feed();
}

// ---------------------------------------------------------------- Claude Code

function claudeText(o) {
  if (o.isMeta || o.isSidechain || (o.type !== 'user' && o.type !== 'assistant')) return null;
  const c = o.message?.content;
  let text = typeof c === 'string' ? c
    : Array.isArray(c) ? c.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : '';
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  return text ? { role: o.type, at: o.timestamp, text } : null;
}

const claude = {
  files(project) {
    const root = path.join(userHome(), '.claude', 'projects');
    // Claude names each folder after the project path, with every other character as "-".
    const prefix = project ? project.replace(/[^a-z0-9]/gi, '-').slice(0, 150).toLowerCase() : '';
    return listDir(root).filter((d) => d.isDirectory() && d.name.toLowerCase().startsWith(prefix)).flatMap((d) =>
      listDir(path.join(root, d.name))
        .filter((f) => f.isFile() && f.name.endsWith('.jsonl') && ID.test(f.name.slice(0, -6)))
        .map((f) => ({ id: f.name.slice(0, -6), file: path.join(root, d.name, f.name) })));
  },
  describe({ file }) {
    const { head, tail } = edges(file);
    const last = (list, f) => list.reduce((v, o) => f(o) || v, null);
    const cwd = last(tail, (o) => o.relocatedCwd) || head.find((o) => o.cwd)?.cwd || last(tail, (o) => o.cwd);
    const first = head.map(claudeText).find((m) => m?.role === 'user');
    if (!first && !tail.some(claudeText)) return null; // opened but never used
    const named = (o) => o.customTitle || o.aiTitle;
    return { project: cwd, title: last(tail, named) || last(head, named) || first?.text };
  },
  messages: ({ file }, accept) => records(file, o => accept(claudeText(o))),
};

// ---------------------------------------------------------------------- Codex

const CODEX_INJECTED = /^\s*(# AGENTS\.md instructions|<(environment_context|user_instructions|INSTRUCTIONS|permissions|turn_aborted|skill|subagent_notification)\b)/;

const publicCodex = meta => !!meta && (meta.source === null || typeof meta.source !== 'object');

function codexText(o) {
  const p = o.payload;
  if (o.type !== 'response_item' || p?.type !== 'message' || (p.role !== 'user' && p.role !== 'assistant')) return null;
  const text = (p.content || []).map((x) => x.text).filter((t) => t && !CODEX_INJECTED.test(t)).join('\n').trim();
  return text ? { role: p.role, at: o.timestamp, text } : null;
}

const codex = {
  files() {
    const root = path.join(userHome(), '.codex', 'sessions');
    if (!fs.existsSync(root)) return [];
    const byId = new Map();
    for (const rel of fs.readdirSync(root, { recursive: true })) {
      const m = /rollout-.*-([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl(\.zst)?$/i.exec(rel);
      // While Codex compresses a session both forms exist; prefer the plain one.
      if (m && !(m[2] && byId.has(m[1]))) byId.set(m[1], { id: m[1], file: path.join(root, rel) });
    }
    return [...byId.values()];
  },
  describe({ file }) {
    let recs, at;
    if (file.endsWith('.zst')) {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(65536);
      let out;
      try {
        // Even a short compressed prefix can expand to hundreds of MiB.
        let n = fs.readSync(fd, buf);
        let low = 0, high = n + 1;
        while (high - low > 1) {
          try {
            out = zlib.zstdDecompressSync(buf.subarray(0, n), {
              finishFlush: zlib.constants.ZSTD_e_continue, maxOutputLength: 4 * HEAD,
            });
            if (out.length >= HEAD || n === high - 1) break;
            low = n;
          } catch (e) {
            if (e.code !== 'ERR_BUFFER_TOO_LARGE') throw e;
            high = n;
          }
          n = Math.floor((low + high) / 2);
        }
      } finally { fs.closeSync(fd); }
      if (!out) return null;
      recs = out.toString('utf8').split('\n').map(parse).filter(Boolean);
    } else {
      const { head, tail } = edges(file);
      recs = head;
      // Codex appends without moving the file's mtime, so the last record tells when it was active.
      at = tail.reduce((v, o) => Date.parse(o.timestamp) || v, undefined);
    }
    const meta = recs.find((o) => o.type === 'session_meta')?.payload;
    // Sub-agents (such as the approval reviewer) are Codex internals, not the user's sessions.
    if (!publicCodex(meta)) return null;
    return { project: meta.cwd, title: recs.map(codexText).find((m) => m?.role === 'user')?.text, at };
  },
  title(f, d) { return this.titles().get(f.id) || d.title; },
  titles() {
    const file = path.join(userHome(), '.codex', 'session_index.jsonl');
    const at = mtime(file);
    if (this.cache?.at !== at) {
      const map = new Map();
      if (at) records(file, o => map.set(o.id, o.thread_name));
      this.cache = { at, map };
    }
    return this.cache.map;
  },
  async messages({ file }, accept) {
    let visible = false;
    const consume = o => {
      if (o.type === 'session_meta') {
        if (!publicCodex(o.payload)) throw new UserError('No readable Codex session found.');
        visible = true;
      }
      if (visible) accept(codexText(o));
    };
    if (file.endsWith('.zst')) {
      const feed = recordReader(consume);
      await pipeline(fs.createReadStream(file), zlib.createZstdDecompress({ chunkSize: READ_SIZE }), async stream => {
        for await (const chunk of stream) feed(chunk);
        feed();
      });
    } else records(file, consume);
    if (!visible) throw new UserError('No readable Codex session found.');
  },
};

// ---------------------------------------------------------------- Antigravity

function antigravityText(o) {
  if (typeof o.content !== 'string') return null;
  if (o.type === 'USER_INPUT') {
    const m = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(o.content);
    const text = (m ? m[1] : o.content.replace(/<ADDITIONAL_METADATA>[\s\S]*/, '')).trim();
    return text ? { role: 'user', at: o.created_at, text } : null;
  }
  if (o.type === 'PLANNER_RESPONSE' && o.content.trim()) return { role: 'assistant', at: o.created_at, text: o.content.trim() };
  return null;
}

const AG_HOMES = ['antigravity', 'antigravity-cli'];

const antigravity = {
  files() {
    const byId = new Map();
    for (const home of AG_HOMES) {
      const root = path.join(userHome(), '.gemini', home);
      const index = this.index(root);
      const ids = new Set([...listDir(path.join(root, 'brain')).map((d) => d.name).filter((n) => ID.test(n)), ...index.keys()]);
      for (const id of ids) {
        const logs = path.join(root, 'brain', id, '.system_generated', 'logs');
        const file = ['transcript_full.jsonl', 'transcript.jsonl'].map((n) => path.join(logs, n)).find((f) => fs.existsSync(f));
        const row = index.get(id);
        if (!file && !row) continue;
        const entry = { id, file, row, at: Math.max(file ? mtime(file) : 0, row?.at || 0) };
        const old = byId.get(id);
        if (!old || (!old.file && file)) byId.set(id, entry);
      }
    }
    return [...byId.values()];
  },
  /** Titles and workspaces. Opening the live database, even read-only, makes
   *  SQLite create -shm/-wal files beside it, so a private copy is opened. */
  index(root) {
    const src = path.join(root, 'conversation_summaries.db');
    if (!fs.existsSync(src)) return new Map();
    const stamp = [src, `${src}-wal`].map(mtime).join();
    this.cache ??= new Map();
    const hit = this.cache.get(root);
    if (hit?.stamp === stamp) return hit.map;
    const dir = path.join(dataHome(), 'cache', `${process.pid}-${randomBytes(4).toString('hex')}`);
    fs.mkdirSync(dir, { recursive: true });
    try {
      const copy = path.join(dir, 's.db');
      fs.copyFileSync(src, copy);
      if (fs.existsSync(`${src}-wal`)) fs.copyFileSync(`${src}-wal`, `${copy}-wal`);
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const db = new DatabaseSync(copy);
      let rows;
      try {
        rows = db.prepare('select conversation_id id, title, preview, workspace_uris ws, last_modified_time at from conversation_summaries').all();
      } finally { db.close(); }
      const map = new Map(rows.map((r) => [r.id, {
        title: r.title || r.preview,
        project: parse(r.ws || 'null')?.[0],
        at: Date.parse(String(r.at).replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1')) || 0,
      }]));
      this.cache.set(root, { stamp, map });
      return map;
    } catch (e) {
      // Metadata only: a copy torn by a concurrent write must not hide the transcripts.
      this.warning = `Antigravity index unreadable (${e.message}); titles and projects may be missing`;
      return hit?.map || new Map();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  },
  describe({ file, row }) {
    if (row?.title || !file) return { project: row?.project, title: row?.title };
    return { project: row?.project, title: edges(file).head.map(antigravityText).find((m) => m?.role === 'user')?.text };
  },
  messages({ file }, accept) {
    if (!file) throw new UserError('Antigravity saved no readable transcript for this session; only its title is available.');
    records(file, o => accept(antigravityText(o)));
  },
};

const SOURCES = { claude, codex, antigravity };

// Titles and projects of files that have not changed, kept on disk so that a new
// server does not reopen every session. Losing or corrupting it only costs time.
let described;
const describedFile = () => path.join(dataHome(), 'cache', 'sessions-v3.json');

function describe(name, f) {
  if (name === 'antigravity') return SOURCES[name].describe(f);
  described ??= readJson(describedFile()) || {};
  const hit = described[f.file];
  let d = hit?.size === f.size && hit?.at === f.at ? hit.d : undefined;
  if (d === undefined) {
    d = SOURCES[name].describe(f);
    if (d) d = { project: d.project, title: oneLine(d.title), at: d.at };
    described[f.file] = { size: f.size, at: f.at, d };
    described.changed = true;
  }
  return d && SOURCES[name].title ? { ...d, title: SOURCES[name].title(f, d) } : d;
}

/** When a session was last active, to pick the newest. Compressed files are finished and keep their
 *  file time; Codex compresses after a few days, so few plain files are left to look into. */
function activeAt(name, f) {
  if (name !== 'codex' || f.file.endsWith('.zst')) return f.at;
  described ??= readJson(describedFile()) || {};
  try { return Math.max(f.at, describe(name, f)?.at || 0); } catch { return f.at; }
}

function saveDescribed() {
  if (!described?.changed) return;
  delete described.changed;
  try { writeAtomic(describedFile(), JSON.stringify(described)); } catch { /* next time */ }
}

// ------------------------------------------------------------------ Public API

export function listSessions({ project, agent, limit = 20 } = {}) {
  if (agent) checkAgent(agent);
  const want = project ? cleanPath(project) : null;
  limit = Math.min(Math.max(Math.trunc(limit) || 20, 1), 100);
  const warnings = [];
  const sessions = [];
  for (const name of agent ? [agent] : AGENTS) {
    try {
      SOURCES[name].warning = null;
      const files = SOURCES[name].files(want).map((f) => {
        if (f.at !== undefined) return f;
        const s = fs.statSync(f.file, { throwIfNoEntry: false });
        return { ...f, at: s?.mtimeMs || 0, size: s?.size };
      }).map((f) => ({ ...f, active: activeAt(name, f) })).sort((a, b) => b.active - a.active);
      let found = 0;
      for (const f of files) {
        if (found >= limit) break;
        let d;
        try { d = describe(name, f); } catch { continue; } // file moved or compressed meanwhile
        if (!d) continue;
        const p = d.project ? safePath(d.project) : null;
        if (want && !(p && isInside(p, want))) continue;
        found++;
        sessions.push({
          agent: name, id: f.id, title: oneLine(d.title) || '(untitled)', project: p,
          updated_at: new Date(Math.max(f.active, d.at || 0)).toISOString(), ...(f.file ? {} : { readable: false }),
        });
      }
      if (SOURCES[name].warning) warnings.push(SOURCES[name].warning);
    } catch (e) { warnings.push(`${name}: ${e.message}`); }
  }
  saveDescribed();
  sessions.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return { sessions: sessions.slice(0, limit), warnings };
}

/** max_size: for a client that cuts long answers without saying so, the limit in answerSize. */
export async function readSession({ id, agent, max_chars = 20000, before, max_size = Infinity } = {}) {
  if (!ID.test(id || '')) throw new UserError('id must be a full session id from list_sessions');
  if (agent) checkAgent(agent);
  const budget = Math.min(Math.max(Math.trunc(max_chars) || 20000, 500), 100000);
  for (const name of agent ? [agent] : AGENTS) {
    const entry = SOURCES[name].files().find((f) => f.id.toLowerCase() === id.toLowerCase());
    if (!entry) continue;
    const end = Math.max(0, Math.trunc(before ?? Infinity));
    const sizeOf = (text) => (max_size < Infinity ? answerSize(text) + 60 : 0); // 60: the line above each message
    let picked = [], used = 0, size = 0, total = 0, start = 0;
    await SOURCES[name].messages(entry, m => {
      if (!m) return;
      const index = total++;
      if (index >= end) return;
      // Only the newest contiguous suffix fitting this page can reach the caller.
      let { text } = m;
      const cut = Math.min(budget, max_size < Infinity && sizeOf(text) > max_size ? pieceEnd(text, 0, (piece) => sizeOf(piece) <= max_size) : Infinity);
      if (text.length > cut) text = `${text.slice(0, cut)}\n[cut: ${text.length - cut} more characters]`;
      const own = sizeOf(text);
      while (start < picked.length && (used + m.text.length > budget || size + own > max_size)) {
        used -= picked[start].text.length;
        size -= picked[start].own;
        picked[start++] = null;
      }
      if (start >= 1024) { picked = picked.slice(start); start = 0; }
      picked.push({ index, ...m, text, own });
      used += text.length;
      size += own;
    });
    const messages = picked.slice(start).map(({ own, ...m }) => m);
    return { agent: name, id: entry.id, total, messages, older_before: messages[0]?.index || null };
  }
  throw new UserError(`No session ${id} found`);
}
