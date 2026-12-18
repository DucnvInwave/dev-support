# Perf Monitor — PoC và hardware check

Ghi kết quả kiểm chứng trên thiết bị thật cho change `add-perf-monitor` (tasks nhóm 1, 7.1, 8.2, 8.3). Không đánh dấu pass khi chưa chạy thật.

**Trạng thái (18/12/2026):** iOS trên **Windows + iPad** đã chạy thật. iOS trên macOS và Android: **not run**.

## 1. Môi trường iOS (task 1.1)

| Mục | Windows (đã chạy) | macOS |
|---|---|---|
| Hệ điều hành máy tính | Windows 11 Pro 10.0.26300 | not run |
| Python | 3.15.3 (Python install manager, `%LOCALAPPDATA%\Python\bin`, không có `py.exe`) | not run |
| pymobiledevice3 | 11.78.1 | not run |
| Thiết bị | iPad 10 (`iPad13,18`), iPadOS 17.4.1 (21E236) | not run |
| Loại build Dancing Road | 3.4.3 (26121513), cài từ store/TestFlight — chưa xác định loại | not run |
| Transport / tunnel | USB qua driver Apple; tunnel iOS 17+ do pymobiledevice3 tự mở ("no-root userspace tunnel"), **không cần quyền Administrator**, không cần `tunneld` | not run |

## 2. Capability matrix iOS (task 1.1)

Đã kiểm chứng trên build cài từ App Store/TestFlight của Dancing Road (không debuggable).

| Metric | Kết quả | Nguồn | Ghi chú |
|---|---|---|---|
| process.cpu | Supported | `sysmon` → `cpuUsage` | % của 1 nhân, có thể vượt 100%. Dancing Road: 45–49% khi chơi |
| process.memory.footprint | Supported | `sysmon` → `physFootprint` (bytes) | Dancing Road: ~624 MiB |
| display.fps | Supported (toàn màn hình) | `graphics` → `CoreAnimationFramesPerSecond` | FPS toàn hệ thống, không riêng app. Màn hình đứng yên thì 0. Dancing Road: trung vị 59, tối đa 60 |

Chưa so với Xcode Debug Gauges (cần máy Mac).

## 3. Lệnh CLI đã kiểm chứng (task 1.3)

Gọi bằng `<python> -m pymobiledevice3 …`. Log `INFO` và lỗi in ra **stderr**, dữ liệu in ra **stdout**. Chọn thiết bị bằng `--udid <UDID>`.

| Lệnh | Output | Thời gian |
|---|---|---|
| `usbmux list` | JSON array (`UniqueDeviceID`, `DeviceName`, `DeviceClass`, `ProductType`, `ProductVersion`, `ConnectionType`) | ~1 s |
| `lockdown info --udid U` | JSON object | ~1 s |
| `amfi developer-mode-status --udid U` | `true` / `false` | ~1 s |
| `apps list -t User --udid U` | JSON object theo bundle id (`CFBundleDisplayName`, `CFBundleShortVersionString`, `CFBundleVersion`) | ~1 s |
| `developer dvt process-id-for-bundle-id --udid U <bundle>` | một số PID, `0` nếu app không chạy | ~2 s |
| `developer dvt sysmon process monitor process --udid U -f pid=<PID> -k pid -k cpuUsage -k physFootprint --choose first` | NDJSON, ~2 dòng/giây (Devkit giảm về theo chu kỳ cài đặt) | dòng đầu sau ~4–6 s |
| `developer dvt graphics --udid U` | NDJSON, 1 dòng/giây | dòng đầu sau ~2–4 s |

Lệnh `developer dvt fps` trong design D1 không có ở bản này; dùng `developer dvt graphics`.

Mã lỗi đã quan sát (fixtures trong `test/fixtures/perf/ios/`):

| Tình huống | stderr | Mã Devkit |
|---|---|---|
| App thoát khi đang stream | `Selected process exited: pid=…` | `APP_NOT_RUNNING` → phiên kết thúc `APP_EXITED` |
| PID không tồn tại khi mở stream | `Failed to find a process matching the given filters` (exit 2) | `APP_NOT_RUNNING` |
| UDID không có | `Device not found: usbmux has no device matching udid …` (exit 1) | `DEVICE_DISCONNECTED` / `DEVICE_NOT_FOUND` |

Chưa quan sát được: chưa Trust, Developer Mode tắt, rút cáp giữa phiên. Ánh xạ các trường hợp này trong `server/perf/ios-parse.mjs` dựa trên tên lỗi của pymobiledevice3, chưa kiểm chứng.

`PYTHON_MIN` giữ 3.9. `PMD3_PIN` để trống (lệnh cài không ghim phiên bản); bản đã kiểm chứng là 11.78.1.

## 4. Fixtures (tasks 1.2, 7.1)

