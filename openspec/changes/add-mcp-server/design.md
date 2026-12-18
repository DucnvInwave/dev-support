# Design

## Context

- `server/index.mjs` là một HTTP server thuần Node và không có dependency. Danh sách `jobs`, hàm `startJob` và các thao tác status, DebugView, symbols đều viết thẳng trong handler của từng route. Muốn MCP dùng chung các thao tác này thì phải tách chúng ra trước.
- Dịch vụ perf (`createPerfService`) đã được tách thành module riêng. MCP gọi thẳng `perf.sessions` và `perf.storage`, không đi qua HTTP.
- Cổng không cố định:
  - Electron chọn cổng trong khoảng 3210–3259; nếu hết cổng thì lấy cổng ngẫu nhiên (`desktop/runtime.cjs`), rồi ghi `desktop-port.txt` vào thư mục home của desktop.
  - Khi chạy `npm start`, cổng lấy từ `PORT`, mặc định 3210.
- `POST /api/settings` dựng lại toàn bộ object `settings` từ input, nên mọi khóa mới đặt trong `settings.json` sẽ mất ở lần lưu tiếp theo.
- Bản Electron chạy backend bằng `utilityProcess`. Biến `DEVKIT_NODE_EXECUTABLE` chứa đường dẫn file thực thi Electron. Thư mục `server/**` được unpack khỏi asar.
- Giao diện có `webMode` (khi không chạy trên localhost), lúc đó các chức năng local bị ẩn.

## Goals / Non-Goals

**Goals:**
- MCP và giao diện đi qua cùng một đường thực thi, nên hành vi, kiểm tra đầu vào và thông báo lỗi giống hệt nhau.
- Người dùng chỉ cấu hình agent một lần. Sau đó đổi cổng hay mở lại Devkit đều không cần sửa cấu hình.
- Kết quả trả về gọn để không làm tràn ngữ cảnh của agent.

**Non-Goals:**
- Không hỗ trợ luồng SSE từ server (GET `/mcp`), notification chủ động hay sampling/elicitation.
- Không hỗ trợ nhiều phiên MCP có trạng thái riêng. Server chạy ở chế độ stateless.
- Không theo đuổi việc tương thích với mọi phiên bản giao thức MCP cũ hơn mức đã chọn bên dưới.

## Decisions

### 1. MCP nằm trong tiến trình server, không chạy tiến trình riêng
Endpoint `/mcp` được thêm vào server hiện có, và module `server/mcp/` nhận các dependency qua tham số: `{ actions, jobs, perf, getSettings, appVersion }`.
- *Phương án đã cân nhắc:* chạy MCP độc lập và gọi thẳng các module. Phương án này bị loại vì sẽ có hai bộ quản lý jobs/perf tranh nhau một thiết bị, trong khi người dùng đã chốt rằng MCP chỉ chạy khi Devkit đang mở.

### 2. Tách thao tác dùng chung khỏi route
- Thêm `server/jobs.mjs`, gồm `createJobStore({ file })`. Module này chứa danh sách jobs, `start(type, title, command, task, { origin })`, `running()`, `persist` và `runningTasks`, kèm promise `completion` cho từng job.
- Thêm `server/actions.mjs`, gồm `createActions({ jobs, getSettings, dataDir })` với các hàm:
  - `status()`
  - `debugState(serial)`
  - `setDebug({ serial, packageName, enabled, origin })`
  - `uploadSymbols({ appId, file, ownsFile, origin })`
- Các route HTTP giữ nguyên đầu ra hiện tại và chỉ gọi lại những hàm trên.
- Với `uploadSymbols`:
  - `ownsFile: true` được dùng cho file tạm mà giao diện upload lên; file này bị xóa sau khi xong như hiện nay.
  - `ownsFile: false` được dùng cho MCP, và file của người dùng không bao giờ bị xóa.
- *Phương án đã cân nhắc:* MCP tự gọi lại `/api/*` qua HTTP. Phương án này bị loại vì phải giả token UI và thêm một vòng mạng không cần thiết.

### 3. Giao thức: Streamable HTTP, chỉ dùng POST, stateless, tự viết
- `POST /mcp` nhận một message JSON-RPC (không nhận batch) và trả về `application/json`.
  - Notification (message không có `id`) nhận phản hồi 202 với body rỗng.
  - `GET /mcp` trả 405, đúng như đặc tả cho phép.
  - `DELETE /mcp` trả 405.
- Các method được hỗ trợ:
  - `initialize`, `ping`
  - `tools/list`, `tools/call`
  - `resources/list`, `resources/templates/list`, `resources/read`
  - Các method khác trả lỗi `-32601`.
