// On demand only. No checkout, cleanup, repair, mailbox reads or session discovery.
import fs from 'node:fs';
import path from 'node:path';
import { dataHome, isInside, listDir, needProject, realPath, samePath, UserError } from './common.mjs';
import { repoOf } from './workspace.mjs';
import { taskRecords } from './tasks.mjs';
import { listHolds } from './holds.mjs';
import { inspectWorktree } from './worktree.mjs';

// Sum logical sizes on demand. Never traverse junctions or follow file symlinks.
function measure(root) {
  const pending = [root];
  let files = 0, bytes = 0, skipped = 0, oldTempFiles = 0;
  const cutoff = Date.now() - 86400000;
  while (pending.length) {
    const file = pending.pop();
    try {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      if (stat.isSymbolicLink()) skipped++;
      else if (stat.isDirectory()) {
        for (const d of listDir(file)) pending.push(path.join(file, d.name));
      } else if (stat.isFile()) {
        files++;
        bytes += stat.size;
        if (file.endsWith('.tmp') && stat.mtimeMs < cutoff) oldTempFiles++;
      }
    } catch { skipped++; }
  }
  return { files, bytes, skipped, old_temp_files: oldTempFiles };
}

export function workspaceHealth({ project, deep = false, storage = false }) {
  const repo = repoOf(realPath(needProject(project)));
  if (!fs.statSync(repo, { throwIfNoEntry: false })?.isDirectory()) throw new UserError('Missing project folder.');
  const root = path.join(repo, '.worktrees');
  const holds = listHolds({ project: repo });
  const issues = [], tracked = new Set(), retained = [];
  let open = 0, unreadable = 0, inspected = 0;
  const issue = (id, reason) => issues.push({ id, reason });
  const inside = isInside(realPath(root), repo) && !samePath(realPath(root), repo);
  if (!inside) issue(null, 'Unsafe .worktrees location. Inspection skipped.');
  for (const t of taskRecords(() => unreadable++)) {
    if (!samePath(t.project, repo)) continue;
    tracked.add(t.id);
    const folder = path.join(root, t.id);
    if (t.status === 'done') {
      if (inside && fs.existsSync(folder)) retained.push(t.id);
      continue;
    }
    open++;
    if (t.preparing) issue(t.id, 'Setup in progress. Check the owner before returning to waiting.');
    if (t.committing) issue(t.id, Date.now() < t.committing.until ? 'Git operation in progress.'
      : 'Git reservation expired. Inspect the process and Git locks before returning to waiting with a note.');
    if (!inside || t.preparing || t.committing) continue;
    if (!t.worktree) {
      if (fs.existsSync(folder)) issue(t.id, 'Unattached worktree folder. Inspect before retrying.');
      else if (t.owner && (t.git_required || fs.existsSync(path.join(repo, '.git')))) issue(t.id, 'Missing task worktree.');
      continue;
    }
    if (!samePath(t.worktree.path, folder) || !samePath(realPath(folder), folder) ||
        !fs.existsSync(path.join(folder, '.git'))) {
      issue(t.id, 'Missing or unexpected checkout. Do not edit the main folder.');
      continue;
    }
    if (t.owner && !holds.some(h => h.task === t.id && h.by === t.owner && samePath(h.path, folder))) {
      issue(t.id, 'Worktree hold is missing or expired.');
    }
    if (!deep) continue;
    try {
      const state = inspectWorktree(t.worktree);
      inspected++;
      if (t.status === 'review') {
        if (!t.review || t.review.head !== state.head) issue(t.id, 'Review HEAD is missing or changed. Verify again.');
        if (state.uncommitted || t.review?.uncommitted) issue(t.id, 'Review involves uncommitted work. Check the diff and untracked files.');
      }
    } catch (e) { issue(t.id, e.message); }
  }
  if (inside) for (const d of listDir(root)) {
    if (/^\d{17}-[0-9a-f]{8}$/.test(d.name) && !tracked.has(d.name)) issue(d.name, 'Worktree folder without a readable task.');
  }
  const sizes = storage ? {
    repo_worktrees: inside ? measure(root) : null,
    shared_all_repos: Object.fromEntries(['cache', 'messages', 'read', 'tasks', 'holds', 'workspaces', 'edits', 'runs', 'discussions']
      .map(name => [name, measure(path.join(dataHome(), name))])),
  } : undefined;
  return { repo, status: issues.length || unreadable ? 'attention' : 'ok', storage: sizes, open_tasks: open,
    active_holds: holds.length, git_checked: inspected, unreadable_global_tasks: unreadable,
    retained_done_worktrees: retained, issues };
}
