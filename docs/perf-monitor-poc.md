# Perf Monitor — PoC và hardware check

Ghi kết quả kiểm chứng trên thiết bị thật cho change `add-perf-monitor` (tasks nhóm 1, 7.1, 8.2, 8.3). Không đánh dấu pass khi chưa chạy thật.

**Trạng thái: NOT RUN.** Tới ngày 17/12/2026, máy phát triển chưa có Python và chưa kết nối iPhone hoặc thiết bị Android nào. Mọi kết quả dưới đây đều chưa có.

## 1. Môi trường iOS (task 1.1)

| Mục | Giá trị |
|---|---|
| macOS / Windows version | not run |
| Chip máy tính | not run |
| Python | not run |
| pymobiledevice3 (bản pin) | not run |
| iPhone model / iOS build | not run |
| Loại build Dancing Road | not run |
| Transport / tunnel | not run |

## 2. Capability matrix iOS (task 1.1)

| Metric | Development | Ad Hoc | TestFlight | App Store | Ghi chú |
|---|---|---|---|---|---|
| process.cpu | Unknown | Unknown | Unknown | Unknown | not run |
| process.memory.footprint | Unknown | Unknown | Unknown | Unknown | not run |
| display.fps | Unknown | Unknown | Unknown | Unknown | not run |

## 3. Lệnh CLI đã kiểm chứng (task 1.3)

Điền cú pháp đúng của bản đã pin sau khi chạy thử. Các lệnh dưới đây lấy từ design D1 và **chưa được kiểm chứng**:

```text
pymobiledevice3 usbmux list
pymobiledevice3 lockdown info
pymobiledevice3 amfi developer-mode-status
pymobiledevice3 apps list
pymobiledevice3 developer dvt proclist
pymobiledevice3 developer dvt sysmon process monitor ...   (CPU + physFootprint, 1s)
pymobiledevice3 developer dvt fps
```

Cần ghi lại: tùy chọn chọn UDID, tùy chọn tunnel/tunneld, định dạng output (JSON/NDJSON), đơn vị, cadence, mã lỗi khi chưa Trust, khi Developer Mode tắt, khi thiếu tunnel và khi rút cáp.

Sau khi có kết quả, cập nhật `PYTHON_MIN` và `PMD3_PIN` trong `server/perf/ios-tools.mjs`.

## 4. Fixtures (tasks 1.2, 7.1)

Lưu output thô đã xóa UDID/serial/tên máy vào `test/fixtures/perf/ios/` và `test/fixtures/perf/android/`. Hiện chưa có fixture.

## 5. Hardware check (tasks 8.2, 8.3)

| Kiểm tra | iOS (macOS) | iOS (Windows) | Android |
|---|---|---|---|
| Phiên 10 phút, coverage CPU/RAM ≥ 95% | not run | not run | not run |
| Rút/cắm cáp tạo gap, không ghi 0 | not run | not run | not run |
| Crash app → `PID_CHANGED` / `APP_EXITED` | not run | not run | not run |
| Stop ≤ 5 giây | not run | not run | not run |
| So median bộ nhớ với Xcode Debug Gauges | not run | — | — |
