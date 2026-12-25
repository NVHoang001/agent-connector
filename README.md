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

## 12 tool

| Tool | Việc |
|---|---|
| `get_workspace` | Người điều phối, file luật, việc, file đang giữ, phiên gần đây. Đặt `include_sessions: false` để bỏ qua bước dò phiên |
| `workspace_health` | Kiểm tra task và worktree theo yêu cầu. Thêm `deep: true` để so sánh Git với bản bàn giao |
| `set_coordinator` | Ghi lại agent mà người dùng chọn làm điều phối cho repo |
| `list_sessions` | Liệt kê session gần đây của cả 3, lọc theo `project`, `agent` |
| `read_session` | Đọc lời người dùng và câu trả lời của agent. Mặc định 20.000 ký tự mới nhất, lật về trước bằng `before` |
| `send_message` | Gửi tin (`message`) hoặc giao việc (`task`) cho agent khác |
| `read_messages` | Đọc tin gửi cho mình. Thư dài được chia nhiều lần đọc, phần nào trả về trọn vẹn mới đánh dấu đã đọc |
| `create_task` | Thêm việc vào bảng chung. Giao đích danh bằng `for` thì agent đó được nhắn tin |
| `list_tasks` | Xem việc chưa xong và file đang được giữ. Bảng chỉ hiện phần đầu của chi tiết; thêm `id` để xem đủ chi tiết và lịch sử một việc. Dài quá thì chia trang (`from`, `skip`), và luôn nói còn thiếu bao nhiêu |
| `update_task` | Nhận việc, chuyển sang chờ review, trả lại để sửa, đóng việc hoặc bỏ việc. Nhận việc trong repo git thì có worktree riêng. Thêm `commit` để commit vào nhánh của việc |
| `hold_files` | Giữ file hoặc thư mục trước khi sửa |
| `release_files` | Nhả file mình đang giữ. Không ghi `paths` thì nhả hết, trừ worktree của việc chưa xong |

Ví dụ câu lệnh cho agent: "Dùng agent-connector xem Codex vừa làm gì trong repo này", "Giao cho Antigravity viết phần giao diện", "Đọc hộp thư đi".

## Bảng việc và giữ file

Ví dụ: Claude tạo việc "Thêm nút xuất Excel" cho Codex. Codex nhận việc (`doing`), giữ `src/export.js`, sửa xong thì chuyển sang `review`. Nếu Antigravity định sửa `src/export.js` lúc Codex đang giữ, hook chặn lại và báo ai đang giữ. Claude xem rồi đóng việc (`done`), file tự được nhả.

- **Trạng thái:** `waiting` (chờ) → `doing` (đang làm) → `review` (chờ review) → `done` (xong). Người review trả việc về `doing` thì phải ghi cần sửa gì.
- **Người điều phối:** repo nào có thì chỉ agent đó được đóng việc, trả việc và gỡ việc bị kẹt. Repo không có thì agent nào cũng review được.
- **Worktree** nằm ở `<repo>/.worktrees/<mã việc>`, nhánh `task/<mã việc>`, bắt đầu từ commit cuối. Phần chưa commit ở thư mục chính không có trong đó, agent sẽ được báo.
- **Một việc chỉ một agent nhận được**, kể cả khi hai agent bấm cùng lúc.
- Nếu tạo hoặc giữ worktree thất bại, task trở lại `waiting` nếu vẫn thuộc lượt nhận đó. Không sửa thư mục chính để làm thay. Thư mục ngoài Git vẫn dùng được `hold_files`.
- Khi nhận lại worktree cũ, kiểm tra HEAD, diff và file chưa được Git theo dõi. Nếu nhánh đã chậm hơn thư mục chính, agent được báo chậm bao nhiêu commit. Lệnh commit có thể gom cả phần người trước để lại. Bàn giao `review` ghi HEAD và số thay đổi chưa commit vào lịch sử nếu có worktree.
- **Giữ file kéo dài tối đa 4 giờ**, giữ lại lần nữa để gia hạn. File cũng được nhả khi việc gắn với nó xong hoặc bị bỏ.
- **Worktree của việc được giữ tới khi việc xong hoặc bị bỏ**, không hết hạn sau 4 giờ.
- **Đóng việc (`done`) bị từ chối** nếu nhánh đã đổi sau khi gửi duyệt, hoặc worktree còn thay đổi chưa commit. Cho nộp lại rồi duyệt, hoặc xem đúng phần đó rồi thêm `accept_as_is: true`.
- **Commit bị từ chối** nếu có file mới mang tên giống bí mật (`.env`, `*.key`, `*.pem`…). Đưa file vào `.gitignore`, hoặc thêm `allow_secret_files: true` khi người dùng đồng ý. Chỉ xét tên file, không đọc nội dung.
- **Repo lớn:** tạo worktree được chờ tới 1 giờ. Phiên bị tắt giữa chừng thì lần nhận sau tự hoàn tất thư mục. Nếu có đường dẫn quá dài với Windows, connector bật `core.longpaths` trong cấu hình Git của repo và báo lại.
- **Muốn nhả file sớm:** mở agent đang giữ và bảo "nhả file đi". Agent khác không nhả hộ được.
- Agent không giữ file thì không ai bị chặn. Dùng một agent trong repo thì mọi thứ như cũ.

