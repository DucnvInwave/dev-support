# Tasks

## 1. Tách jobs và thao tác dùng chung khỏi `server/index.mjs` (không đổi hành vi)

- [x] 1.1 Tạo `server/jobs.mjs` với `createJobStore({ file })`, chuyển `jobs`, `startJob`, `persist`, `saveQueue` và `runningTasks` từ `index.mjs` sang, kèm `job.completion` và trường `origin` mặc định `'ui'`. `index.mjs` dùng lại store này. Xác minh: `node --test test/server.test.mjs` pass, và `/api/jobs` trả đúng cấu trúc cũ cộng thêm `origin`.
- [x] 1.2 Tạo `server/actions.mjs` với `createActions({ jobs, getSettings, dataDir })`. Chuyển logic `/api/status`, `/api/debug-state`, `/api/debug` vào `status()`, `debugState()`, `setDebug()`. Chuyển phần sau khi nhận file của `/api/symbols` vào `uploadSymbols({ appId, file, ownsFile, origin })`. Các route chỉ còn gọi lại các hàm này. Xác minh: toàn bộ `npm test` pass, và thêm test đơn vị `test/actions.test.mjs` cho `uploadSymbols` với `ownsFile: false` để chứng minh file gốc không bị xóa (dùng Firebase CLI giả như `smoke.cjs`).
- [x] 1.3 Thêm `origin` vào meta phiên perf (tên `source` đã được dùng cho object nguồn đo): `sessions.start({ …, origin })` lưu `meta.origin`, và `publicMeta` trả trường này ra. Xác minh: thêm case trong `test/perf-session.test.mjs`, và phiên cũ không có `origin` vẫn đọc được.

## 2. Cấu hình MCP và bảo vệ endpoint

- [x] 2.1 Tạo `server/mcp/config.mjs`:
  - Đọc/ghi `<dataDir>/mcp.json` (`enabled`, `token`, `allow.control`, `allow.external`), tự tạo token 32 byte ở lần đọc đầu, ghi với mode `0o600` trên POSIX.
  - Có `rotateToken()` và `checkToken()` dùng `timingSafeEqual`.

  Xác minh bằng `test/mcp-config.test.mjs`: mặc định tắt, token bền vững qua hai lần khởi tạo, token sai/độ dài khác trả false, rotate làm token cũ mất hiệu lực.
- [x] 2.2 Tạo `server/mcp/discovery.mjs`:
  - Ghi/xóa `~/.devkit/mcp-endpoint.json` (cho phép ghi đè bằng `DEVKIT_MCP_DISCOVERY`).
  - Chỉ xóa khi `instance` trong file trùng với instance hiện tại.

  Xác minh bằng test: tiến trình A không xóa file mà tiến trình B đã ghi đè.
- [x] 2.3 Thêm `GET/POST /api/mcp` trong `index.mjs`:
  - POST cần `x-devkit-token` và kiểm tra kiểu từng trường.
  - Khi bật/tắt hoặc rotate thì cập nhật file khám phá.
  - `stopServer()` gọi bước dọn file khám phá.

  Xác minh: thêm case trong `test/server.test.mjs` cho POST thiếu token UI (403), bật MCP (file khám phá xuất hiện) và dừng server (file bị xóa). Lưu `/api/settings` không làm mất `mcp.json`.

## 3. Giao thức MCP qua HTTP

- [x] 3.1 Tạo `server/mcp/catalog.mjs`, file thuần dữ liệu:
  - `PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26']`.
  - Mảng định nghĩa 16 tool theo design mục 9: tên, nhóm, mô tả tiếng Việt mở đầu bằng nhóm, `inputSchema`, annotations.
  - Định nghĩa resource template.

  Xác minh bằng test: tên tool là duy nhất, mỗi tool có đúng một nhóm và annotation khớp nhóm (đọc thì `readOnlyHint: true`; `symbols_upload` thì `openWorldHint: true`).
- [x] 3.2 Tạo `server/mcp/protocol.mjs`, xử lý một message JSON-RPC:
  - `initialize` (thương lượng phiên bản), `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`.
  - Notification trả 202; method lạ trả `-32601`; JSON hỏng trả `-32700`; batch bị từ chối.
  - Kiểm tra nhóm quyền trước khi gọi handler, sau đó ghi nhật ký hoạt động (vòng 50, che `zip_path`/`note`, trạng thái `ok`/`error`/`denied`).

  Xác minh bằng `test/mcp-protocol.test.mjs` dùng handler giả.
