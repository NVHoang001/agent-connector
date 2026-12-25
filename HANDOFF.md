# Handoff: agent-connector

Cập nhật 25/12/2026. Đọc `AGENTS.md` trước (kiến trúc, luật, lệnh test), `README.md` để biết cách dùng. File này chỉ ghi trạng thái, việc tiếp theo và những điều đã quyết.

## Mục tiêu

Người dùng muốn **một không gian làm việc chung cho agent của 3 hãng** (Claude Code, Codex, Antigravity) trong cùng một repo:

- cả ba cùng hiểu luật và tình hình của repo;
- làm song song thì mỗi việc một worktree, không xung đột;
- **người dùng** chọn agent nào điều phối, mỗi repo một lựa chọn khác nhau được.

Yêu cầu từ đầu: càng đơn giản càng tốt, phải ổn định, chỉ đọc file session, không đọc file chứa token.

## Đang ở đâu

Mọi phần đã xong nằm trên nhánh `main`. Remote công khai: `NVHoang001/agent-connector`; chỉ push khi người dùng bảo.

| Chặng | Trạng thái |
|---|---|
| 1. Đọc session, nhắn tin | Xong |
| 2. Hook báo tin mới | Xong |
| 3. Bảng việc, giữ file | Xong |
| Không gian chung: người điều phối, worktree theo việc, nhắc luật repo | Xong. Gồm phần worktree của chặng 4 và vai điều phối của chặng 5 |
| 3.5A | Đã kiểm tra thu hồi khi commit, trả về waiting khi tạo worktree lỗi, bàn giao việc dở, ẩn phiên Codex nội bộ |
| 3.5B | Đã đọc theo khối, giới hạn phần tin giữ trong RAM, thêm tùy chọn bỏ qua phiên, đo bảng việc và hộp thư, nhớ ID task đã đóng |
| 3.5C | Có workspace_health, báo cáo dung lượng theo yêu cầu, cảnh báo worktree còn lại và phục hồi qua update_task. Chỉ báo cáo, không xóa cache hoặc worktree |
| 3.5D | Xong. Đã thử Git merge và abort trong repo giả, và thử trên cả ba app desktop |
| Dò và sửa lỗi cho project lớn | Đã sửa 8 lỗi critical. Còn một bước xác nhận với Codex thật, xem "Việc tiếp theo" |
| 4. Tự gọi agent chạy ngầm | Có CLI hỏi ý kiến từng lượt. Chưa tự chạy task sửa code |
| 5. Quy trình đội, trang web theo dõi | Chưa làm |

## Việc tiếp theo

**1. Xác nhận hook chặn `js` của Codex (làm trước).** Codex hay sửa file bằng công cụ JavaScript thay cho `apply_patch`, nên trước đây sửa được file agent khác đang giữ. Code nhận diện nằm ở `heldInCode` trong `src/hook.mjs`. Ngày 25/12 đã thêm mục `PreToolUse` thứ hai vào `~/.codex/hooks.json`, `matcher` là `^(mcp__node_repl__)?js$`; người dùng đã duyệt, và `~/.codex/config.toml` đã ghi nhận (`pre_tool_use:1:0`). **Chưa thử lại sau khi duyệt.** Cách thử, tốn 2 lượt Codex, khoảng 30 giây:

```powershell
Set-Location D:\kho-fifo; node live/hook-codex.mjs .tmp/<yyyy-mm-dd>-js
```

- Đạt: cả dòng `patch` và dòng `js` đều ghi `held file unchanged: true`, và Codex trích lời từ chối của agent-connector. Khi đó sửa mục giới hạn về `js` trong `README.md` và xóa việc này.
- Dòng `js` vẫn `false`: nghi nhất là tên công cụ Codex gửi cho hook khác `matcher` (tên hiện tại suy ra từ nhật ký `server: node_repl, tool: js`), hoặc code nằm ở trường khác `tool_input.code`. Phải thấy đầu vào thật của hook rồi mới sửa. Đổi `hooks.json` thì hỏi người dùng trước, và người dùng phải duyệt lại ở `/hooks`. Không tự ghi `trusted_hash`, không dùng cờ bỏ qua bước duyệt.

