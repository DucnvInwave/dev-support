# Tasks

## 1. PoC iOS và fixtures (gate trước khi viết adapter thật)

- [ ] 1.1 Trên macOS với iPhone thật: cài `pymobiledevice3`, chạy `usbmux list`, `lockdown info`, `amfi developer-mode-status`, `apps list`, `developer dvt proclist`, lệnh sysmon process monitor (CPU+physFootprint, 1s) và `developer dvt fps` với Dancing Road. Ghi lại phiên bản thư viện, iOS, chip, loại build và transport/tunnel. Xác minh bằng bảng capability Supported/Unsupported/Unknown cho từng metric, lưu vào `docs/perf-monitor-poc.md`. Nếu chưa có thiết bị thì ghi "not run".
- [ ] 1.2 Lưu output thô đã xóa UDID/tên máy thành fixtures trong `test/fixtures/perf/ios/`, gồm các trường hợp: bình thường, thiếu trường, dòng hỏng, lỗi tunnel, rút cáp. Xác minh fixtures không chứa UDID đầy đủ (grep chuỗi 25/40 ký tự hex).
- [x] 1.3 Ghi phiên bản `pymobiledevice3` đã kiểm chứng và cú pháp chọn UDID/tunnel vào `docs/perf-monitor-poc.md`. Xác minh các lệnh dùng trong design D1 đều có trong file.

## 2. Lõi tính toán thuần (`public/perf-tools.js`)

- [x] 2.1 Tạo hàm validate/chuẩn hóa mẫu: loại NaN/Infinity/thiếu trường, giữ nguyên giá trị gốc, đổi bytes → MiB chỉ ở bước hiển thị. Xác minh bằng `test/perf-tools.test.mjs`.
- [x] 2.2 Tạo hàm summary theo metric: valid count, coverage (hold tối đa 2x cadence, cap 100%), min/max/mean/median/p95 theo mẫu, duration, không tính gap là 0. Xác minh bằng test có kịch bản phiên 100s mất 20s cho coverage ≈ 80%.
- [x] 2.3 Tạo export CSV long format (escape RFC 4180, chống formula injection cho text người dùng nhập) và JSON (`schemaVersion`, metadata, events, samples), cùng hàm làm sạch tên file. Xác minh bằng test round-trip JSON và test marker `=HYPERLINK(...)`.
- [x] 2.4 Tạo hàm downsample min/max giữ spike và hàm tách đoạn theo gap cho biểu đồ. Xác minh bằng unit test.

## 3. Session manager và lưu trữ (`server/perf/`)

- [x] 3.1 Tạo `server/perf/storage.mjs`: thư mục `perf-sessions/<uuid>/`, ghi `session.json` atomic (tmp + rename), append `samples.ndjson`/`events.ndjson` theo batch, đọc bỏ dòng cuối hỏng, xóa phiên, validate session id dạng UUID. Xác minh bằng `test/perf-storage.test.mjs`: path traversal bị từ chối, dòng cuối hỏng được bỏ qua.
- [x] 3.2 Thêm phục hồi khi khởi động: phiên `recording` → `interrupted`. Xác minh bằng test tạo phiên dở rồi khởi tạo lại storage.
- [x] 3.3 Tạo `server/perf/session.mjs` làm việc qua interface adapter (design D2):
  - chỉ một phiên tại một thời điểm; gán `seq`/`elapsedMs` monotonic/UTC; ring buffer 300 giây;
  - phát hiện stale/gap sau 3 chu kỳ, chuyển Degraded, timeout reconnect (mặc định 30s) → `interrupted`;
  - re-resolve PID 5s/lần, đổi PID → kết thúc với `PID_CHANGED`;
  - marker (gợi ý + Custom ≤100 ký tự); Stop idempotent ≤5s; báo `STORAGE_FAILED` khi ghi đĩa lỗi.

  Xác minh bằng `test/perf-session.test.mjs` dùng mock adapter và fake timers cho từng scenario của spec live-session.
- [x] 3.4 Tạo mock adapter có nhãn rõ "mock". Chỉ bật khi đặt biến môi trường `DEVKIT_PERF_MOCK=1`, không xuất hiện trong live mode. Xác minh bằng test: không có biến thì mock không được đăng ký.

## 4. Adapter iOS (ưu tiên)

