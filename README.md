# agent-connector

MCP server chạy local qua stdio, giúp Claude Code, Codex và Antigravity thấy session của nhau và nhắn tin cho nhau. Cần Node 24 trở lên, không dùng thư viện ngoài.

## Không gian làm việc chung

Ba agent dùng chung một repo mà không sửa đè nhau. Ví dụ với repo `shop`:

1. Người dùng bảo bất kỳ agent nào: "Dùng agent-connector, chọn Codex điều phối repo này". Mỗi repo chọn một agent khác nhau được, đổi lúc nào cũng được.
2. Bảo Codex: "Chia việc thêm trang tồn kho cho Claude và Antigravity".
3. Sang Claude và Antigravity, mỗi bên bảo: "Làm việc của mày trên bảng việc". Mỗi việc có một worktree (bản sao làm việc) và một nhánh riêng, nên hai bên sửa cùng một file cũng không đụng nhau.
4. Quay lại Codex: "Review các việc đang chờ". Codex đóng việc hoặc trả lại kèm lý do.
5. Người dùng đồng ý thì mới gộp nhánh vào nhánh chính.

Việc triển khai task vẫn do người dùng khởi động ở bước 3 và 4. Lead có thể hỏi ý kiến agent qua CLI bên dưới.

**Kiểm chứng theo từng repo.** Trong file luật của dự án, ghi khi nào cần kiểm chéo, ai kiểm, lệnh cần chạy, bằng chứng phải nộp và điều kiện đạt. Ví dụ repo thư viện có thể yêu cầu test API, còn repo giao diện yêu cầu kiểm tra ở hai kích thước màn hình. Trạng thái `review` chỉ đánh dấu chờ quyết định. Quyền đóng việc của người điều phối vẫn giữ nguyên. Hết lượt trao đổi mà thiếu bằng chứng thì báo người dùng và giữ việc mở.

**Cùng hiểu repo:** đầu mỗi lượt, hook báo cho agent những gì nó chưa biết: file luật mà công cụ của nó không tự nạp, ai điều phối, agent nào vừa sửa trong cùng thư mục, có tin mới không. Tool `get_workspace` cho xem cả bức tranh.

| Công cụ tự nạp | `CLAUDE.md` | `AGENTS.md` | `GEMINI.md` |
|---|---|---|---|
| Claude Code | có | không | không |
| Codex | không | có | không |
| Antigravity | không | có | có |

Cách chắc nhất: để luật trong `AGENTS.md`, còn `CLAUDE.md` chỉ có một dòng `@AGENTS.md`. Repo chưa làm vậy thì hook nhắc agent tự mở file luật.

## 11 tool

| Tool | Việc |
|---|---|
| `get_workspace` | Tình hình chung của một repo: người điều phối, file luật, việc, file đang giữ, phiên gần đây |
| `set_coordinator` | Ghi lại agent mà người dùng chọn làm điều phối cho repo |
| `list_sessions` | Liệt kê session gần đây của cả 3, lọc theo `project`, `agent` |
| `read_session` | Đọc lời người dùng và câu trả lời của agent. Mặc định 20.000 ký tự mới nhất, lật về trước bằng `before` |
| `send_message` | Gửi tin (`message`) hoặc giao việc (`task`) cho agent khác |
| `read_messages` | Đọc tin gửi cho mình, đọc xong thì đánh dấu đã đọc |
| `create_task` | Thêm việc vào bảng chung. Giao đích danh bằng `for` thì agent đó được nhắn tin |
| `list_tasks` | Xem việc chưa xong và file đang được giữ. Thêm `id` để xem đủ chi tiết và lịch sử một việc |
| `update_task` | Nhận việc, chuyển sang chờ review, trả lại để sửa, đóng việc hoặc bỏ việc. Nhận việc trong repo git thì có worktree riêng. Thêm `commit` để commit vào nhánh của việc |
| `hold_files` | Giữ file hoặc thư mục trước khi sửa |
| `release_files` | Nhả file mình đang giữ |

Ví dụ câu lệnh cho agent: "Dùng agent-connector xem Codex vừa làm gì trong repo này", "Giao cho Antigravity viết phần giao diện", "Đọc hộp thư đi".

## Bảng việc và giữ file

