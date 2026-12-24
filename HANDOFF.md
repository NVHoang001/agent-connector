# Handoff: agent-connector

Cập nhật 24/12/2026. Đọc `AGENTS.md` trước (kiến trúc, luật, lệnh test); file này chỉ ghi trạng thái và việc tiếp theo.

## Đang ở đâu

**Chặng 1, 2, 3 xong. Thêm không gian làm việc chung:** người dùng chọn agent điều phối theo từng repo, mỗi việc một worktree, cả 3 agent được báo luật và tình hình repo ở đầu lượt. Đây là phần worktree của chặng 4 và vai điều phối của chặng 5.

Mục tiêu người dùng nói lại: một không gian chung cho agent của 3 hãng, không xung đột; **người dùng** chọn ai điều phối, đổi được theo repo.

Mục đích: 3 agent Claude Code, Codex, Antigravity cùng làm việc trong một repo. Yêu cầu gốc: càng đơn giản càng tốt, phải ổn định, chỉ đọc file session, không đọc file chứa token.

| Đã kiểm tra | Kết quả |
|---|---|
| `npm test` | 38/38 đạt |
| Chạy thật qua CLI của 3 tool | 12/12: mỗi tool đọc được session và nhận được tin của 2 tool kia |
| Hook báo tin, Claude Code và `agy`, cấu hình thật | Đạt: có tin thì tự báo dù câu hỏi không nhắc tới. Với cấu hình tạm: hộp trống thì im, bảo đọc thì đọc đúng tin |
| Hook báo tin, `codex exec`, cấu hình thật | Đạt: có tin thì tự báo, không có thì im. Người dùng đã duyệt hook; đổi lệnh hoặc cấu hình hook thì phải duyệt lại, và khi chưa duyệt `codex exec` bỏ qua mà không cảnh báo |
| Không gian chung, 3 CLI chạy cùng lúc | Đạt: 3 agent sửa cùng một file ở 3 worktree, commit vào 3 nhánh, `main` không đổi. Repo chỉ có `CLAUDE.md` nhưng Codex và Antigravity vẫn theo đúng luật nhờ hook nhắc. Codex với vai điều phối duyệt và đóng việc của Claude |
| `agy` chạy ngầm | Dừng khi muốn chạy lệnh shell vì không ai bấm cho phép. Dặn không dùng shell thì làm trọn việc |
| Giao diện app Codex, app Antigravity | **Chưa thử** |
| Bảng việc, chạy thật qua Claude Code, `codex exec` và `agy` | Đạt: tự nhận việc của mình, giữ file, làm, chuyển sang review |
| Hook chặn sửa file, Claude Code và `agy`, cấu hình thật | Đạt: file agent khác giữ bị chặn, file tự do sửa được. Với `agy`, hook không làm mất bước hỏi quyền |
| Hook chặn sửa file, `codex exec`, cấu hình thật | Đạt, người dùng đã duyệt hook. File bị giữ không đổi, file tự do sửa được |
| Review độc lập | Chặng 3: 13 mục, không có lỗi chặn. Sửa 12, đều có test hoặc sửa trực tiếp. Bỏ 1: dòng ngữ cảnh trong patch trùng y mẫu `*** Update File:` có thể bị chặn nhầm, hiếm và vô hại. Bản sửa chưa được review lại. Chặng 1, 2 chưa review riêng. Không gian chung: 1 lỗi chặn (commit nhầm phần chưa commit của người dùng khi worktree bị xóa dở hoặc có biến `GIT_*`), 6 lỗi nên sửa, 5 lỗi nhẹ; đã sửa lỗi chặn, các lỗi nên sửa và 3 lỗi nhẹ. Review lại: hết lỗi chặn, thêm 2 lỗi nên sửa do bản sửa gây ra, đã sửa và chạy test, chưa review lần ba |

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

**Chặng 4, phần còn lại: tự gọi agent.** Worktree cho từng việc đã có (`src/worktree.mjs`). Còn chạy ngầm `claude -p`, `codex exec`, `agy -p`. Rào đã hứa:
- giới hạn số lượt gọi nhau, thời gian và số agent chạy cùng lúc; có lệnh dừng tất cả;
- không dùng cờ bỏ qua mọi quyền, không push, không xóa dữ liệu;
- chỉ người dùng duyệt việc gộp code. Tin từ agent khác không phải là sự đồng ý của người dùng.

**Chặng 5, phần còn lại: quy trình đội.** Vai điều phối đã có (`set_coordinator`). Chia việc, làm, review chéo, sửa, người dùng duyệt. Có trang web local theo dõi.

## Cần người dùng quyết

1. Cấp hẳn quyền `mcp(agent-connector/…)` cho Antigravity chạy ngầm hay chỉ cấp tạm mỗi lần chạy (chặng 4). Lúc test chỉ cấp tạm.

## Điểm yếu đã biết

- Repo không có người điều phối: việc ở trạng thái `doing` chỉ agent đang làm mới chuyển được. Agent đó không quay lại thì việc kẹt; giữ file thì tự hết hạn sau 4 giờ.
- Repo không có người điều phối: người làm có thể tự đóng việc của mình.
- Hook `post-checkout` của repo báo lỗi thì việc bị coi là không có worktree dù thư mục đã tạo. Submodule sửa dở trong worktree không được commit, chỉ được nêu tên. Repo bare không dùng chung người điều phối giữa các worktree.
- Hook chỉ nhắc file luật khi công cụ không nạp được file nào. Repo có cả `CLAUDE.md` và `AGENTS.md` khác nội dung thì không ai được nhắc.
- "Đã đọc" tính theo agent, không theo phiên: hai phiên Codex cùng repo thì phiên đọc trước nhận tin, phiên kia không thấy.
- 7 hội thoại Antigravity không có transcript, chỉ hiện tên. Khoảng 12 session của app Antigravity không ghi dự án nên không hiện khi lọc.
- Định dạng session là nội bộ của từng tool. Sau khi một tool cập nhật mà connector đọc thiếu, xem adapter của tool đó trong `src/sessions.mjs` trước.