- [x] 4.1 Mở rộng `resolveTools` trong `server/tools.mjs` để tìm `pymobiledevice3` theo thứ tự Cài đặt `pmd3Path` → PATH → `python3 -m` / `py -m`, trả về `{ file, prefixArgs }`. Validate đường dẫn như các path hiện có. Xác minh bằng test trong `test/tools.test.mjs`.
- [x] 4.1b Tạo hàm kiểm tra Python cho iOS theo design D1b:
  - dò `py -3`/`python`/`python3`, parse `Python 3.x.y`, loại lối tắt Microsoft Store;
  - kiểm tra phiên bản tối thiểu, kiểm tra `-m pymobiledevice3 version`;
  - trả checklist kèm lệnh cài theo hệ điều hành và trình Python đã phát hiện;
  - không cache khi Kiểm tra lại.

  Xác minh bằng test trong `test/perf-ios.test.mjs` với runner giả cho từng scenario: chưa có Python, lệnh python giả, Python cũ, thiếu package, đủ điều kiện.
- [ ] 4.2 Tạo `server/perf/ios-adapter.mjs`:
  - `listDevices`, `checkDevice`: Trust, Developer Mode, tunnel, ánh xạ mã lỗi `TRUST_REQUIRED`/`DEVELOPER_MODE_REQUIRED`/`TUNNEL_FAILED`/`DEVICE_LOCKED` kèm hướng dẫn tiếng Việt và lệnh tunnel gợi ý theo OS;
  - capability theo metric.

  Không chạy sudo hoặc kill tunnel ngoài. Xác minh bằng `test/perf-ios.test.mjs` với fixtures nhóm 1.
- [x] 4.3 Thêm `listApps` và `resolveProcess` theo bundle ID: từ chối khi không có process (`APP_NOT_RUNNING`) hoặc khi kết quả mơ hồ. Xác minh bằng test với fixture proclist có tên trùng.
- [x] 4.4 Thêm `startStreams`: một tiến trình chạy dài cho sysmon (CPU + `process.memory.footprint`), một cho `display.fps`. Parse từng dòng, giữ nhãn quy ước CPU, restart stream khi thoát giữa chừng nhưng chỉ khi cùng PID, dừng sạch qua tracking của `stopCommands`. Xác minh bằng test parser với fixtures và test stop với tiến trình giả (script Node in ra fixture).

## 5. API backend

- [x] 5.1 Thêm các route `/api/perf/*` vào `server/index.mjs` theo design D3. Request ghi dùng token. Validate `device`/`bundle`/`id`/`format`. Export đặt `Content-Disposition` với tên file đã làm sạch. Xác minh bằng mở rộng `test/server.test.mjs` với `DEVKIT_PERF_MOCK=1`: start → live → marker → stop → export CSV/JSON → delete, và các yêu cầu không token, id không hợp lệ bị từ chối.
- [x] 5.2 Mở rộng `POST /api/settings` thêm `pmd3Path` và `perf.intervalMs` (500–10000), `perf.reconnectTimeoutMs` (5000–120000). Thiếu khóa thì dùng mặc định. Xác minh bằng test lưu settings cũ không có khóa mới vẫn thành công.
- [x] 5.3 Gọi dừng phiên đo trong `stopServer()` trước `stopCommands()`. Xác minh bằng test (mở rộng `test/desktop-shutdown.test.mjs` hoặc test server): tắt server khi đang ghi mock thì phiên được lưu với trạng thái kết thúc.

## 6. Giao diện Đo hiệu năng

- [x] 6.1 Thêm nav item, thẻ trên trang Tổng quan, mục `views.perf` trong `public/app.js`, `section#perf-view` trong `public/index.html`. Đăng ký `/perf-ui.js` và `/perf-tools.js` trong danh sách asset của server. Xác minh bằng test server tải được hai asset và trang chứa "Đo hiệu năng".
- [x] 6.2 Màn hình Thiết lập trong `public/perf-ui.js`:
  - danh sách thiết bị có nhãn iOS/Android và ID rút gọn;
  - checklist điều kiện kèm hướng dẫn + Thử lại; bảng capability (N/A + lý do);
  - chọn app có tìm kiếm, hiện PID/version;
  - Start chỉ bật khi đủ điều kiện.

  Xác minh thủ công với `DEVKIT_PERF_MOCK=1` ở theme sáng/tối và màn hình hẹp.
- [x] 6.3 Màn hình Live:
  - thẻ metric (hiện tại/trung bình/đỉnh/chất lượng, nhãn "display FPS"), biểu đồ SVG 60–300s có khoảng gap và vạch marker;
  - đồng hồ, trạng thái Recording/Degraded, Add Marker, Stop;
  - poll `/api/perf/live` 1 Hz, dừng poll khi rời view.

  Xác minh thủ công với mock: ngắt luồng mock thì UI hiện "Mất dữ liệu" trong ≤3s, không nối đường qua gap.