- `protocolVersion`: nếu client gửi một phiên bản nằm trong danh sách hỗ trợ (`2025-06-18`, `2025-03-26`) thì trả lại đúng phiên bản đó; nếu không thì trả `2025-06-18`.
- Không cấp `Mcp-Session-Id`, và mỗi request được xử lý độc lập.
- Giới hạn body 64 KB cho mỗi request.
- *Phương án đã cân nhắc:* `@modelcontextprotocol/sdk`. Phương án này bị loại vì phá nguyên tắc không có dependency, và phần giao thức cần dùng chỉ khoảng 200 dòng.
- *Hệ quả:* không đẩy được `tools/list_changed`. Vì vậy `tools/list` luôn trả đủ tool, và quyền được kiểm tra lúc gọi tool (xem spec `mcp/tool-catalog`).

### 4. Cấu hình MCP lưu trong `mcp.json`, có API riêng
- File `<dataDir>/mcp.json` có dạng `{ enabled: false, token, allow: { control: false, external: false } }`.
  - Token gồm 32 byte ngẫu nhiên dạng hex, được tạo ở lần đọc đầu tiên.
  - Trên POSIX, file được ghi với mode `0o600`.
- API:
  - `GET /api/mcp` trả về cấu hình, lệnh kết nối và nhật ký hoạt động.
  - `POST /api/mcp` cập nhật `enabled` và `allow`, hoặc nhận `{ rotateToken: true }`. Request này cần `x-devkit-token` như các API ghi khác.
- Cấu hình được giữ trong bộ nhớ và đọc lại trên mỗi request `/mcp`, nên thay đổi có hiệu lực ngay.
- *Phương án đã cân nhắc:* thêm khóa vào `settings.json`. Phương án này bị loại vì `POST /api/settings` ghi đè toàn bộ object.

### 5. Thứ tự kiểm tra trên `/mcp`
1. Kiểm tra Host: dùng đúng logic hiện có.
2. Nếu có header `Origin` mà không trùng origin Devkit thì trả 403.
3. Nếu MCP đang tắt thì trả 403 kèm hướng dẫn.
4. Nếu Bearer token sai thì trả 401, so sánh bằng `timingSafeEqual` trên buffer cùng độ dài.

Route `/mcp` nằm ngoài nhánh `/api/`, nên không bị yêu cầu `x-devkit-token`.

### 6. File khám phá đặt ở vị trí cố định theo người dùng
- Đường dẫn là `~/.devkit/mcp-endpoint.json` (dùng `os.homedir()`), có thể ghi đè bằng `DEVKIT_MCP_DISCOVERY`.
- Nội dung là `{ url, token, pid, instance, version, startedAt }`, trong đó `instance` là một nonce ngẫu nhiên mỗi lần server khởi động.
- Thời điểm ghi:
  - Khi `listen` xong và MCP đang bật.
  - Khi người dùng bật MCP.
  - Khi người dùng tạo lại token.
- Thời điểm xóa: khi tắt MCP hoặc trong `stopServer()`, và chỉ xóa nếu `instance` trong file trùng với instance của tiến trình hiện tại.
- Lý do đặt ở `~` thay vì thư mục dữ liệu: thư mục dữ liệu khác nhau giữa bản Electron (`%LOCALAPPDATA%\Devkit\data` hoặc `userData`) và bản `npm start` (`.local`), trong khi cầu nối cần một chỗ cố định.
- *Phương án đã cân nhắc:* cầu nối tự quét các cổng 3210–3259. Phương án này bị loại vì chậm, không lấy được token và có thể nhầm sang server khác.

### 7. Cầu nối stdio: `server/mcp-bridge.mjs`
- Cầu nối đọc từng dòng JSON từ stdin. Với mỗi message, nó đọc lại file khám phá, POST tới `url` kèm Bearer token và ghi phản hồi ra stdout trên một dòng.
- Timeout cho mỗi request là 180 giây, vì `perf_start` và `debugview_set` có thể chờ ADB khá lâu.
- Khi Devkit không chạy (không có file, `ECONNREFUSED`, timeout, 401 hoặc 403):
  - `initialize`, `ping`, `tools/list` và `resources/list` do cầu nối tự trả lời. `tools/list` lấy từ `server/mcp/catalog.mjs`, chính là file server dùng, nên agent vẫn thấy đủ tool.
  - `tools/call` và `resources/read` trả kết quả `isError: true` với thông báo hướng dẫn.
