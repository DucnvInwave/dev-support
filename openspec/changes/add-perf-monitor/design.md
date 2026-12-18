# Design

## Context

Devkit gồm một server Node (`server/index.mjs`, `server/tools.mjs`) và giao diện tĩnh JS thuần (`public/*.js`), được bọc trong Electron (`desktop/`). Devkit không có dependency runtime, chạy trên cả Windows và macOS.

Các cơ chế sẵn có:
- Chạy lệnh ngoài bằng `execute()`, gồm `spawn` không shell, timeout, tracking để `stopCommands()` dọn khi tắt.
- Tìm công cụ bằng `resolveTools()`.
- Bảo vệ API bằng kiểm tra Host/Origin và token `X-Devkit-Token` cho request ghi.
- Lưu dữ liệu trong `DEVKIT_DATA_DIR` (mặc định `.local/`).
- UI theo mô hình `data-view` + `views` trong `public/app.js`, mỗi công cụ lớn có module riêng (`csv-ui.js`, `json-ui.js`).
- Hệ thống job (`startJob`) chỉ dành cho lệnh ngắn và chặn khi đã có job chạy, nên không hợp với luồng đo dài.

Bản thiết kế PerfScope gốc (Electron+React, collector Python NDJSON, SQLite) được rút gọn để vừa với Devkit. Xem proposal.md (Why) và các spec trong `specs/perf-monitor/`.

## Goals / Non-Goals

**Goals:**
- Đo iOS không cần Xcode, dùng CLI `pymobiledevice3` người dùng tự cài làm transport. Android dùng ADB sẵn có.
- Một interface adapter chung, để thêm nền tảng hoặc metric mà không phải sửa session/UI.
- Giữ Devkit không có dependency runtime. Phần lõi xử lý (parser, thống kê, export) là hàm thuần, test được không cần thiết bị.

**Non-Goals:**
- Không viết collector Python riêng, không đóng gói Python/pymobiledevice3 vào bộ cài.
- Không dùng SQLite, React hay ECharts.
- Không hỗ trợ đa phiên, so sánh/alert, metric P2, xctrace (đã nêu trong proposal).

## Decisions

### D1. Node gọi trực tiếp CLI `pymobiledevice3` thay vì collector Python NDJSON riêng
Backend spawn các lệnh `pymobiledevice3` (bằng argv, không shell) rồi parse stdout. Các lệnh dự kiến:
- `usbmux list`
- `lockdown info`
- `amfi developer-mode-status`
- `apps list`
- `developer dvt proclist`
- `developer dvt sysmon process monitor …` cho CPU/RAM
- `developer dvt graphics` cho FPS (trường `CoreAnimationFramesPerSecond`, FPS toàn màn hình; bản 11.78.1 không có `dvt fps`)

Cú pháp, tùy chọn chọn UDID/tunnel và định dạng output **phải được xác minh trên bản đã pin** ở bước PoC, và lưu lại fixtures.

- *Vì sao:* tránh phải viết, phân phối và quản lý thêm một tiến trình Python có protocol riêng. Devkit đã gọi CLI ngoài (adb, firebase) theo đúng mô hình này.
- *Phương án khác:* collector Python NDJSON như tài liệu mục 7. Phương án này mạnh hơn (một kết nối DVT dùng chung, ít lần spawn) nhưng phải đóng gói Python và tốn công đáng kể. Có thể chuyển sang sau mà không đổi spec, vì session manager chỉ làm việc qua interface adapter (D2).
- Phát hiện công cụ: Cài đặt `pmd3Path` → `pymobiledevice3` trên PATH → `python3 -m pymobiledevice3` / `py -m pymobiledevice3` (Windows). Kết quả có dạng `{ file, prefixArgs }` để luôn spawn bằng argv.

### D1b. Kiểm tra Python trước khi dùng adapter iOS
Thứ tự dò tìm:
- **Windows:** `py -3 --version` → `python --version` → `python3 --version`.
- **macOS:** `python3 --version` → `python --version`.
- Đường dẫn `pmd3Path` trong Cài đặt (nếu có) được ưu tiên trước.

Cách xử lý kết quả:
- Chỉ chấp nhận khi output khớp `Python 3.x.y`. Lối tắt Microsoft Store (`%LOCALAPPDATA%\Microsoft\WindowsApps\python.exe`) thoát lỗi hoặc không in phiên bản, nên tự động bị coi là chưa có Python.
- Sau đó chạy `<python> -m pymobiledevice3 version` (timeout 15 giây) để lấy phiên bản package.
- Mức Python tối thiểu và phiên bản `pymobiledevice3` lấy từ hằng số đã pin sau PoC.
- Lệnh cài gợi ý dùng đúng trình Python vừa phát hiện, để tránh cài nhầm vào một Python khác.
- Kết quả không cache khi người dùng bấm Kiểm tra lại.
- Nếu đã có Python nhưng PATH của tiến trình Devkit chưa cập nhật, thông báo nhắc khởi động lại Devkit (giống cách xử lý Java hiện có).