`test/fixtures/perf/ios/`: `usbmux-list.json`, `apps-list.json`, `sysmon-monitor.jsonl` (có một dòng hỏng và một dòng log), `graphics.jsonl`, `stderr-*.txt`. UDID là giá trị giả, đã xóa tên máy và đường dẫn người dùng. Android: chưa có fixture.

## 5. Hardware check (tasks 8.2, 8.3)

| Kiểm tra | iOS (macOS) | iOS (Windows) | Android |
|---|---|---|---|
| Phiên đo qua API: start → marker → stop | not run | **pass** (SpringBoard, 22 s, 59 mẫu) | not run |
| Phiên 10 phút, coverage CPU/RAM ≥ 95% | not run | not run | not run |
| Rút/cắm cáp tạo gap, không ghi 0 | not run | not run | not run |
| Crash app → `PID_CHANGED` / `APP_EXITED` | not run | not run (chỉ thấy stderr khi app thoát) | not run |
| Stop ≤ 5 giây | not run | **pass** (< 1 s) | not run |
| So median bộ nhớ với Xcode Debug Gauges | not run | — | — |

Ghi chú: coverage của phiên ngắn bị kéo xuống vì 4–6 giây đầu chờ tunnel vẫn tính vào thời lượng phiên.

## Chỉ số phụ (kiểm tra 18-12-2026)

Cùng máy Windows, iPad 10 (iPadOS 17.4.1), pymobiledevice3 11.78.1. Adapter thật chạy 25 giây, gắn vào SpringBoard (PID 33):

| Chỉ số | Lệnh | Kết quả |
|---|---|---|
| `gpu.utilization` | `developer dvt graphics` (trường `Device Utilization %`) | 28 mẫu, 0–55% |
| `device.battery.temperature` | `diagnostics battery monitor` (`Temperature` / 100) | 29 mẫu, 29,50–29,59 °C |
| `device.battery.level` | như trên (`CurrentCapacity`) | 29 mẫu, 92% |
| `process.threads` | `sysmon ... -k threadCount` | 25 mẫu, 13 luồng |
| sự kiện `battery.charging` | như trên (`IsCharging`) | 1 sự kiện: không sạc |

`diagnostics battery monitor` đi qua lockdown nên không cần tunnel, khoảng 1 mẫu/giây; nhiệt độ pin chỉ đổi sau vài chục giây.

Không dùng:
- `developer dvt energy`: các trường `energy.*.cost` không có tài liệu, giá trị nhảy giữa -10 và 990 khi máy đứng yên.
- `developer dvt condition`: dùng để giả lập trạng thái nhiệt, không đọc được trạng thái thật.
- Nhiệt độ CPU/GPU: iOS không cung cấp qua USB.

## Android (kiểm tra 18-12-2026)

Windows, ADB 1.0.41, Redmi Note 11 (2201117TG, Android 13, Snapdragon 680), Dancing Road 3.4.4 (Unity). Fixture đã bỏ serial: `test/fixtures/perf/android/`.

| Nguồn | Lệnh | Kết quả |
|---|---|---|
| CPU, số luồng | `/proc/<pid>/stat` + dòng đầu `/proc/stat` | Đọc được không cần root. CPU 65–183% (game dùng nhiều nhân) |
| PSS | `dumpsys meminfo --local <pid>` | ~0,15 s mỗi lần đọc; 760–900 MB |
| FPS | `dumpsys SurfaceFlinger --latency 'SurfaceView[<pkg>/<activity>](BLAST)#N'` | Khớp tính tay: 59,8–59,9 FPS khi chơi |
| GPU | `/sys/class/kgsl/kgsl-3d0/gpubusy` | Đọc được (Adreno); 66–95% |
| Nhiệt độ/mức pin, sạc | `dumpsys battery` | 28–36,5 °C, 27–28%, đang sạc |
| Trạng thái nhiệt | `dumpsys thermalservice` | `Thermal Status: 0` |

Phát hiện quan trọng:
- **`dumpsys meminfo <pid>` (không có `--local`) làm game đứng hình 167–200 ms mỗi lần đọc.** Đọc mỗi 1,5 s trong lúc chơi: FPS dao động 36–42 ↔ 60. Với `--local`, FPS giữ 59,8–59,9 và không có khung hình trễ quá 34 ms.
- Quảng cáo toàn màn hình (Unity Ads `FullScreenWebViewDisplay`, Pangle `TTFullScreenExpressVideoActivity`) chạy trong activity riêng; SurfaceView của game bị hủy. Adapter chọn lại layer đang vẽ và ghi sự kiện.
- `dumpsys SurfaceFlinger --latency` với layer không còn tồn tại chỉ trả về dòng chu kỳ làm tươi màn hình.
- MIUI chặn `input keyevent` qua ADB khi chưa bật "USB debugging (Security settings)"; Devkit không cần quyền này.

Phiên 30 giây qua giao diện: CPU 34 mẫu, PSS 19 mẫu, FPS 34 mẫu, coverage 95–99%, Stop < 1 s. Chưa chạy: phiên 10 phút, rút/cắm cáp, app crash trên Android.