## Kiểm tra và phục hồi

Gọi `workspace_health` với `project` là đường dẫn tuyệt đối. Kiểm tra nhanh đọc bảng việc, file đang giữ và sự tồn tại của thư mục. Kiểm tra sâu gọi Git để phát hiện nhánh sai, worktree tạo dở, HEAD đổi sau bàn giao và phần chưa commit cần xem lại. Không quét session, không sửa task và không tự dọn thư mục. `retained_done_worktrees` liệt kê thư mục còn lại sau khi đóng việc. Phải kiểm tra việc gộp nhánh và dữ liệu chưa lưu trước khi dọn.

Thêm `storage: true` khi cần thống kê dung lượng. `repo_worktrees` chỉ tính thư mục `.worktrees` của repo, còn `shared_all_repos` tính các nhóm dữ liệu chung của mọi repo. Báo cáo cộng kích thước logic của file, bỏ qua liên kết và đếm file `.tmp` cũ hơn 24 giờ. Đây là số liệu để xem xét, không suy ra file nào có thể xóa an toàn. Quét thư mục lớn có thể chậm.

Trong khi connector đang commit hoặc ghi nhận bản bàn giao, các yêu cầu đổi trạng thái khác bị từ chối. Nếu tiến trình chết giữa chừng, kiểm tra Git và phần đã stage trước. Sau 15 phút, chủ task hoặc điều phối viên có thể dùng `update_task` với `status: waiting` và `note` ghi kết quả kiểm tra. Connector yêu cầu PID cũ đã ngừng, đúng worktree và không thấy khóa index, HEAD hoặc nhánh. Không tự xóa khóa Git. Nếu tiến trình chết ở bước tạo worktree (`preparing`), kiểm tra thư mục rồi trả task về `waiting` trước khi thử lại.

## Giới hạn thảo luận

- Khi phản hồi hoặc chuyển câu hỏi cho agent thứ ba, dùng `send_message` với `reply_to` là ID tin đã nhận. Nếu bỏ trống `project`, phản hồi kế thừa dự án của tin đó.
- Một tin mở đầu có tối đa **6 phản hồi tổng cộng**, tính cả các nhánh song song. Dừng sớm khi đã đủ bằng chứng. Connector từ chối gửi lại cùng nội dung từ cùng người gửi đến cùng người nhận trong luồng đó, kể cả khi chỉ thay khoảng trắng.
- Khi bị chặn, dừng trao đổi, tổng hợp điểm thống nhất, bất đồng và bằng chứng còn thiếu. Không mở luồng mới để tiếp tục cùng câu hỏi.
- Số lượt được lưu trong `~/.agent-connector/discussions/` bằng ledger, chỉ ghi mã băm để nhận biết phản hồi trùng. Khởi động lại vẫn giữ số lượt. Nếu ghi tin thất bại sau khi giữ lượt, lượt đó vẫn bị tính. Với tin cũ chưa có thông tin luồng, giới hạn bắt đầu từ tin được trả lời.

## Hỏi ý kiến agent qua CLI

Chạy trong thư mục repo hoặc worktree cần thảo luận. Chỉ bắt đầu lượt mới theo yêu cầu người dùng. Nếu repo đã chọn người điều phối, tên lead phải trùng. Nếu chưa, tên lead chỉ áp dụng cho lượt đó. Ví dụ PowerShell dưới đây mở một lượt thử. Lệnh `ask` thực sự gửi câu hỏi cho nhà cung cấp và có thể tốn phí.

```powershell
$tool = 'D:\agent-connector\src\discuss.mjs'
node $tool preview plan claude 1.00
$run = node $tool start codex test | ConvertFrom-Json
'Reply OK' | node $tool ask codex $run.id claude
node $tool status
node $tool stop $run.id
```