### D2. Interface adapter nền tảng
Mỗi adapter (`server/perf/ios-adapter.mjs`, `server/perf/android-adapter.mjs`) cung cấp các hàm:
- `listDevices()`
- `checkDevice(id)` → danh sách điều kiện + capability theo metric
- `listApps(id)`
- `resolveProcess(id, bundleId)`
- `startStreams(ctx, onSample, onEvent)` → handle có `stop()`

Mỗi metric là một stream độc lập với lifecycle riêng:
- iOS: một tiến trình sysmon cho CPU+RAM, một tiến trình FPS.
- Android: vòng lặp poll.

Adapter chuẩn hóa mẫu về dạng chung `{metric, scope, pid, value, unit, quality, source, tMono}`. Session manager chịu trách nhiệm `seq`, `elapsedMs` và timestamp UTC.

Metric key theo nền tảng, không ép cùng tên:

| Nền tảng | Metric | Nguồn |
|---|---|---|
| iOS | `process.cpu` | sysmontap, kèm nhãn convention gốc |
| iOS | `process.memory.footprint` | bytes |
| iOS | `display.fps` | |
| Android | `process.cpu` | delta `/proc/<pid>/stat` so với `/proc/stat`, quy ước % của một core, ghi nhãn |
| Android | `process.memory.pss` | `dumpsys meminfo --local <pid>`, KB → bytes. Bản không có `--local` bắt app tự dump và làm game đứng hình ~0,2 s mỗi lần đọc (đo trên Redmi Note 11) |
| Android | `surface.fps` | `dumpsys SurfaceFlinger --latency` cho layer `SurfaceView[...](BLAST)` của app (đã xác minh với Unity, Android 13); khi quảng cáo che game thì đo layer đang vẽ và ghi sự kiện |

### D3. Live data: client poll 1 Hz thay vì SSE/WebSocket
UI gọi `GET /api/perf/live?after=<seq>` mỗi giây và nhận các mẫu/sự kiện mới cùng trạng thái phiên. Server giữ ring buffer 300 giây trong bộ nhớ.
- *Vì sao:* giống cách UI đang poll `/api/jobs`. Kết nối dài sẽ cản `server.closeAllConnections()`/`stopServer()` và CSP. Tần suất 1 Hz đủ cho yêu cầu cập nhật biểu đồ.
- *Phương án khác:* SSE. Độ trễ thấp hơn nhưng phải xử lý thêm reconnect, token và shutdown.

Các route `/api/perf/*`:
- `GET devices`, `GET check?device=`, `GET apps?device=`, `GET resolve?device=&bundle=`
- `POST start`, `POST stop`, `POST marker`
- `GET live`
- `GET sessions`, `GET session?id=`, `DELETE session?id=`
- `GET export?id=&format=csv|json`

Request ghi dùng token như hiện có. Đầu vào được validate bằng regex, dùng lại `validPackage`, thêm `validIosId` và `validSessionId` (UUID).

### D4. Lưu trữ: thư mục JSON/NDJSON mỗi phiên, không dùng SQLite
`DATA_DIR/perf-sessions/<uuid>/` gồm:
- `session.json`: metadata + trạng thái + summary, ghi atomic bằng file tạm rồi rename;
- `samples.ndjson`, `events.ndjson`: append theo batch mỗi 1–5 giây.

Khi khởi động, các phiên có `status: "recording"` được chuyển thành `interrupted`. Dòng NDJSON cuối bị cắt dở thì bỏ qua khi đọc.

- *Vì sao:* giữ Devkit không có dependency runtime và không cần native module trong Electron. Một phiên 30 phút, 3 metric ở 1 Hz là khoảng 5.400 dòng, đọc lại toàn bộ để tính summary vẫn rẻ.
- *Phương án khác:* `node:sqlite`. Vẫn còn experimental trên Node 20 và khác nhau giữa các phiên bản Electron nên loại.

Khóa thiết bị lưu dạng `sha256(udid/serial)` cắt ngắn. Model/OS lưu dạng văn bản. Không ghi UDID đầy đủ vào file hoặc log.

### D5. Phần tính toán thuần đặt ở `public/perf-tools.js`
Gồm thống kê (mean, median, p95 theo mẫu, coverage giới hạn hold 2x cadence), export CSV/JSON và downsample min/max cho biểu đồ. Đây là các hàm thuần, server import để tính summary/export, UI import để vẽ, test chạy trực tiếp bằng `node --test` (tương tự `csv-tools.js`).