- [x] 3.3 Gắn route `/mcp` vào `index.mjs`, nằm ngoài nhánh `/api/`, theo thứ tự Host → Origin → MCP bật → Bearer. Giới hạn body 64 KB; GET và DELETE trả 405. Xác minh bằng test tích hợp (spawn server như `server.test.mjs`):
  - Origin lạ trả 403 dù đúng token.
  - MCP tắt trả 403 kèm thông báo hướng dẫn.
  - Sai token trả 401.
  - `initialize` hợp lệ trả `serverInfo.name === 'devkit'` và version của `package.json`.

## 4. Tool và resource

- [x] 4.1 Tạo `server/mcp/tools.mjs` gắn handler cho catalog, kèm helper `resolveDevice(platform, device?)` (1 thiết bị thì dùng luôn; nhiều thiết bị hoặc không có thiết bị thì trả lỗi kèm danh sách) và helper chuyển lỗi `perfError` thành kết quả `isError` giữ `code` cùng `help`. Xác minh bằng test: mọi tool trong catalog có handler và ngược lại; `resolveDevice` đúng ở 3 trường hợp 0, 1 và 2 thiết bị.
- [x] 4.2 Viết handler `devkit_status`, `debugview_get`, `debugview_set`, `debugview_clear`. Hai tool set/clear dùng `actions.setDebug({ origin: 'mcp' })` và chờ `job.completion`. Xác minh bằng test dùng ADB giả (script Node in ra giá trị `getprop` tương ứng): set thành công trả `job_id`, `getprop` lệch trả lỗi xác nhận, package `abc; rm -rf /` bị từ chối và không tạo job.
- [x] 4.3 Viết handler `symbols_upload`:
  - Kiểm tra đường dẫn tuyệt đối, file tồn tại, không phải thư mục, đuôi `.zip`, kích thước ≤ 1 GB và `validateZip`.
  - Gọi `actions.uploadSymbols({ ownsFile: false, origin: 'mcp' })`.

  Xác minh bằng test: các trường hợp đường dẫn sai không tạo job; khi đang có job chạy thì trả lỗi kèm `job_id` của job đó; file gốc còn nguyên sau khi job xong (Firebase CLI giả).
- [x] 4.4 Viết handler `jobs_list` (mặc định 20, không kèm log) và `job_get` (`tail_lines` mặc định 100, tối đa 1000, báo khi log bị cắt). Xác minh bằng test có job log 5000 dòng.
- [x] 4.5 Viết handler `perf_list_apps`, `perf_start` (`origin: 'mcp'`), `perf_marker`, `perf_stop` và `perf_live`. `perf_live` chỉ trả giá trị mới nhất, trung bình 10 giây gần nhất và marker. Xác minh bằng test dùng `mock-adapter`: start/marker/stop qua MCP tạo phiên có `meta.origin === 'mcp'`; start lần hai khi đang ghi trả lỗi và không dừng phiên cũ; kết quả `perf_live` không chứa mảng mẫu.
- [x] 4.6 Viết handler `perf_sessions`, `perf_summary` (dùng `meta.summary` và `sessionInsights`, từ chối khi phiên đang ghi) và `perf_compare` (mean/p95/max, chênh lệch tuyệt đối và %, metric chỉ có ở một phiên, cảnh báo khác nền tảng). Xác minh bằng test với hai phiên tạo từ `mock-adapter` có số liệu biết trước.
- [x] 4.7 Viết handler `config_read`:
  - Parse JSON/TOML rồi che khóa nhạy cảm; với `codex-auth` thì che mọi giá trị lá.
  - File parse lỗi thì không trả nội dung thô.

  Xác minh bằng test với `CLAUDE_CONFIG_DIR`/`CODEX_HOME` trỏ tới thư mục tạm có `primaryApiKey`, `OPENAI_API_KEY` và token lồng nhau.
- [x] 4.8 Viết handler resource `devkit://perf/session/{id}` và `devkit://jobs/{id}/log` cùng `resources/list` (tối đa 20 + 20). Xác minh bằng test đọc log job đầy đủ dạng `text/plain`; URI lạ trả lỗi.

## 5. Cầu nối stdio