### Chọn model và ngân sách

Lead chọn loại việc khi mở lượt, rồi chọn agent khi hỏi. Connector tự chọn model trong [bảng chính sách](src/model-policy.mjs). Lệnh `preview` chỉ đọc bảng, không gọi model hay mở lượt. Đây là các mặc định cho tài khoản này, không tự cập nhật khi nhà cung cấp ra model mới.

| Loại việc | Claude | Codex | Antigravity (quota) | Giữ mỗi lần | Ngân sách mỗi lượt |
|---|---|---|---|---:|---:|
| `test` (mặc định), `summary` | Haiku 4.5 | GPT-6 Luna | Chặn | 0,05 USD | 0,30 USD |
| `code`, `debug` | Sonnet 5.6 | GPT-6.2 Sol | Neon Medium | 0,25 USD | 1,50 USD |
| `plan`, `brainstorm`, `review`, `architecture` | Opus 5.6 | GPT-6.3 Astra | Neon XHigh | 0,50 USD | 3 USD |

Để thay ngân sách một lượt, dùng số USD có dấu chấm, ví dụ `node $tool start codex plan 1.00`. Lệnh `ask` vẫn chỉ hỏi ý kiến, kể cả với `code`. Khi kiểm thử, ưu tiên `npm test` với tiến trình giả. Connector không tự đổi model khi lỗi.