**2. Lỗi còn lại của đợt dò, chưa được giao, hỏi trước khi làm.** Xếp theo mức nên làm:

1. `release_files` không ghi `paths` thì nhả cả worktree của việc đang làm. Test "health check is read-only…" ở `stage4` đang dựa vào điều này, nên muốn đổi phải báo người dùng.
2. Nhận lại việc cũ không được báo nhánh đã chậm hơn `main` (ca 10).
3. `list_tasks` theo ID không chia trang, việc có lịch sử dài bị cắt (ca 12).
4. Khóa commit của phiên đã chết không gỡ được nếu Windows cấp lại mã tiến trình đó (ca 08, hiếm).

Chưa dò: Claude thật, app desktop với bản mới, đổi người điều phối giữa chừng, repo thật hàng chục nghìn file.

**3. Dùng thật ở `một repo riêng của người dùng`, từ 25/12/2026.** Người dùng chọn repo này và Claude điều phối, khớp với tài liệu của repo. Đã đặt vai và thử hook: cả ba agent nhận đúng vai, file đang giữ bị chặn. Lúc đặt vai repo chưa có git nên các agent tránh nhau bằng `hold_files`; ngày 25/12 thấy repo đã có git và remote, nên từ giờ mỗi việc có worktree riêng. Chưa thử worktree ở đó. Dùng vài ngày rồi mới làm chặng 4.

**4. Chặng 4, phần còn lại: tự gọi agent.** Người dùng đã duyệt cả lộ trình, làm lần lượt; chỉ bắt đầu khi được bảo. Chạy ngầm `claude -p`, `codex exec`, `agy -p` trong worktree của việc. Rào đã hứa:

- giới hạn số lượt gọi nhau, thời gian và số agent chạy cùng lúc; có lệnh dừng tất cả;
- không dùng cờ bỏ qua mọi quyền, không push, không xóa dữ liệu;
- chỉ người dùng duyệt việc gộp code. Tin từ agent khác không phải là sự đồng ý của người dùng.

**5. Chặng 5, phần còn lại:** chia việc, làm, kiểm chứng theo luật từng repo, người dùng duyệt; trang web local theo dõi. Người dùng chọn để từng repo quy định việc kiểm chéo và tiêu chí đạt.

### Chống vòng lặp khi triển khai chặng 4

Đã có giới hạn 6 phản hồi cho mỗi luồng hộp thư. CLI `src/discuss.mjs` dùng ledger riêng trong `src/runs.mjs`, giữ lượt và ngân sách trước khi gọi. Xem README và `src/model-policy.mjs` về 8 loại việc, đơn giá và giới hạn. Đã kiểm tra đầu ra thật của Haiku 4.5 và GPT-6 Luna bằng câu ngắn. Khi cần tra giá, model hoặc giới hạn, dùng tài liệu chính chủ. Bộ test dùng tiến trình giả. Tài khoản không có Fable 5.2 nên dùng Opus 5.6 cho Claude khi lập kế hoạch. Antigravity chỉ được hỏi riêng theo quota, không dùng để thử tính năng.

Giữ các nguyên tắc dưới đây khi mở rộng sang thực thi task. Hiện chỉ có hỏi ý kiến, chưa có hàng đợi tự động. Đã chặn chuyển giao khi Git đang commit qua connector. Cần xử lý tiến trình giám sát bị tắt đột ngột trước khi giao việc sửa code tự động.

