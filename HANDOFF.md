# Handoff: agent-connector

Cập nhật 24/12/2026. Đọc `CLAUDE.md` trước (kiến trúc, luật, lệnh test); file này chỉ ghi trạng thái và việc tiếp theo.

## Đang ở đâu

**Chặng 1 và 2 xong. Chặng 3 (bảng việc, giữ file) đã viết và cài cho cả 3 tool, còn thiếu một bước: thử hook chặn sửa file với Codex** sau khi người dùng duyệt nó bằng `/hooks`. Người dùng bảo dừng sau chặng 3: chỉ bắt đầu chặng 4 khi được bảo.

Mục đích: 3 agent Claude Code, Codex, Antigravity cùng làm việc trong một repo. Yêu cầu gốc: càng đơn giản càng tốt, phải ổn định, chỉ đọc file session, không đọc file chứa token.

| Đã kiểm tra | Kết quả |
|---|---|
| `npm test` | 25/25 đạt |
| Chạy thật qua CLI của 3 tool | 12/12: mỗi tool đọc được session và nhận được tin của 2 tool kia |
| Hook báo tin, Claude Code và `agy`, cấu hình thật | Đạt: có tin thì tự báo dù câu hỏi không nhắc tới. Với cấu hình tạm: hộp trống thì im, bảo đọc thì đọc đúng tin |
| Hook báo tin, `codex exec`, cấu hình thật | Đạt: có tin thì tự báo, không có thì im. Người dùng đã duyệt hook; đổi lệnh hoặc cấu hình hook thì phải duyệt lại, và khi chưa duyệt `codex exec` bỏ qua mà không cảnh báo |
| Giao diện app Codex, app Antigravity | **Chưa thử** |
| Bảng việc, chạy thật qua Claude Code và `agy` | Đạt: tự nhận việc của mình, giữ file, làm, chuyển sang review |
| Hook chặn sửa file, Claude Code và `agy`, cấu hình thật | Đạt: file agent khác giữ bị chặn, file tự do sửa được. Với `agy`, hook không làm mất bước hỏi quyền |
| Hook chặn sửa file, Codex | **Chưa thử được**: hook chưa được duyệt nên `codex exec` bỏ qua và sửa đè file Claude đang giữ |
| Review độc lập | Chặng 3: 13 mục, không có lỗi chặn. Sửa 12, đều có test hoặc sửa trực tiếp. Bỏ 1: dòng ngữ cảnh trong patch trùng y mẫu `*** Update File:` có thể bị chặn nhầm, hiếm và vô hại. Bản sửa chưa được review lại. Chặng 1, 2 chưa review riêng |

Phiên bản lúc test: Claude Code 2.1.354, Codex CLI 0.171.0 (app 26.1218; chặng 2 dùng CLI 0.180.0), Antigravity app 2.43.0, `agy` 1.6.4, Node 26.8.1.

## Đã đổi trên máy, ngoài repo

- Thêm mục `agent-connector` vào `~/.claude.json`, `~/.codex/config.toml`, `~/.gemini/config/mcp_config.json`. Người dùng đã duyệt từng file. Bản sao lưu nằm cạnh file gốc, đuôi `.bak-2026-12-24-connector`.
- Hook báo tin (chặng 2), người dùng đã duyệt từng tool: thêm `UserPromptSubmit` vào `~/.claude/settings.json` (sao lưu đuôi `.bak-2026-12-24-connector-hook`), tạo `~/.codex/hooks.json` và `~/.gemini/config/hooks.json`.
- Hook chặn sửa file (chặng 3), người dùng đã duyệt từng tool: thêm `PreToolUse` vào cùng 3 file trên, sao lưu đuôi `.bak-2026-12-24-connector-hold`.
- Tạo `~/.agent-connector/`. Hộp thư đang trống, tin thử đã đưa vào Thùng rác.
- Lịch sử 3 tool còn vài phiên thử, nội dung bắt đầu bằng "Mật mã phiên…".
- Lúc khảo sát, 3 database trong `~/.gemini` được mở trực tiếp nên sinh file `-shm`, `-wal` rỗng. File gốc không đổi. Bản chính thức không làm vậy nữa.

## Việc tiếp theo

Người dùng đã duyệt cả chặng 2–5, làm lần lượt, test thật đạt mới sang chặng sau.

**Chặng 3, phần còn lại.** Người dùng mở Codex, gõ `/hooks`, duyệt hook ở dòng `PreToolUse`. Sau đó đặt `AGENT_CONNECTOR_HOME` sang thư mục nháp, cho claude giữ một file bằng `holdFiles`, chạy `codex exec --skip-git-repo-check -s workspace-write` bảo sửa file đó và một file tự do. Đạt khi file bị giữ không đổi và file kia đổi.

**Chặng 4, tự gọi agent.** Chạy ngầm `claude -p`, `codex exec`, `agy -p`, mỗi việc một git worktree. Rào đã hứa:
- giới hạn số lượt gọi nhau, thời gian và số agent chạy cùng lúc; có lệnh dừng tất cả;
- không dùng cờ bỏ qua mọi quyền, không push, không xóa dữ liệu;
- chỉ người dùng duyệt việc gộp code. Tin từ agent khác không phải là sự đồng ý của người dùng.

**Chặng 5, quy trình đội.** Chia việc, làm, review chéo, sửa, người dùng duyệt. Có trang web local theo dõi.

## Cần người dùng quyết

1. Cấp hẳn quyền `mcp(agent-connector/…)` cho Antigravity chạy ngầm hay chỉ cấp tạm mỗi lần chạy (chặng 4). Lúc test chỉ cấp tạm.

## Điểm yếu đã biết

- Việc ở trạng thái `doing` chỉ agent đang làm mới chuyển được. Agent đó không quay lại thì việc kẹt; giữ file thì tự hết hạn sau 4 giờ.
- Người làm có thể tự đóng việc của mình, chưa bắt buộc review chéo. Để chặng 5 quyết.
- "Đã đọc" tính theo agent, không theo phiên: hai phiên Codex cùng repo thì phiên đọc trước nhận tin, phiên kia không thấy.
- 7 hội thoại Antigravity không có transcript, chỉ hiện tên. Khoảng 12 session của app Antigravity không ghi dự án nên không hiện khi lọc.
- Định dạng session là nội bộ của từng tool. Sau khi một tool cập nhật mà connector đọc thiếu, xem adapter của tool đó trong `src/sessions.mjs` trước.