- [x] 5.1 Tạo `server/mcp-bridge.mjs`:
  - Đọc stdin theo dòng, mỗi message đọc lại file khám phá rồi POST kèm Bearer với timeout 180 giây, ghi phản hồi ra stdout.
  - Khi Devkit không sẵn sàng: tự trả `initialize`, `ping`, `tools/list` (từ catalog) và `resources/list` (rỗng); `tools/call` và `resources/read` trả `isError` kèm hướng dẫn.
  - Log chẩn đoán chỉ ghi ra stderr.

  Xác minh bằng `test/mcp-bridge.test.mjs`:
  - Spawn cầu nối khi chưa có server: `initialize`/`tools/list` thành công, `tools/call` báo "Devkit chưa chạy…", stdout chỉ chứa JSON hợp lệ.
  - Spawn cùng server thật: `tools/call devkit_status` thành công.
  - Đổi file khám phá sang server mới giữa chừng thì lời gọi kế tiếp đi tới server mới.
- [x] 5.2 Kiểm tra cầu nối chạy được bằng Electron. Thêm vào `scripts/check-electron.mjs` (hoặc `desktop/smoke.cjs`) bước chạy `<electron> server/mcp-bridge.mjs` với `ELECTRON_RUN_AS_NODE=1`, gửi `initialize` và nhận phản hồi. Xác minh: `npm run electron:smoke` pass.

## 6. Giao diện Cài đặt và nhãn nguồn

- [x] 6.1 Thêm hàm dựng lệnh kết nối ở server, trả trong `GET /api/mcp`:
  - Lệnh `claude mcp add devkit --scope user …`.
  - Khối TOML `[mcp_servers.devkit]` cho Codex.
  - URL HTTP kèm header cho phần "Nâng cao".
  - Hỗ trợ cả hai trường hợp Electron (`DEVKIT_NODE_EXECUTABLE`, `ELECTRON_RUN_AS_NODE=1`, đường dẫn `app.asar.unpacked`) và mã nguồn (`node` + đường dẫn tuyệt đối). Đường dẫn có khoảng trắng và dấu `\` phải được quote/escape đúng cho shell và TOML.

  Xác minh bằng test đơn vị với đường dẫn `C:\Users\Tên Có Dấu\AppData\Local\Programs\devkit\Devkit.exe`.
- [x] 6.2 Thêm mục MCP vào `#settings-view` (`public/index.html`, `public/app.js`, `public/styles.css`):
  - Công tắc bật MCP và hai nhóm quyền.
  - Ô lệnh Claude Code/Codex có nút Sao chép.
  - Nút Tạo lại token có xác nhận.
  - Bảng hoạt động tự làm mới mỗi 5 giây khi đang mở.
  - Ẩn khi `webMode`; dùng được ở giao diện sáng/tối và màn hình nhỏ.

  Xác minh: chạy `npm start`, bật MCP, sao chép lệnh, chạy lệnh trong Claude Code, gọi `devkit_status` và thấy dòng mới trong bảng hoạt động.
- [x] 6.3 Hiện badge "MCP" cho job có `origin === 'mcp'` trong Lịch sử thao tác và cho phiên có `origin === 'mcp'` trong danh sách phiên perf. Xác minh: tạo job qua MCP và thấy badge; `history.json` cũ không có `origin` vẫn hiển thị bình thường.
- [x] 6.4 Thêm mục "MCP cho Claude Code và Codex" vào `README.md`, gồm: bật trong Cài đặt, lệnh kết nối, danh sách tool theo nhóm quyền, lưu ý bảo mật (token, file khám phá) và việc chạy lại lệnh khi đổi nơi cài. Xác minh: `node --test test/readme.test.mjs` pass.

## 7. Kiểm tra tích hợp

- [ ] 7.1 Chạy `npm test` trên Windows và xác nhận toàn bộ pass.
- [ ] 7.2 Kiểm tra end-to-end với bản cài Electron trên Windows:
  - Kết nối Claude Code và Codex bằng lệnh trong Cài đặt.
  - Với một thiết bị Android thật: `devkit_status` → `debugview_set` → `perf_start` → `perf_marker` → `perf_stop` → `perf_summary`.
  - Kiểm tra lỗi nhóm quyền khi công tắc đang tắt.
  - Thoát Devkit thì agent nhận thông báo "Devkit chưa chạy…"; mở lại ở cổng khác thì agent dùng tiếp được mà không cấu hình lại.
  - Ghi kết quả vào mô tả PR. Bước nào chưa làm được (ví dụ macOS) thì ghi "chưa chạy".

## Workflow follow-up

- Bump phiên bản 1.4.0 và viết ghi chú release hướng dẫn bật MCP sau khi merge.
- Archive change sau khi review xong.