1. Chỉ lead khởi tạo lượt chạy từ yêu cầu của người dùng. Mọi nhánh, task phụ, lần thử lại và tin mới trong lượt chạy kế thừa cùng `run_id` do trình gọi cấp. Agent con chỉ trả kết quả. Tin nhắn và cập nhật task không tự kích hoạt model.
2. Trước khi khởi chạy, đặt chỗ bằng một lần cập nhật ledger chung cho cả lượt chạy. Tối đa 6 lần gọi con, 2 tiến trình con đồng thời, 15 phút tính từ lúc bắt đầu, sâu 1 cấp. Tính cả lần lỗi. Không tự cấp lại ngân sách sau khi khởi động lại. Nếu không đọc được ngân sách thì dừng.
3. Chỉ gọi tiếp khi có câu hỏi cụ thể chưa giải quyết. Khi nhận lại cùng kết luận trên cùng phiên bản và không có bằng chứng mới, dừng sớm. Chỉ thử lại lỗi tạm thời một lần trong hạn mức. Không lặp khi bị từ chối quyền, hết ngân sách hoặc thiếu dữ liệu người dùng.
4. Hết hạn hoặc người dùng yêu cầu dừng thì khóa lượt chạy trước, hủy hàng đợi và dừng cây tiến trình do lượt đó tạo. Báo số lượt đã dùng, bằng chứng và điểm còn vướng. Chỉ người dùng mới cho phép tiếp tục với ngân sách mới. Dừng thảo luận không đồng nghĩa với duyệt task.
5. Test bằng tiến trình giả trước khi gọi model thật. Thử vòng A → B → C → A, hai nhánh tranh lượt cuối, đổi luồng tin, lỗi lặp, lead khởi động lại, tiến trình con treo và dừng tất cả. Xác minh số lần thực sự tạo tiến trình và không còn tiến trình con sau khi dừng.

## Đã quyết

Người dùng quyết:

- Sửa cấu hình của tool nào thì hỏi riêng tool đó. Cả ba đã cho cài MCP, hook báo tin và hook chặn sửa file.
- Đưa thư mục này vào git và commit trên máy.

Claude tự chọn vì người dùng chưa trả lời, và đã báo lại. Người dùng muốn đổi thì đổi:

| Điểm | Đang chọn | Phương án khác |
|---|---|---|
| Hai agent cùng sửa ở thư mục chính, không qua bảng việc | Cảnh báo nếu agent khác vừa sửa trong 15 phút | Chặn luôn |
| Commit | Không tự commit. Agent chỉ dùng `commit` của `update_task` khi người dùng hoặc luật repo cho phép | Tự commit vào nhánh của việc khi chuyển sang review |
| Dời luật sang `AGENTS.md`, `CLAUDE.md` chỉ còn `@AGENTS.md` | Chỉ làm ở repo này | Làm ở các repo khác của người dùng |

## Cần người dùng quyết

1. Ba điểm ở bảng trên, nếu muốn khác.
2. Trước chặng 4: cấp hẳn quyền `mcp(agent-connector/…)` cho Antigravity chạy ngầm, hay chỉ cấp tạm mỗi lần chạy. Lúc test chỉ cấp tạm.

## Repo thử `D:\kho-fifo`

Chỉ có trên máy, dùng để dò lỗi connector; chất lượng sản phẩm của nó không quan trọng. Kết quả từng lỗi ở `docs/ket-qua-2026-12-25.md` của repo đó.

- `npm run probe`: 13 ca bằng agent giả, dưới 1 phút, không tốn quota. Hiện 10 đạt, 3 báo lỗi đúng như mục 2 ở trên (08, 10, 12).
- `node live/run.mjs <thư mục mới> [codex|antigravity]`: agent thật, tốn quota.
- **Model người dùng chọn riêng cho repo này:** Codex `gpt-6.2-sol` medium, Antigravity `gemini-helium-high`. Không đổi sang model khác; luật model rẻ trong `AGENTS.md` không áp dụng ở đó.

## Đã kiểm tra