Ví dụ: Claude tạo việc "Thêm nút xuất Excel" cho Codex. Codex nhận việc (`doing`), giữ `src/export.js`, sửa xong thì chuyển sang `review`. Nếu Antigravity định sửa `src/export.js` lúc Codex đang giữ, hook chặn lại và báo ai đang giữ. Claude xem rồi đóng việc (`done`), file tự được nhả.

- **Trạng thái:** `waiting` (chờ) → `doing` (đang làm) → `review` (chờ review) → `done` (xong). Người review trả việc về `doing` thì phải ghi cần sửa gì.
- **Người điều phối:** repo nào có thì chỉ agent đó được đóng việc, trả việc và gỡ việc bị kẹt. Repo không có thì agent nào cũng review được.
- **Worktree** nằm ở `<repo>/.worktrees/<mã việc>`, nhánh `task/<mã việc>`, bắt đầu từ commit cuối. Phần chưa commit ở thư mục chính không có trong đó, agent sẽ được báo.
- **Một việc chỉ một agent nhận được**, kể cả khi hai agent bấm cùng lúc.
- **Giữ file kéo dài tối đa 4 giờ**, giữ lại lần nữa để gia hạn. File cũng được nhả khi việc gắn với nó xong hoặc bị bỏ.
- **Muốn nhả file sớm:** mở agent đang giữ và bảo "nhả file đi". Agent khác không nhả hộ được.
- Agent không giữ file thì không ai bị chặn. Dùng một agent trong repo thì mọi thứ như cũ.

## Giới hạn thảo luận

- Khi phản hồi hoặc chuyển câu hỏi cho agent thứ ba, dùng `send_message` với `reply_to` là ID tin đã nhận. Nếu bỏ trống `project`, phản hồi kế thừa dự án của tin đó.
- Một tin mở đầu có tối đa **6 phản hồi tổng cộng**, tính cả các nhánh song song. Dừng sớm khi đã đủ bằng chứng. Connector từ chối gửi lại cùng nội dung từ cùng người gửi đến cùng người nhận trong luồng đó, kể cả khi chỉ thay khoảng trắng.
- Khi bị chặn, dừng trao đổi, tổng hợp điểm thống nhất, bất đồng và bằng chứng còn thiếu. Không mở luồng mới để tiếp tục cùng câu hỏi.
- Số lượt được lưu trong `~/.agent-connector/discussions/` bằng ledger, chỉ ghi mã băm để nhận biết phản hồi trùng. Khởi động lại vẫn giữ số lượt. Nếu ghi tin thất bại sau khi giữ lượt, lượt đó vẫn bị tính. Với tin cũ chưa có thông tin luồng, giới hạn bắt đầu từ tin được trả lời.

## Hỏi ý kiến agent qua CLI

Chạy trong thư mục repo hoặc worktree cần thảo luận. Chỉ bắt đầu lượt mới theo yêu cầu người dùng. Nếu repo đã chọn người điều phối, tên lead phải trùng. Nếu chưa, tên lead chỉ áp dụng cho lượt đó. Ví dụ PowerShell dưới đây mở một lượt thử. Lệnh `ask` thực sự gửi câu hỏi cho nhà cung cấp và có thể tốn phí.

```powershell
$tool = 'D:\agent-connector\src\discuss.mjs'
$run = node $tool start codex test | ConvertFrom-Json
'Reply OK' | node $tool ask codex $run.id claude
node $tool status
node $tool stop $run.id
```

