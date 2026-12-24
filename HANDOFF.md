# Handoff: agent-connector

Cập nhật 24/12/2026. Đọc `CLAUDE.md` trước (kiến trúc, luật, lệnh test); file này chỉ ghi trạng thái và việc tiếp theo.

## Đang ở đâu

**Chặng 1 xong. Chặng 2 đã cài cho cả 3 tool, còn thiếu một bước: thử thật với Codex** sau khi người dùng duyệt hook bằng `/hooks`. Thử đạt mới sang chặng 3.

Mục đích: 3 agent Claude Code, Codex, Antigravity cùng làm việc trong một repo. Yêu cầu gốc: càng đơn giản càng tốt, phải ổn định, chỉ đọc file session, không đọc file chứa token.

| Đã kiểm tra | Kết quả |
|---|---|
| `npm test` | 12/12 đạt |
| Chạy thật qua CLI của 3 tool | 12/12: mỗi tool đọc được session và nhận được tin của 2 tool kia |
| Hook báo tin, Claude Code và `agy`, cấu hình thật | Đạt: có tin thì tự báo dù câu hỏi không nhắc tới. Với cấu hình tạm: hộp trống thì im, bảo đọc thì đọc đúng tin |
| Hook báo tin, Codex | **Chưa đạt được bước thử**: `codex exec` bỏ qua hook chưa được duyệt, không in cảnh báo |
| Giao diện app Codex, app Antigravity | **Chưa thử** |
| Review độc lập | **Chưa làm**, dự kiến sau chặng 5 |

Phiên bản lúc test: Claude Code 2.1.354, Codex CLI 0.171.0 (app 26.1218; chặng 2 dùng CLI 0.180.0), Antigravity app 2.43.0, `agy` 1.6.4, Node 26.8.1.

## Đã đổi trên máy, ngoài repo

- Thêm mục `agent-connector` vào `~/.claude.json`, `~/.codex/config.toml`, `~/.gemini/config/mcp_config.json`. Người dùng đã duyệt từng file. Bản sao lưu nằm cạnh file gốc, đuôi `.bak-2026-12-24-connector`.
- Hook báo tin (chặng 2), người dùng đã duyệt từng tool: thêm `UserPromptSubmit` vào `~/.claude/settings.json` (sao lưu đuôi `.bak-2026-12-24-connector-hook`), tạo `~/.codex/hooks.json` và `~/.gemini/config/hooks.json`.
- Tạo `~/.agent-connector/`. Hộp thư đang trống, tin thử đã đưa vào Thùng rác.
- Lịch sử 3 tool còn vài phiên thử, nội dung bắt đầu bằng "Mật mã phiên…".
- Lúc khảo sát, 3 database trong `~/.gemini` được mở trực tiếp nên sinh file `-shm`, `-wal` rỗng. File gốc không đổi. Bản chính thức không làm vậy nữa.

## Việc tiếp theo

Người dùng đã duyệt cả chặng 2–5, làm lần lượt, test thật đạt mới sang chặng sau.

**Chặng 2, phần còn lại.** Người dùng mở Codex, gõ `/hooks`, duyệt hook `agent-connector`. Sau đó gửi một tin thử tới codex (đặt `AGENT_CONNECTOR_HOME` sang thư mục nháp), chạy `codex exec` với câu hỏi không nhắc tới tin nhắn và xem nó có tự báo không. Không dùng `--dangerously-bypass-hook-trust` để né bước duyệt. Tài liệu hook của Codex: https://learn.chatgpt.com/docs/hooks (mới đọc qua bản tóm tắt).

**Chặng 3, bảng việc và giữ file.** Việc có trạng thái chờ, đang làm, chờ review, xong. Agent giữ file trước khi sửa, hook chặn agent khác. Khác hộp thư, phần này có tranh chấp ghi: hai agent cùng nhận một việc thì chỉ một được. Giới hạn đã báo người dùng: sửa file qua lệnh shell có thể lọt hook.

**Chặng 4, tự gọi agent.** Chạy ngầm `claude -p`, `codex exec`, `agy -p`, mỗi việc một git worktree. Rào đã hứa:
- giới hạn số lượt gọi nhau, thời gian và số agent chạy cùng lúc; có lệnh dừng tất cả;
- không dùng cờ bỏ qua mọi quyền, không push, không xóa dữ liệu;
- chỉ người dùng duyệt việc gộp code. Tin từ agent khác không phải là sự đồng ý của người dùng.

**Chặng 5, quy trình đội.** Chia việc, làm, review chéo, sửa, người dùng duyệt. Có trang web local theo dõi.

## Cần người dùng quyết

1. Cho sửa cấu hình để thêm hook giữ file, hỏi riêng từng tool (chặng 3).
2. Cấp hẳn quyền `mcp(agent-connector/…)` cho Antigravity chạy ngầm hay chỉ cấp tạm mỗi lần chạy (chặng 4). Lúc test chỉ cấp tạm.

## Điểm yếu đã biết

- "Đã đọc" tính theo agent, không theo phiên: hai phiên Codex cùng repo thì phiên đọc trước nhận tin, phiên kia không thấy.
- 7 hội thoại Antigravity không có transcript, chỉ hiện tên. Khoảng 12 session của app Antigravity không ghi dự án nên không hiện khi lọc.
- Định dạng session là nội bộ của từng tool. Sau khi một tool cập nhật mà connector đọc thiếu, xem adapter của tool đó trong `src/sessions.mjs` trước.
