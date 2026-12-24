# agent-connector

MCP server chạy local qua stdio, giúp Claude Code, Codex và Antigravity thấy session của nhau và nhắn tin cho nhau. Cần Node 24 trở lên, không dùng thư viện ngoài.

## 4 tool

| Tool | Việc |
|---|---|
| `list_sessions` | Liệt kê session gần đây của cả 3, lọc theo `project`, `agent` |
| `read_session` | Đọc lời người dùng và câu trả lời của agent. Mặc định 20.000 ký tự mới nhất, lật về trước bằng `before` |
| `send_message` | Gửi tin (`message`) hoặc giao việc (`task`) cho agent khác |
| `read_messages` | Đọc tin gửi cho mình, đọc xong thì đánh dấu đã đọc |

Ví dụ câu lệnh cho agent: "Dùng agent-connector xem Codex vừa làm gì trong repo này", "Giao cho Antigravity viết phần giao diện", "Đọc hộp thư đi".

## Tự báo tin mới

`src/hook.mjs` chạy khi người dùng gửi một câu mới. Nếu có tin chưa đọc về repo đang mở, agent được báo số tin, ai gửi và có mấy việc được giao. Hook không đưa nội dung tin vào và không đánh dấu đã đọc, nên lượt nào cũng báo lại cho tới khi agent đọc. Hook lỗi thì im lặng, không chặn câu của người dùng.

Hook chỉ hoạt động ở công cụ đã được thêm vào cấu hình:

| | File | Sự kiện | Lệnh |
|---|---|---|---|
| Claude Code | `~/.claude/settings.json` | `UserPromptSubmit` | `node D:/agent-connector/src/hook.mjs --agent claude` |
| Codex | `~/.codex/hooks.json`, sau đó người dùng duyệt bằng `/hooks` | `UserPromptSubmit` | `node D:/agent-connector/src/hook.mjs --agent codex` |
| Antigravity | `~/.gemini/config/hooks.json` | `PreInvocation` | `node D:/agent-connector/src/hook.mjs --agent antigravity` |

## Nơi lưu

| | Session (chỉ đọc) | Cấu hình MCP |
|---|---|---|
| Claude Code | `~/.claude/projects/*/*.jsonl` | `~/.claude.json` |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl[.zst]` | `~/.codex/config.toml` |
| Antigravity | `~/.gemini/antigravity[-cli]/brain/<id>/.system_generated/logs/transcript*.jsonl`, tên và dự án ở `conversation_summaries.db` | `~/.gemini/config/mcp_config.json` |

Hộp thư và bộ nhớ tạm nằm ở `~/.agent-connector/`. Database của Antigravity được copy ra đó rồi mới mở, vì SQLite tạo file phụ cạnh bản gốc kể cả khi chỉ đọc.

## Giới hạn

- Tin nhắn không tự đánh thức agent: agent chỉ được báo khi người dùng gửi câu tiếp theo (nếu đã cài hook), hoặc khi tự gọi `read_messages`.
- "Đã đọc" tính theo agent, không theo phiên: hai phiên Codex cùng repo thì phiên đọc trước nhận tin.
- Nội dung session được đọc sẽ đi tới nhà cung cấp model của agent đang đọc.
- Định dạng session là nội bộ của từng tool, có thể đổi khi tool cập nhật.
- Chạy ngầm bằng `agy -p` cần cho phép `mcp(agent-connector/<tool>)` trong `permissions.allow`, nếu không nó tự từ chối.

## Test và gỡ

`npm test` chạy trên dữ liệu giả, không đụng session thật.

Gỡ: `claude mcp remove -s user agent-connector`, `codex mcp remove agent-connector`, `agy mcp remove agent-connector`. Nếu đã cài hook, xóa thêm mục gọi `hook.mjs` trong các file ở bảng trên.
