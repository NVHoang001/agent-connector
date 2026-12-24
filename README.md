# agent-connector

MCP server chạy local qua stdio, giúp Claude Code, Codex và Antigravity thấy session của nhau và nhắn tin cho nhau. Cần Node 24 trở lên, không dùng thư viện ngoài.

## 9 tool

| Tool | Việc |
|---|---|
| `list_sessions` | Liệt kê session gần đây của cả 3, lọc theo `project`, `agent` |
| `read_session` | Đọc lời người dùng và câu trả lời của agent. Mặc định 20.000 ký tự mới nhất, lật về trước bằng `before` |
| `send_message` | Gửi tin (`message`) hoặc giao việc (`task`) cho agent khác |
| `read_messages` | Đọc tin gửi cho mình, đọc xong thì đánh dấu đã đọc |
| `create_task` | Thêm việc vào bảng chung. Giao đích danh bằng `for` thì agent đó được nhắn tin |
| `list_tasks` | Xem việc chưa xong và file đang được giữ. Thêm `id` để xem đủ chi tiết và lịch sử một việc |
| `update_task` | Nhận việc, chuyển sang chờ review, trả lại để sửa, đóng việc hoặc bỏ việc |
| `hold_files` | Giữ file hoặc thư mục trước khi sửa |
| `release_files` | Nhả file mình đang giữ |

Ví dụ câu lệnh cho agent: "Dùng agent-connector xem Codex vừa làm gì trong repo này", "Giao cho Antigravity viết phần giao diện", "Đọc hộp thư đi".

## Bảng việc và giữ file

Ví dụ: Claude tạo việc "Thêm nút xuất Excel" cho Codex. Codex nhận việc (`doing`), giữ `src/export.js`, sửa xong thì chuyển sang `review`. Nếu Antigravity định sửa `src/export.js` lúc Codex đang giữ, hook chặn lại và báo ai đang giữ. Claude xem rồi đóng việc (`done`), file tự được nhả.

- **Trạng thái:** `waiting` (chờ) → `doing` (đang làm) → `review` (chờ review) → `done` (xong). Người review trả việc về `doing` thì phải ghi cần sửa gì.
- **Một việc chỉ một agent nhận được**, kể cả khi hai agent bấm cùng lúc.
- **Giữ file kéo dài tối đa 4 giờ**, giữ lại lần nữa để gia hạn. File cũng được nhả khi việc gắn với nó xong hoặc bị bỏ.
- **Muốn nhả file sớm:** mở agent đang giữ và bảo "nhả file đi". Agent khác không nhả hộ được.
- Agent không giữ file thì không ai bị chặn. Dùng một agent trong repo thì mọi thứ như cũ.

## Tự báo tin mới

`src/hook.mjs` chạy khi người dùng gửi một câu mới. Nếu có tin chưa đọc về repo đang mở, agent được báo số tin, ai gửi và có mấy việc được giao. Hook không đưa nội dung tin vào và không đánh dấu đã đọc, nên lượt nào cũng báo lại cho tới khi agent đọc. Hook lỗi thì im lặng, không chặn câu của người dùng.

Hook chỉ hoạt động ở công cụ đã được thêm vào cấu hình:

| | File | Sự kiện | Lệnh |
|---|---|---|---|
| Claude Code | `~/.claude/settings.json` | `UserPromptSubmit` | `node D:/agent-connector/src/hook.mjs --agent claude` |
| Codex | `~/.codex/hooks.json`, sau đó người dùng duyệt bằng `/hooks` | `UserPromptSubmit` | `node D:/agent-connector/src/hook.mjs --agent codex` |
| Antigravity | `~/.gemini/config/hooks.json` | `PreInvocation` | `node D:/agent-connector/src/hook.mjs --agent antigravity` |

Chặn sửa file dùng cùng các lệnh trên, ở sự kiện `PreToolUse`, chỉ chạy với công cụ sửa file.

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
- Giữ file chỉ chặn công cụ sửa file. Sửa bằng lệnh shell, script hay tự tay thì không bị chặn.
- Giữ file cũng tính theo agent: hai phiên Claude không chặn nhau.
- Hook hỏng hoặc dữ liệu giữ file bị lỗi thì cho sửa bình thường, không chặn nhầm.
- Nội dung session được đọc sẽ đi tới nhà cung cấp model của agent đang đọc.
- Định dạng session là nội bộ của từng tool, có thể đổi khi tool cập nhật.
- Chạy ngầm bằng `agy -p` cần cho phép `mcp(agent-connector/<tool>)` trong `permissions.allow`, nếu không nó tự từ chối.

## Test và gỡ

`npm test` chạy trên dữ liệu giả, không đụng session thật.

Gỡ: `claude mcp remove -s user agent-connector`, `codex mcp remove agent-connector`, `agy mcp remove agent-connector`. Nếu đã cài hook, xóa thêm mục gọi `hook.mjs` trong các file ở bảng trên.