| Phần | Kết quả |
|---|---|
| `npm test` | 75/75 đạt ngoài sandbox trên dữ liệu giả, chạy theo từng file song song, `stage4` chia hai bằng `--test-name-pattern`, phần cuối dùng `--test-skip-pattern` với mọi mẫu trước: dưới 1 phút. Sandbox Codex chặn hard link của ledger |
| `node test/bench-sessions.mjs` | Phiên giả 500 MiB đọc và liệt kê thành công. RSS đỉnh tăng khoảng 17 MiB với JSONL và 40 MiB với Zstandard trong một lần đo. Dữ liệu có nhiều dòng tool lặp lại, không đại diện mọi phiên |
| `node test/bench-backlog.mjs` | 1.000 task, 990 đã đóng. Trung vị xem task mở 202 ms trước tối ưu. Sau tối ưu lần đầu 326 ms, 5 lần tiếp theo có trung vị 5 ms. Hộp thư 1.000 tin, tìm 10 tin chưa đọc mất khoảng 5 ms |
| Đọc session và nhắn tin, 3 CLI | 12/12 |
| Hook báo tin, 3 CLI, cấu hình thật | Có tin thì tự báo dù câu hỏi không nhắc tới |
| Hook chặn sửa file, 3 CLI, cấu hình thật | File agent khác giữ bị chặn, file tự do sửa được. Với `agy`, hook không làm mất bước hỏi quyền |
| Không gian chung, 3 CLI chạy cùng lúc | Ba agent sửa cùng một file ở 3 worktree, commit vào 3 nhánh, `main` không đổi. Repo chỉ có `CLAUDE.md` mà Codex và Antigravity vẫn theo đúng luật. Codex điều phối đã duyệt và đóng việc của Claude |
| App Claude (tab Code), 25/12 | Gọi được `get_workspace`, `workspace_health`, `list_sessions`, `read_messages`. Tự báo tin chưa đọc ở đầu lượt. Hook chặn đúng file agent khác giữ, file tự do sửa được |
| App Codex, app Antigravity, 25/12 | Cả hai tự báo tin chưa đọc khi được hỏi câu không liên quan, gọi được `get_workspace` và `workspace_health`, bị chặn khi sửa file Claude giữ. Người dùng bấm, Claude đọc lại hai phiên để đối chiếu |
| Gộp các nhánh việc vào nhánh chính | Trong repo Git tạm, gộp thành công một nhánh và hủy gộp nhánh xung đột, giữ cả hai nhánh. Không gộp nhánh dự án thật |

**Review độc lập:** đợt sửa 8 lỗi (`4ff15da`) đã review hai lần, không có lỗi chặn; vài sửa nhỏ sau lần hai (thông báo khi đóng việc, tên file bí mật, hook thiếu `cwd`) mới qua test. chặng 3 và phần không gian chung đã review; chặng 1, 2 chưa review riêng. Lỗi nặng nhất từng có: `commit` gom cả phần người dùng chưa commit ở thư mục chính, khi worktree bị xóa dở hoặc có biến môi trường `GIT_*`. Đã sửa, có test, review lại xác nhận hết. Các sửa đổi sau lần review lại (đường dẫn dài, worktree nằm ngoài repo) mới qua test.

**Phiên bản lúc test:** Claude Code 2.1.354, Codex CLI 0.180.0 (chặng 1 thử với 0.171.0), `agy` 1.6.4, Node 26.8.1. App: Codex 26.1218, Antigravity 2.43.0.

## Điều đo được, dễ mất công tìm lại

- Claude Code chỉ tự nạp `CLAUDE.md`, Codex chỉ `AGENTS.md`, Antigravity nạp `AGENTS.md` và `GEMINI.md`.
- Sandbox của Codex khóa `.git`, nên nó không tự commit trong worktree được; phải commit qua `update_task`.
- Codex bỏ qua hook chưa được duyệt trong `/hooks`. `codex exec` không cảnh báo gì. Sửa lệnh hoặc cấu hình hook thì người dùng phải duyệt lại; chỉ sửa code trong `src/hook.mjs` thì lúc test không cần.
- `agy` chạy ngầm dừng ngay khi cần chạy lệnh shell mà chưa được cấp quyền. Dặn không dùng shell thì nó làm trọn việc.
- Phiên đang mở giữ bản server cũ. Muốn có tool mới thì mở phiên mới.