- [x] 6.4 Màn hình Tóm tắt và Lịch sử: bảng thống kê theo metric (ghi chú "percentile theo mẫu"), danh sách sự kiện, lọc theo nền tảng/thiết bị/app/build, mở lại, xóa có xác nhận, nút xuất CSV/JSON, ô ghi chú kịch bản test. Xác minh thủ công với mock, và xác minh file xuất mở được trong Excel mà không chạy công thức.
- [x] 6.5 Thêm trường `pymobiledevice3` path và chu kỳ lấy mẫu/thời gian chờ reconnect vào màn hình Cài đặt. Xác minh thủ công: lưu, tải lại, giá trị được giữ.
- [ ] 6.6 Cập nhật README: mục "Đo hiệu năng" (cài Python + `pymobiledevice3` bản đã pin, driver Apple trên Windows, tunnel iOS 17+ và việc người dùng tự chạy với quyền admin, giới hạn TestFlight/App Store, ý nghĩa display FPS, vị trí lưu phiên). Xác minh các lệnh trong README khớp `docs/perf-monitor-poc.md`.

## 7. Adapter Android (sau iOS)

- [x] 7.1 Thu output thật (hoặc ghi "not run") của `/proc/<pid>/stat`, `/proc/stat`, `dumpsys meminfo <pkg>`, `dumpsys SurfaceFlinger --list`/`--latency` với Dancing Road, lưu fixtures đã xóa serial vào `test/fixtures/perf/android/`. Xác minh fixtures không chứa serial đầy đủ.
- [x] 7.2 Tạo `server/perf/android-adapter.mjs`:
  - `listDevices`/`checkDevice` dùng ADB đang có (`unauthorized`/`offline` → hướng dẫn);
  - `listApps` (`pm list packages`), `resolveProcess` (`pidof`, từ chối khi nhiều PID).

  Xác minh bằng `test/perf-android.test.mjs` với fixtures.
- [x] 7.3 Thêm streams Android:
  - `process.cpu` từ delta `/proc`, kèm nhãn quy ước;
  - `process.memory.pss` (KB → bytes, chu kỳ ≥2s);
  - `surface.fps` qua SurfaceFlinger với capability `unknown`/N/A khi không đọc được layer.

  Xác minh bằng test parser và test session với adapter Android dùng fixtures.
- [x] 7.4 Cập nhật README phần Android (metric PSS khác footprint iOS, giới hạn FPS với Unity). Xác minh nội dung khớp capability trong adapter.

## 8. Kiểm tra tích hợp

- [x] 8.1 Chạy `npm test` và `npm run electron:smoke`. Xác minh cả hai đều pass.
- [ ] 8.2 Hardware check iOS trên macOS: phiên 10 phút với Dancing Road có CPU/RAM coverage ≥95%; rút/cắm cáp tạo gap; crash app tạo `PID_CHANGED`; Stop ≤5s; so median bộ nhớ với Xcode Debug Gauges cùng kịch bản. Ghi kết quả (hoặc "not run") vào `docs/perf-monitor-poc.md`. Không đánh dấu pass nếu chưa chạy thật.
- [ ] 8.3 Hardware check Android tương tự 8.2 trên một thiết bị thật, cùng một lần thử iOS trên Windows nếu có driver/tunnel. Ghi kết quả hoặc "not run" vào `docs/perf-monitor-poc.md`.

## 9. Chỉ số phụ cho game

- [x] 9.1 iOS: thêm GPU (từ `dvt graphics`), nhiệt độ và mức pin (`diagnostics battery monitor`, kèm sự kiện cắm/rút sạc), số luồng (`sysmon -k threadCount`); chỉ số phụ không bắt buộc cho phiên. Xác minh: chạy adapter thật trên iPad 10 (iPadOS 17.4.1) 25 giây, đủ 7 chỉ số, 0 mẫu lỗi; test fixture `battery-monitor.jsonl`.
- [x] 9.2 Làn biểu đồ, thẻ live, đơn vị CSV theo từng chỉ số và mục "Nhận xét nhanh" trong chi tiết phiên. Xác minh: test `sessionInsights`, ảnh chụp giao diện với dữ liệu mock.
- [x] 9.3 Android: chỉ số phụ GPU (kgsl, chỉ Qualcomm), nhiệt độ/mức pin và sự kiện sạc (`dumpsys battery`), trạng thái nhiệt (`dumpsys thermalservice`), số luồng (`/proc`). PSS đọc bằng `dumpsys meminfo --local` để không làm game khựng. FPS tự chuyển sang layer đang vẽ và ghi sự kiện khi quảng cáo che game. Xác minh: `test/perf-android.test.mjs` (fixture thật + adb giả), phiên 30 giây qua giao diện trên Redmi Note 11 với Dancing Road.