- **Thử tính năng** dùng `npm test` với tiến trình giả. Nếu cần thử thật, `test` là chế độ mặc định. Connector chỉ yêu cầu `claude-haiku-4-5` hoặc `gpt-5.4-mini`. Chưa xác nhận được model giá thấp cho Antigravity nên chặn thử thật với hãng này. Không tự đổi model khi lỗi.
- **Brainstorm và lập kế hoạch** dùng `start codex plan`. Lead kiểm tra model tốt nhất đang có của từng hãng rồi truyền tên cụ thể sau tên agent, ví dụ `Get-Content -Raw question.txt | node $tool ask codex $run.id claude $model`. CLI yêu cầu mã model, không tự xếp hạng chất lượng. Chỉ gửi ngữ cảnh cần thiết, không gửi bí mật. Antigravity nhận câu hỏi qua tham số dòng lệnh, có thể hiện trong danh sách tiến trình.
- **Dừng tất cả** bằng `node $tool stop-all`. Lệnh gửi yêu cầu dừng tới các lượt đang có trong cùng kho dữ liệu. Dùng `status` ở mỗi repo để kiểm tra `active`. Mỗi tiến trình giám sát kiểm tra lệnh dừng sau mỗi 0,5 giây trong lúc gọi. Không có tiến trình chờ khi rảnh.
- Mỗi repo có một lượt đang mở, dùng chung giữa các worktree. Mỗi lượt tối đa 6 lần gọi, 2 tiến trình con cùng lúc và 15 phút kể từ `start`. Một câu hỏi tối đa 12.000 ký tự, tổng stdout và stderr tối đa 128 KiB mỗi lần gọi. Lượt lỗi vẫn bị tính. Lead chỉ được thử lại một lần nếu hệ điều hành tạm thời không tạo được tiến trình (`EAGAIN`).
- Trùng câu hỏi cho cùng agent sẽ bị từ chối. Cùng agent trả lời trùng thì dừng cả lượt. So sánh chỉ chuẩn hóa khoảng trắng. Lead phải tự dừng khi không có bằng chứng mới. Không tự gọi tiếp theo câu trả lời. Ledger ở `~/.agent-connector/runs/` lưu trạng thái và mã băm của nội dung. CLI của hãng có thể lưu lịch sử riêng.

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

- Giới hạn CLI tính theo số lần khởi chạy trong một lượt, không kiểm soát số yêu cầu nội bộ của hãng, giá hoặc token. CLI tin tên lead do bên gọi cung cấp và dùng biến môi trường để chặn gọi lồng nhau. Lệnh gọi ngoài connector không chịu giới hạn này. Nếu tiến trình giám sát bị cưỡng bức tắt thì có thể còn tiến trình con, cần kiểm tra thủ công.
- Giới hạn 6 lượt áp dụng cho chuỗi `reply_to`. Tin gốc mới, thông báo trạng thái task và lệnh gọi model trực tiếp ngoài connector không dùng bộ đếm này. Chưa có giới hạn số token hay chi phí API. Mở lại phiên của cả ba agent để dùng cùng phiên bản server.
- Tin nhắn không tự đánh thức agent: agent chỉ được báo khi người dùng gửi câu tiếp theo (nếu đã cài hook), hoặc khi tự gọi `read_messages`.
- "Đã đọc" tính theo agent, không theo phiên: hai phiên Codex cùng repo thì phiên đọc trước nhận tin.
- Worktree không tự bị xóa. Sau khi gộp nhánh, xóa bằng `git worktree remove <thư mục>`.
- Worktree nằm trong repo nên công cụ quét cả repo (test, lint, tìm kiếm) có thể quét luôn `.worktrees/`; cần thì thêm nó vào danh sách bỏ qua của công cụ đó.
- Worktree chỉ có file git quản lý: không có `.env`, `node_modules` hay môi trường Python của thư mục chính.
- Hai nhánh sửa cùng một dòng vẫn xung đột lúc gộp. Khi đó người điều phối phải xử lý.
- Ra lệnh thẳng cho hai agent ở thư mục chính, không qua bảng việc, thì chỉ có cảnh báo chứ không bị chặn.
- Người dùng chọn điều phối, nhưng connector không kiểm được lệnh đó có thật do người dùng ra không.
- Giữ file chỉ chặn công cụ sửa file. Sửa bằng lệnh shell, script hay tự tay thì không bị chặn.
- Giữ file cũng tính theo agent: hai phiên Claude không chặn nhau.
- Hook hỏng hoặc dữ liệu giữ file bị lỗi thì cho sửa bình thường, không chặn nhầm.
- Nội dung session được đọc sẽ đi tới nhà cung cấp model của agent đang đọc.
- Định dạng session là nội bộ của từng tool, có thể đổi khi tool cập nhật.
- Chạy ngầm bằng `agy -p` cần cho phép `mcp(agent-connector/<tool>)` trong `permissions.allow`, nếu không nó tự từ chối.

## Test và gỡ

`npm test` chạy trên dữ liệu giả, không đụng session thật.

Gỡ: `claude mcp remove -s user agent-connector`, `codex mcp remove agent-connector`, `agy mcp remove agent-connector`. Nếu đã cài hook, xóa thêm mục gọi `hook.mjs` trong các file ở bảng trên.