- Thông báo chẩn đoán chỉ ghi ra stderr. Ngoài `node:*`, cầu nối chỉ import `./mcp/catalog.mjs`, là file thuần dữ liệu và không kéo theo module server nào khác.
- *Phương án đã cân nhắc:* chỉ dùng HTTP trực tiếp. Phương án này bị loại vì URL thay đổi theo cổng, và Codex cũng như các client cũ hỗ trợ stdio ổn định hơn.

### 8. Chạy cầu nối mà không cần cài Node
Lệnh kết nối được dựng ở server, dựa trên `DEVKIT_NODE_EXECUTABLE` và `DEVKIT_ELECTRON`:

| Môi trường | Lệnh |
|---|---|
| **Electron** | `command` là file thực thi Devkit, `args` là `[<resources>/app.asar.unpacked/server/mcp-bridge.mjs]`, `env` là `ELECTRON_RUN_AS_NODE=1` |
| **Mã nguồn** | `command` là `node`, `args` là `[<repo>/server/mcp-bridge.mjs]` |

Ví dụ cho Claude Code:

```
claude mcp add devkit --scope user -e ELECTRON_RUN_AS_NODE=1 -- "<Devkit.exe>" "<…>/mcp-bridge.mjs"
```

Ví dụ cho Codex (khối thêm vào `~/.codex/config.toml`):

```toml
[mcp_servers.devkit]
command = "<Devkit.exe>"
args = ["<…>/mcp-bridge.mjs"]
env = { ELECTRON_RUN_AS_NODE = "1" }
```

Ngoài ra có phần "Nâng cao" hiện URL HTTP trực tiếp kèm header Bearer, dành cho người cố định cổng.

### 9. Danh sách tool khai báo tập trung
- `server/mcp/catalog.mjs` là file thuần dữ liệu, export mảng `{ name, group, description, inputSchema, annotations }` cùng `PROTOCOL_VERSIONS`.
- `server/mcp/tools.mjs` gắn `handler` vào từng tên tool trong catalog. Test kiểm tra mọi tool trong catalog đều có handler và ngược lại.
- Mô tả tool viết bằng tiếng Việt và mở đầu bằng nhóm quyền, ví dụ "[Điều khiển] Bật Firebase DebugView…".
- `handler` trả về object. Lớp giao thức chuyển object này thành `content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]` kèm `structuredContent`.
- Phân nhóm:

| Nhóm | Tool |
|---|---|
| Đọc | `devkit_status`, `debugview_get`, `jobs_list`, `job_get`, `perf_list_apps`, `perf_live`, `perf_sessions`, `perf_summary`, `perf_compare`, `config_read` |
| Điều khiển | `debugview_set`, `debugview_clear`, `perf_start`, `perf_marker`, `perf_stop` |
| Gửi ra ngoài | `symbols_upload` |

### 10. Chi tiết theo tool
- **Chọn thiết bị:** dùng hàm chung `resolveDevice(platform, device?)`.
  - Với Android, dùng `adb devices -l` và chỉ lấy thiết bị ở trạng thái `device`.
  - Với iOS, dùng `perf` adapter.
  - Nếu chỉ có đúng 1 thiết bị thì dùng luôn; nếu có nhiều hơn thì trả lỗi kèm danh sách.
- **`debugview_set`/`debugview_clear`:** gọi `actions.setDebug` rồi `await job.completion`, sau đó trả về `{ job_id, serial, package }`. Nếu job lỗi thì trả lỗi kèm phần cuối log.
- **`perf_live`:** dùng `sessions.snapshot(0, 0)` rồi rút gọn ở server, chỉ giữ giá trị mới nhất và trung bình của các mẫu trong 10 giây cuối cho mỗi metric, cộng với marker.
- **`perf_summary`:** dùng `meta.summary` (đã có sẵn khi phiên kết thúc) và `sessionInsights()` từ `public/perf-tools.js`. Hàm này chạy được trên server vì `session.mjs` đã import file này.
- **`perf_compare`:** tính trên `meta.summary` của hai phiên, không đọc mẫu thô.
- **`config_read`:**
  - Dùng `readConfigFile`, sau đó parse JSON/TOML (dùng `public/toml-tools.js` với TOML) và đệ quy che giá trị của các khóa khớp `/token|key|secret|password|auth|credential|cookie/i`.
  - Riêng `codex-auth` thì che mọi giá trị lá.
  - Nếu parse thất bại, trả về thông báo "File không đúng định dạng, không hiển thị để tránh lộ bí mật" thay vì nội dung thô.