### D6. Biểu đồ SVG tự viết
`perf-ui.js` vẽ polyline SVG cho từng metric. Khoảng gap tách thành nhiều đoạn, marker là vạch dọc. Màu cố định theo metric, dùng biến CSS cho cả theme sáng và tối.
- *Vì sao:* tối đa 300 điểm cho mỗi metric thì SVG đủ nhẹ, không cần thư viện, hợp CSP `script-src 'self'`.

### D7. Tunnel iOS 17+: phát hiện và hướng dẫn, không tự tạo
Devkit ưu tiên dùng tunnel/tunneld do người dùng đã chạy (ví dụ `pymobiledevice3 remote tunneld`, cần quyền admin). Khi không có tunnel thì báo `TUNNEL_FAILED` kèm lệnh gợi ý theo hệ điều hành. Devkit không tự chạy sudo/UAC và không kill tunnel không do nó tạo, đúng theo mục 8 và 12 của tài liệu.

### D8. Xử lý lỗi, timeout, đổi PID
- Mỗi lệnh kiểm tra có timeout 15 giây; thiết lập developer services có timeout 60 giây.
- Session manager theo dõi thời điểm mẫu cuối của từng stream. Quá 3 chu kỳ thì phát `stream.gap` và chuyển Degraded; quá `reconnectTimeoutMs` (mặc định 30 giây) thì kết thúc `interrupted`.
- Cứ 5 giây (và khi stream lỗi) re-resolve PID theo bundle ID. PID khác thì kết thúc phiên với `PID_CHANGED`.
- Stream tự restart tiến trình con khi bị thoát giữa chừng, nhưng chỉ khi cùng PID.
- Mã lỗi dùng tập trong tài liệu mục 8, kèm thông báo tiếng Việt.

### D9. Tích hợp vòng đời server
`stopServer()` gọi `perfSessions.stop({ reason: 'shutdown' })` trước `stopCommands()`. Tiến trình con của stream được spawn qua một biến thể của `execute` có tracking, để `stopCommands()` dọn được cả khi stop thất bại.

## Risks / Trade-offs

- [Output và tham số CLI `pymobiledevice3` thay đổi giữa các phiên bản] → Ghi bản đã kiểm chứng vào README. Parser chịu được trường thừa hoặc thiếu và test bằng fixtures. Khi gặp output lạ thì báo `PROTOCOL_ERROR` với gợi ý cài đúng bản, không đoán giá trị.
- [Spawn nhiều tiến trình Python tốn tài nguyên và khởi động chậm] → Mỗi stream dùng một tiến trình chạy dài (monitor/fps), không spawn mỗi giây. Chỉ các lệnh kiểm tra mới spawn ngắn hạn.
- [iOS trên Windows: driver Apple, tunnel iOS 17+ cần quyền admin] → Báo capability `unknown` hoặc `unsupported` kèm hướng dẫn. macOS là nền tảng được kiểm chứng trước. Không tuyên bố hỗ trợ Windows khi chưa test thật.
- [Bản build TestFlight/App Store có thể không cho đo (không có get-task-allow)] → Capability theo loại build ghi `unknown` cho tới khi xác minh, README nêu rõ giới hạn.
- [Android: FPS Unity qua SurfaceFlinger không ổn định giữa các hãng/phiên bản] → `surface.fps` mặc định `unknown`, hiển thị N/A nếu không đọc được layer. CPU và bộ nhớ vẫn hoạt động.
- [Poll `dumpsys meminfo` tốn kém] → Chu kỳ bộ nhớ Android tối thiểu 2 giây, chất lượng ghi `ok` kèm cadence thực.
- [Không có thiết bị thật trong CI] → Dùng mock adapter và fixtures cho CI. Hardware gate ghi "not run" cho tới khi test tay trên iPhone/Android thật.
- [Polling 1 Hz có thể làm trễ hiển thị stale] → Trạng thái stale được tính ở server và trả kèm mỗi lần poll, đáp ứng yêu cầu ≤3 giây.

## Migration Plan

Đây là tính năng mới, không thay đổi dữ liệu cũ. `settings.json` được bổ sung thêm khóa `pmd3Path` và `perf` (interval, reconnectTimeout) có giá trị mặc định. Settings cũ thiếu khóa thì dùng mặc định. Route `POST /api/settings` phải chấp nhận settings không có khóa mới để không làm hỏng client cũ. Muốn rollback chỉ cần gỡ view và route. Thư mục `perf-sessions/` để nguyên được.

## Open Questions

- Bản `pymobiledevice3` cụ thể để pin và ghi vào README. Chốt sau PoC trên iPhone thật; không ảnh hưởng spec.
- Quy ước CPU của sysmontap (% của tổng hay của một core). Hiển thị nhãn gốc cho tới khi xác minh.
- Tên layer SurfaceView của Unity trên các thiết bị Android test. Xác minh khi làm adapter Android.