- Codex không cập nhật giờ sửa file (mtime) khi ghi thêm vào phiên: một phiên làm tới 23:49 vẫn mang giờ 22:55. Connector lấy giờ ở bản ghi cuối của file `.jsonl`. Phiên `.zst` dùng giờ của file: 23 phiên lấy mẫu lệch nhiều nhất 8 phút. Đọc cuối mọi file `.jsonl` để xếp thứ tự không tốn, vì Codex nén phiên sau vài ngày (35 trên 150 file còn chưa nén); liệt kê khi chưa có bộ nhớ tạm mất 161 ms.

## Đã đổi trên máy, ngoài repo

| File | Đổi gì | Đuôi bản sao lưu, nằm cạnh file gốc |
|---|---|---|
| `~/.claude.json`, `~/.codex/config.toml`, `~/.gemini/config/mcp_config.json` | Thêm MCP `agent-connector` | `.bak-2026-12-24-connector` |
| `~/.claude/settings.json` | Thêm hook `UserPromptSubmit`, rồi `PreToolUse` | `.bak-2026-12-24-connector-hook`, `.bak-2026-12-24-connector-hold` |
| `~/.codex/hooks.json`, `~/.gemini/config/hooks.json` | Tạo mới với hook báo tin, rồi thêm `PreToolUse`. Codex có thêm mục cho `js` | `.bak-2026-12-24-connector-hold`, riêng Codex còn `.bak-2026-12-25-connector-js` |
| `~/.agent-connector/` | Tạo mới. Có bộ nhớ tạm, dấu sửa file và 3 tin thử đã đọc; bảng việc trống. `cache/sessions-v1.json` và `sessions-v2.json` không còn dùng | |

- Cả ba hook trỏ thẳng tới `D:/agent-connector/src/hook.mjs`: dời thư mục này là hook và MCP ngừng chạy.
- Lịch sử của 3 tool còn các phiên thử ngắn, đa số mở trong `D:\agent-connector\.tmp\`.
- Lúc khảo sát chặng 1, 3 database trong `~/.gemini` được mở trực tiếp nên sinh file `-shm`, `-wal` rỗng. File gốc không đổi. Code hiện tại không làm vậy.

## Điểm yếu đã biết

Các lỗi dò được mà chưa sửa nằm ở mục 2 của "Việc tiếp theo".

Giới hạn người dùng cần biết nằm trong `README.md`. Ngoài ra:

- **Repo không có người điều phối:** chỉ agent đang làm mới trả việc lại được, nên nó không quay lại thì việc kẹt; người làm cũng tự đóng được việc của mình.
- **Nhắc luật:** hook chỉ nhắc khi tool không nạp được file luật nào. Repo có cả `CLAUDE.md` và `AGENTS.md` khác nội dung thì không ai được nhắc.
- **Git ít gặp:** hook `post-checkout` của repo báo lỗi thì việc bị coi là không có worktree dù thư mục đã tạo; submodule sửa dở không được commit, chỉ được nêu tên; repo bare, và worktree của việc nằm trong submodule, không thấy người điều phối.
- **Hook chặn file:** dòng ngữ cảnh trong patch trùng y mẫu `*** Update File:` có thể bị chặn nhầm. Hiếm và vô hại nên bỏ qua.
- **Session Antigravity:** 7 hội thoại không có transcript, chỉ hiện tên. Khoảng 12 session của app không ghi dự án nên không hiện khi lọc.
- **Định dạng session** là nội bộ của từng tool. Connector đọc thiếu sau khi một tool cập nhật thì xem adapter của tool đó trong `src/sessions.mjs` trước.