- **Nguồn:** job có thêm trường `origin: 'ui' | 'mcp'`. Meta phiên perf cũng có `origin`, truyền qua `start({ …, origin })`. Không dùng tên `source` vì meta phiên đã có `source` dạng object `{ adapter, tool, devkit }`. Dữ liệu cũ không có trường này thì coi là `ui`.

### 11. Nhật ký hoạt động
- Nhật ký là một mảng vòng 50 phần tử trong bộ nhớ, không lưu xuống đĩa: `{ at, tool, status: 'ok'|'error'|'denied', args }`.
- `args` được che các trường `zip_path` (chỉ giữ tên file) và `note` (cắt còn 80 ký tự).
- `GET /api/mcp` trả về nhật ký này, và giao diện tự làm mới mỗi 5 giây khi đang mở trang MCP Server.

### 12. Giao diện
- MCP có trang riêng `#mcp-view` (menu AI → **MCP Server**), không nằm trong Cài đặt, và bị ẩn khi `webMode`. Trang gồm:
  - Công tắc bật MCP và hai công tắc nhóm quyền.
  - Ô lệnh Claude Code / Codex, mỗi ô có nút Sao chép.
  - Nút Tạo lại token, có hộp thoại xác nhận.
  - Bảng hoạt động.
- Cuối trang là danh sách tool theo nhóm quyền (mô tả, tham số, câu ví dụ) và resource, lấy từ `toolGuide()` trong `catalog.mjs` qua `GET /api/mcp`. Câu ví dụ nằm trong `EXAMPLES`, chỉ dùng cho giao diện và không gửi cho agent.
- Lịch sử thao tác và danh sách phiên perf hiện badge "MCP" khi `origin === 'mcp'`.

## Risks / Trade-offs

- **[Rủi ro] Mọi tiến trình chạy dưới cùng user đều đọc được token trong file khám phá.**
  → Chấp nhận được. Tiến trình đó vốn đã đọc được `settings.json` và chạy được `adb` trực tiếp. Mục tiêu phòng vệ ở đây là trình duyệt, DNS rebinding và user khác, đã được xử lý bằng Origin/Host, quyền file và MCP mặc định tắt.
- **[Rủi ro] Đường dẫn Devkit.exe thay đổi sau khi cài lại ở chỗ khác, khiến cấu hình agent hỏng.**
  → Bản cài per-user của NSIS và `/Applications` trên macOS giữ đường dẫn cố định qua các lần tự cập nhật. Mục MCP hiện lệnh với đường dẫn hiện tại, và README ghi chú cần chạy lại lệnh khi chuyển nơi cài.
- **[Rủi ro] `ELECTRON_RUN_AS_NODE` bị tắt bởi fuse của Electron trong tương lai.**
  → Thêm test smoke chạy cầu nối bằng file thực thi đã đóng gói. Nếu bật fuse `RunAsNode=false` thì phải chuyển sang tham số CLI riêng của main process.
- **[Đánh đổi] Không có notification hay SSE.**
  → Agent phải hỏi lại `job_get` hoặc `perf_live`. Điều này phù hợp với job chạy lâu, và mô tả tool có hướng dẫn agent poll thưa.
- **[Rủi ro] Agent đặt marker hoặc dừng phiên mà người dùng đang ghi tay.**
  → Hai thao tác này thuộc nhóm điều khiển, mặc định tắt. Phiên có ghi nguồn, và nhật ký hoạt động hiển thị mọi lời gọi.
- **[Rủi ro] Việc tách `jobs`/`actions` khỏi `index.mjs` làm hỏng hành vi API hiện có.**
  → Làm bước tách riêng trước, chạy toàn bộ `test/server.test.mjs` và `perf-api.test.mjs` để không thay đổi đầu ra API.
- **[Rủi ro] Phiên bản giao thức MCP thay đổi.**
  → Danh sách phiên bản hỗ trợ được đặt ở một hằng số, và test gửi `initialize` với phiên bản lạ để kiểm tra hành vi fallback.

## Migration Plan

- Không cần migrate dữ liệu:
  - Thiếu `mcp.json` thì coi như MCP tắt.
  - Job và phiên cũ không có `origin` thì coi là `ui`.
- Phát hành trong một bản minor (1.4.0). Ghi chú release hướng dẫn bật MCP và chạy lệnh kết nối.
- Rollback: tắt MCP trong Cài đặt, hoặc gỡ `devkit` khỏi cấu hình agent. Bản cũ bỏ qua `mcp.json` và trường `origin`.

## Open Questions

- Có cần thêm resource `devkit://perf/session/{id}/samples.csv` để agent tự phân tích mẫu thô ở giai đoạn sau không? Việc này không ảnh hưởng đến thiết kế hiện tại.
