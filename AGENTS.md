# AGENTS.md

Guidance for every coding agent in this repository. Claude Code reads it through `CLAUDE.md`, which only imports this file, so put rules here.

A local stdio MCP server that lets Claude Code, Codex and Antigravity read each other's sessions and exchange messages. Plain ESM on Node 24+, no dependencies and no build step: `node:sqlite` and zstd come from Node itself. User documentation is in `README.md` (Vietnamese); keep its limits section true when behaviour changes.

## Commands

```bash
npm test                                                             # all tests, on a fake home folder
node --test --test-name-pattern="six directions" test/stage1.test.mjs   # one test, by name
node src/server.mjs --agent claude                                   # run by hand; JSON-RPC, one message per line on stdin
```

The three tools run `src/server.mjs` from this folder through their user-level MCP configs, so an edit here is live the next time a tool starts a session. Sessions already open keep the old code.

## Architecture

Each tool starts its own server process and says who it is with `--agent claude|codex|antigravity`. The processes never talk to each other; they share only files under `~/.agent-connector/`.

- `server.mjs`: the MCP protocol, written by hand. It checks arguments against each tool's `inputSchema`, so a new tool needs only an entry in `tools.mjs`. stdout carries protocol only; log to stderr.
- `tools.mjs`: the tools as the agents see them, `run(me, args)` returning text. Throw `UserError` for anything the calling agent can fix.
- `sessions.mjs`: one adapter per tool (`files`, `describe`, `messages`) behind `listSessions` and `readSession`.
- `mailbox.mjs`: one file per message plus an empty marker file per message read. Files are never rewritten, which is why no locks are needed. An answer stays under `MAX_ANSWER` (`common.mjs`), because Codex cuts longer tool output silently; only mail returned to its end is marked read. Any tool whose answer can grow must stay below it too and say what it left out.
- `ledger.mjs`: shared state that is changed, unlike messages. A folder of numbered files; the highest is current, and a change creates the next number with a hard link, which fails if another process was first. The `change` callback may run several times, so keep side effects out of it.
- `tasks.mjs`, `holds.mjs`: the task board (one ledger per task) and file holds (one ledger for all). Holds are opt-in, per agent, and expire.
- `workspace.mjs`: per repo, the coordinator the user chose, which rule files each tool misses, and who edited last. `hook.mjs` uses it, so it finds the repo by reading `.git` and never starts git.
- `worktree.mjs`: one worktree and branch per task, in `<repo>/.worktrees/` because Codex and Antigravity can only write below their own folder. Codex's sandbox also locks `.git`, so commits go through `update_task` with `commit`. It never merges, pushes or deletes. Filling one runs asynchronously, so one server handles other calls meanwhile: after an `await`, read the task again before changing it. It may take an hour and is never cut off by us; `finish` completes one whose creator died, and only while Git has no index there, so nobody can have worked in it.
- `hook.mjs`: a separate short process each tool runs at the start of a user turn (`UserPromptSubmit`; `PreInvocation` in Antigravity) and before a file edit (`PreToolUse`). At turn start it announces unseen rule files, the coordinator, recent editors, and unread messages (never their text, and it leaves them unread). Before an edit it denies files another agent holds.

## Rules that are easy to break

- **Never write in the tools' own folders** (`~/.claude`, `~/.codex`, `~/.gemini`). This includes opening Antigravity's `conversation_summaries.db`: SQLite creates `-shm`/`-wal` files beside a WAL database even in read-only mode, so `sessions.mjs` copies it to the cache and opens the copy.
- **Only user and assistant text may leave `sessions.mjs`.** Session files also hold credentials (Claude's `api-request-route` records), thinking, tool output and injected context. Extend the allow-list in the `*Text` functions; do not pass records through.
- **Do not open files needlessly when listing.** On this Windows machine, opening a session file that just changed can take over a second, and a cold listing of all sessions took 44 seconds. `describe` results are cached by path, size and mtime in `~/.agent-connector/cache/sessions-v3.json`. Raise the version when the cached shape or title/project logic changes. Await `readSession` for every adapter. Use `node test/bench-sessions.mjs` for synthetic memory checks.
- **`hook.mjs` must fail silently with exit code 0**, since exit 2 blocks the user's prompt. Antigravity parses its output strictly: one unknown key drops the whole notice. It also runs the hook before every model call, so only `invocationNum` 0 (or absent) may announce.
- **`hook.mjs` must never answer "allow"**: that would skip the user's permission prompt. When nothing is held it prints nothing, or `{}` for Antigravity (tested: the prompt stays).
- Codex sessions whose `source` is an object are internal sub-agents and are hidden. Older Codex sessions are `.jsonl.zst`.
- Some Antigravity sessions have no transcript (listed with `readable: false`) or no recorded project (left out when filtering by project).

## Testing

Use fake agents for routine tests. For live feature tests, use only low-cost models via the `test` discussion mode. If a low-cost model is unavailable, stop the live test. Never fall back to a provider default or a higher-priced model. Use `plan` or `brainstorm` for collaborative planning. The router selects the strongest approved models for those jobs. This account has Opus 5.6 and no Fable 5.2. Check official provider documentation for model names, prices and limits instead of probing paid models. Keep the same discussion limits across modes.

Tests set `AGENT_CONNECTOR_USER_HOME` (where sessions are read) and `AGENT_CONNECTOR_HOME` (mailbox and cache). Set both when running code by hand, otherwise it uses the real mailbox.

The session formats are undocumented and change with tool updates, so passing tests do not prove the real tools still work. To check that, run each CLI headless in a scratch folder and have it read the others' sessions and messages:

- `claude -p "<prompt>" --allowedTools "mcp__agent-connector"`
- `codex exec --skip-git-repo-check -s read-only "<prompt>"`, with stdin closed (`</dev/null`)
- `agy --settings '{"permissions":{"allow":["mcp(agent-connector/<tool>)"]}}' -p "<prompt>"`; without the allow rule, headless Antigravity denies every MCP call

Codex does not pass environment variables on to MCP servers, though its hooks get them. To give both the same scratch data, add `-c "mcp_servers.agent-connector.env.AGENT_CONNECTOR_HOME='<folder>'"` to `codex exec`; otherwise its tools use the real mailbox.

To try the hook without touching user config: `claude -p --settings <file with hooks>`, or `.agents/hooks.json` in a scratch folder with `agy --no-server` (a shared server would not see `AGENT_CONNECTOR_HOME`). Codex skips a hook until the user trusts it in `/hooks`, and again after its definition changes.

## Roadmap

Stages 1 (sessions and messages), 2 (new-message hook) and 3 (task board and file holds) are done, and so are the worktrees of stage 4 and the coordinator role of stage 5; `HANDOFF.md` says what is installed and tested. The user approved stages 2–5, one at a time, each tested for real before the next: 2. hooks that announce new messages, 3. a task board and file holds, 4. starting agents headless in git worktrees, 5. a team workflow with cross-review and a local status page. Ask before changing any tool's config, for each tool separately.
