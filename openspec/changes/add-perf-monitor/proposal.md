# Proposal

## Why

Hiện tại muốn đo CPU, RAM và FPS của Dancing Road trên iPhone, team phải mở Xcode (Instruments/Debug Gauges). Việc này chậm, chỉ làm được trên máy Mac có Xcode, và kết quả không lưu lại để so giữa các build. Tài liệu [PerfScope-Technical-Design.md](../../../docs/PerfScope-Technical-Design.md) đã mô tả cách đo trên thiết bị thật mà không cần Xcode, qua developer services (pymobiledevice3). Devkit đã có sẵn khung chạy lệnh local, quản lý ADB và giao diện tiếng Việt, nên đây là nơi phù hợp nhất để đưa phần lõi của PerfScope vào cho Developer/QC dùng hằng ngày. Thứ tự ưu tiên là iOS trước, Android sau.

## What Changes

- Thêm công cụ mới **Đo hiệu năng** (Performance Monitor) vào thanh điều hướng và trang Tổng quan của Devkit.
- Thêm lớp adapter nền tảng trong backend Node, gồm một interface chung cho iOS và Android. Mỗi adapter tự khai báo metric nào được hỗ trợ.
- **iOS (ưu tiên, làm trước):** gọi CLI `pymobiledevice3` do người dùng tự cài để:
  - nhận iPhone/iPad qua USB, kèm model và phiên bản iOS;
  - kiểm tra Trust, Developer Mode và tunnel, kèm hướng dẫn xử lý khi thiếu;
  - liệt kê app, resolve đúng PID theo bundle ID;
  - đo `process.cpu` và `process.memory.footprint`, cùng `display.fps` nếu thiết bị hỗ trợ.
  - Không cần Xcode, không cần jailbreak, không tự động chạy sudo hay yêu cầu quyền admin.
- **Android (sau iOS):** dùng ADB sẵn có để đo CPU của process, bộ nhớ PSS và FPS khung hình của package. Các metric này mang key riêng, không gộp với metric iOS có định nghĩa khác.
- Phiên đo (session):
  - Start/Stop; mỗi metric có timestamp riêng.
  - Ghi nhận gap khi mất kết nối, không nội suy và không thay bằng 0.
  - Tự kết thúc khi process đổi PID hoặc app thoát.
  - Có marker thủ công, mặc định: Start Gameplay, Load Scene, Show Ads, Return Home, Background, Custom.
- Dashboard realtime: thẻ hiện giá trị hiện tại/trung bình/đỉnh, biểu đồ đường 60–300 giây vẽ bằng SVG/canvas tự viết (không thêm dependency), trạng thái stale/N/A kèm lý do.
- Tóm tắt phiên gồm số mẫu hợp lệ, coverage, min/max, mean, median và p95 (ghi rõ là percentile theo mẫu). Danh sách phiên đã lưu cho phép mở lại và xóa. Xuất CSV dạng long format và JSON có `schemaVersion`. File xuất không chứa UDID/serial đầy đủ và chống formula injection.
- Lưu phiên dưới dạng file JSON trong thư mục dữ liệu local `.local/perf-sessions/`, không dùng SQLite, để giữ nguyên nguyên tắc Devkit không có dependency runtime. Phiên bị gián đoạn do server dừng được đánh dấu `interrupted`.
- Cài đặt thêm: đường dẫn `pymobiledevice3` (hoặc Python), chu kỳ lấy mẫu, thời gian chờ reconnect.

**Ngoài phạm vi change này:** so sánh baseline/candidate và cảnh báo theo ngưỡng (FR08), metric P2 (network, GPU, thermal, energy), xctrace, Unity SDK, import phiên, cloud sync, nhiều thiết bị hoặc nhiều phiên đồng thời.

## Capabilities

### New Capabilities
- `perf-monitor/device-setup`: Phát hiện thiết bị iOS/Android, kiểm tra điều kiện (công cụ, Trust, Developer Mode, tunnel, ADB), báo capability theo từng metric, liệt kê app và resolve process.
- `perf-monitor/live-session`: Vòng đời một phiên đo: start/stop, lấy mẫu từng metric, gap/stale, đổi PID, marker và hiển thị dashboard realtime.
- `perf-monitor/session-records`: Lưu phiên local, phục hồi phiên bị gián đoạn, tóm tắt thống kê, lịch sử, xóa và xuất CSV/JSON an toàn.

### Modified Capabilities
<!-- Chưa có spec hiện hữu trong openspec/specs/; các tính năng cũ của Devkit không đổi hành vi. -->

## Impact

- **Backend:** thêm module `server/perf/`, gồm adapter iOS, adapter Android, session manager, storage và phần thống kê. Thêm các route `/api/perf/*` trong `server/index.mjs`. Mở rộng `resolveTools` để tìm `pymobiledevice3`. Dùng lại `execute`, `stopCommands` và cơ chế tracking subprocess. `stopServer` phải dừng phiên đo và flush dữ liệu.
- **Frontend:** thêm `public/perf-ui.js` (cùng `public/perf-tools.js` cho thống kê/biểu đồ thuần), section mới trong `public/index.html`, view mới trong `public/app.js`, style trong `public/styles.css`, và đăng ký asset trong danh sách phục vụ tĩnh.
- **Dependency ngoài (người dùng tự cài):** Python 3 + `pymobiledevice3` cho iOS. Trên Windows cần driver Apple Mobile Device (iTunes/Apple Devices). iOS 17+ cần tunnel. Devkit chỉ phát hiện và hướng dẫn, không đóng gói Python. Android dùng ADB đang có.
- **Kiểm thử:** thêm test `node --test` cho parser output CLI (dùng fixtures), thống kê, export CSV/JSON, vòng đời session có mock adapter, và kiểm tra API. Chưa có thiết bị thật thì báo "not run" cho hardware gate.
- **Tài liệu:** cập nhật README (mục Đo hiệu năng, yêu cầu cài pymobiledevice3, giới hạn theo loại build như TestFlight/App Store).