- Trước khi chạy, connector giữ tiền trong cùng thao tác ghi ledger với việc giữ lượt. Các nhánh song song dùng chung ngân sách của lượt đó. Nếu phần còn lại không đủ giữ chỗ, lệnh bị từ chối. Với Claude có thể mở lượt nhỏ hơn mức giữ chỗ mặc định. Codex cần đủ mức trong bảng.
- `status` báo `estimated` (ước tính đã dùng), `reserved` (đang chạy), `unverified` (khoản giữ lại vì thiếu thông tin), `remaining` (còn lại) và `overrun` (vượt ngân sách). Thiếu dữ liệu tính phí, lỗi hoặc vượt mức giữ chỗ thì dừng gọi tiếp. Chi phí thực tế có thể vượt dự toán ngay trong một lần gọi.
- Với [Claude Code](https://code.claude.com/docs/en/cli-reference), connector truyền `--max-budget-usd` và đọc `total_cost_usd`. Với [Codex](https://developers.openai.com/codex/noninteractive/), connector dùng số token sau khi chạy và [giá API Standard](https://developers.openai.com/api/docs/pricing/), tính riêng cache và dùng giá Long trên 272.000 token đầu vào mỗi sự kiện. Số liệu có thể khác hóa đơn do gói thuê bao, nhiều yêu cầu gộp trong một lượt, phí ghi cache, tốc độ và thay đổi giá.
- [Antigravity](https://antigravity.google/docs/plans/) có thể dùng quota, tín dụng hoặc API key. Khi chưa biết đơn giá, lượt USD chặn hãng này. Chỉ dùng `node $tool start codex plan quota` khi chấp nhận chi phí chưa xác định. Lượt đó giới hạn một lần gọi Antigravity. Chế độ thử vẫn chặn. Antigravity nhận câu hỏi qua tham số dòng lệnh, không gửi bí mật.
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

- Ngân sách CLI kiểm soát quyết định khởi chạy trong từng lượt của một repo. Không có trần hóa đơn theo ngày hoặc trên toàn tài khoản. CLI tin tên lead do bên gọi cung cấp và dùng biến môi trường để chặn gọi lồng nhau. Lệnh gọi ngoài connector không chịu giới hạn này. Nếu tiến trình giám sát bị cưỡng bức tắt thì có thể còn tiến trình con, cần kiểm tra thủ công.
- Giới hạn 6 phản hồi áp dụng cho chuỗi `reply_to`. Tin gốc mới và thông báo trạng thái task không dùng bộ đếm này. Mở lại phiên của cả ba agent để dùng cùng phiên bản server.
- Tin nhắn không tự đánh thức agent: agent chỉ được báo khi người dùng gửi câu tiếp theo (nếu đã cài hook), hoặc khi tự gọi `read_messages`.
- "Đã đọc" tính theo agent, không theo phiên: hai phiên Codex cùng repo thì phiên đọc trước nhận tin.
- Worktree không tự bị xóa. Sau khi gộp nhánh, xóa bằng `git worktree remove <thư mục>`.
- Worktree nằm trong repo nên công cụ quét cả repo (test, lint, tìm kiếm) có thể quét luôn `.worktrees/`; cần thì thêm nó vào danh sách bỏ qua của công cụ đó.
- Repo lớn thì nhận việc lâu: 40.000 file nhỏ mất khoảng 14 giây trên máy này, ba agent cùng lúc khoảng 28 giây. Tool nào hết kiên nhẫn trước thì worktree vẫn được tạo tiếp; hỏi lại việc đó sẽ thấy đường dẫn.
- Submodule trong worktree là thư mục rỗng, agent được báo. File đặt vào đó không commit được, connector từ chối và nêu tên thư mục. Cần sửa submodule thì chạy `git submodule update --init` trong worktree.
- Repo chưa có commit nào, hoặc thư mục chính đang rebase dở, thì chưa nhận việc được. Đang merge dở, không ở nhánh nào, hoặc sparse checkout thì vẫn nhận được và agent được báo.
- Worktree chỉ có file git quản lý: không có `.env`, `node_modules` hay môi trường Python của thư mục chính.
- Hai nhánh sửa cùng một dòng vẫn xung đột lúc gộp. Khi đó người điều phối phải xử lý.
- Ra lệnh thẳng cho hai agent ở thư mục chính, không qua bảng việc, thì chỉ có cảnh báo chứ không bị chặn.
- Người dùng chọn điều phối, nhưng connector không kiểm được lệnh đó có thật do người dùng ra không.
- Giữ file chỉ chặn công cụ sửa file. Sửa bằng lệnh shell, script hay tự tay thì không bị chặn.
- Codex còn sửa file bằng công cụ JavaScript (`js`). Hook chặn được cách này (đã thử với Codex CLI thật) khi code có lệnh ghi và có tên file đang giữ, nhưng chỉ khi `~/.codex/hooks.json` có mục `PreToolUse` cho công cụ đó và người dùng đã duyệt ở `/hooks`. Tên file ghép từ nhiều mảnh thì lọt; file trùng tên ở thư mục khác thì có thể bị chặn nhầm.
- Giữ file cũng tính theo agent: hai phiên Claude không chặn nhau.
- Khóa commit chỉ điều phối các server connector đã cập nhật. Lệnh Git trực tiếp, tiến trình của hook Git và server phiên bản cũ vẫn có thể thay đổi thư mục. Mở lại cả ba agent sau khi nâng cấp. HEAD và số thay đổi không xác nhận nội dung diff chưa commit.
- Khi xem task đang mở, mỗi server nhớ tối đa 10.000 ID đã đóng vì `done` là trạng thái cuối. Sau khi khôi phục bản sao lưu ngoài connector, mở lại phiên để làm mới danh sách. Tra cứu trực tiếp bằng ID, `include_done: true` và `workspace_health` luôn đọc lại dữ liệu.
- Codex cắt ngầm câu trả lời dài hơn khoảng 40 KB, nên `read_session` trả cho Codex ít hơn `max_chars` khi cần; một tin quá dài thì bị cắt và ghi rõ đã cắt bao nhiêu.
- Đọc phiên theo khối vẫn phải quét lịch sử để đếm tin. Một dòng JSONL đặc biệt dài có thể dùng nhiều RAM. Chỉ phần đầu của phiên nén được đọc khi liệt kê.
- Hook hỏng hoặc dữ liệu giữ file bị lỗi thì cho sửa bình thường, không chặn nhầm.
- Nội dung session được đọc sẽ đi tới nhà cung cấp model của agent đang đọc.
- Định dạng session là nội bộ của từng tool, có thể đổi khi tool cập nhật.
- Chạy ngầm bằng `agy -p` cần cho phép `mcp(agent-connector/<tool>)` trong `permissions.allow`, nếu không nó tự từ chối.

## Test và gỡ

`npm test` chạy trên dữ liệu giả, không đụng session thật.

`node test/bench-sessions.mjs` đo đọc và liệt kê phiên giả 100 và 500 MiB ở cả hai định dạng, lần lượt từng tệp. Cần khoảng 500 MiB trống trong thư mục tạm.

`node test/bench-backlog.mjs` đo thời gian xem bảng việc và hộp thư với 1.000 task và 1.000 tin giả, gồm lần đọc đầu và trung vị 5 lần đọc tiếp theo.

Gỡ: `claude mcp remove -s user agent-connector`, `codex mcp remove agent-connector`, `agy mcp remove agent-connector`. Nếu đã cài hook, xóa thêm mục gọi `hook.mjs` trong các file ở bảng trên.
