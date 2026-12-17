# PerfScope — Technical Design & Implementation Plan

> Version 1.0 | 17/12/2026 | Status: Proposed — chưa kiểm chứng trên thiết bị thật

## 1. Product overview

PerfScope là desktop tool chạy local để Developer và QA đo hiệu năng ứng dụng/game iOS trên thiết bị thật, lưu phiên kiểm thử và phát hiện performance regression giữa các build. Đối tượng đầu tiên: Dancing Road. Không yêu cầu jailbreak, không yêu cầu tích hợp SDK vào game cho các metric cấp hệ điều hành được hỗ trợ.

**Quyết định thiết kế:** MVP ưu tiên macOS + USB + một thiết bị/một ứng dụng/một phiên tại một thời điểm. Windows được đưa vào phase riêng sau khi xác minh driver, pairing và tunnel. Không yêu cầu mở giao diện Xcode; Xcode CLI là backend tùy chọn cho deep profiling. Không cam kết mọi bản App Store/TestFlight đều cung cấp đầy đủ metric.

## 2. Requirements & scope

| ID | Requirement | Priority |
|---|---|---|
| FR01 | Detect thiết bị USB, thông tin model, OS, trạng thái kết nối | P0 |
| FR02 | Hướng dẫn Trust, Developer Mode, tunnel; kiểm tra capability | P0 |
| FR03 | Liệt kê app, bundle ID, version/build nếu có; resolve PID | P0 |
| FR04 | Start/stop monitoring app đang chạy; launch tùy quyền | P0 |
| FR05 | CPU process, physical memory footprint, display FPS | P0 |
| FR06 | Dashboard realtime, min/avg/max, biểu đồ 60 giây | P0 |
| FR07 | Record session, marker thủ công, CSV/JSON export | P0 |
| FR08 | History, alert theo ngưỡng và comparison | P1 |
| FR09 | Network, threads, disk I/O, GPU, energy, thermal | P2 — capability gated |
| FR10 | xctrace recording/export; Windows support | P2 |
| FR11 | Android adapter và Unity metrics SDK tùy chọn | Future |

Ngoài phạm vi MVP: cloud sync, tài khoản, remote device farm, tự động sửa game, memory allocation stack, per-frame Unity timing, GPU counters chưa được xác minh.

### User flow

Connect iPhone → Trust/Developer Mode → kiểm tra dịch vụ → chọn app → mở app trên điện thoại → resolve PID → Start → xem dashboard/đánh dấu event → Stop → Summary → Export.

## 3. Technology stack

| Layer | Technology |
|---|---|
| Desktop | Electron, TypeScript, electron-builder |
| UI | React, Vite, Tailwind CSS, shadcn/ui, Apache ECharts |
| State | Zustand hoặc React state; chọn một, tránh hai nguồn dữ liệu |
| Collector | Python 3.x theo yêu cầu phiên bản pymobiledevice3 đã pin |
| iOS transport | pymobiledevice3, usbmux/lockdown, DVT/DTX, RSD tunnel |
| IPC | JSON Lines qua stdio; Electron preload + typed IPC |
| Storage | SQLite, migrations, transaction batch |
| Testing | pytest, Vitest, Playwright/Electron integration |
| Packaging | PyInstaller (đánh giá), electron-builder, GitHub Actions |

Pin phiên bản Electron, Python, pymobiledevice3 và lockfile sau PoC; không tự động nâng dependency trong release build. Kiểm tra license và nghĩa vụ phân phối dependency trước khi phát hành.

## 4. Architecture

```mermaid
flowchart TD
    A[iPhone / iPad] -->|USB and developer services| B[iOS Adapter]
    B --> C[Python Collector]
    C -->|NDJSON stdio| D[Electron Main]
    D --> E[(SQLite)]
    D -->|Typed IPC via preload| F[React Dashboard]
    E --> G[Report and Comparison Engine]
    G --> F
    G --> H[CSV / JSON / HTML later]
    I[xctrace optional] --> D
```

- **DeviceManager:** discovery, identity, pairing state; không đưa pairing credentials ra UI.
- **TunnelManager:** capability discovery, transport selection, ownership, cleanup; không tự ý kill tunnel của Xcode.
- **AppManager:** list installed apps, resolve bundle ID → executable → running process; không chọn PID chỉ dựa trên tên trùng.
- **MetricCollector:** async streams, normalize, timestamp, quality flags; mỗi stream có lifecycle riêng.
- **SessionManager:** snapshot metadata, start/stop, gaps, markers, summary.
- **Electron Main:** spawn collector bằng argument array (không shell), validate protocol, persistence, export.
- **Renderer:** presentation only; không truy cập USB, subprocess hoặc SQLite trực tiếp.
- **PlatformAdapter:** interface chung để bổ sung Android; không ép metric khác scope thành cùng metric.

### Repository structure

```text
perfscope/
  apps/desktop/
    src/main/{collector,ipc,storage,session,export}/
    src/preload/
    src/renderer/{pages,components,charts,stores}/
  collectors/ios/
    perfscope_ios/{device,tunnel,apps,protocol,session}/
    perfscope_ios/metrics/{sysmon,graphics}/
    tests/fixtures/
    pyproject.toml
  packages/contracts/
  packages/analysis/
  docs/
  scripts/
  tests/e2e/
  .github/workflows/
  README.md
```

## 5. Phase 0 — Technical feasibility (mandatory gate)

Thực hiện trên macOS với iPhone thật, cáp USB, thiết bị đã Trust máy tính và bật Developer Mode khi cần. Ghi lại chính xác OS/build, chip, phiên bản Python/library, signing type và transport. DVT trên iOS 17+ cần kết nối qua tunnel phù hợp; các bản CLI mới có thể tự thiết lập, tùy phiên bản và nền tảng. iOS cũ có thể cần Developer Disk Image. Không yêu cầu jailbreak.

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -U pymobiledevice3
python -m pip show pymobiledevice3
pymobiledevice3 usbmux list
pymobiledevice3 developer dvt sysmon process single --help
pymobiledevice3 developer dvt sysmon process single
```

Mở game thủ công và xác định PID đúng. Các lệnh dưới đây giả định một thiết bị và CLI hỗ trợ kết nối tự động; nếu nhiều thiết bị, dùng tùy chọn chọn UDID/transport theo `--help` của bản đã pin.

```bash
pymobiledevice3 developer dvt sysmon process monitor process \
  --filter pid=123 --key name --key cpuUsage --key physFootprint \
  --interval 1000 --duration 60000 > cpu-memory.jsonl

pymobiledevice3 developer dvt fps > fps.jsonl
```

Thay PID 123. Dừng FPS bằng Ctrl+C. Kiểm tra hai stream độc lập trước, sau đó chạy đồng thời để xác minh không tranh chấp tunnel. Nếu CLI không kết nối, đọc hướng dẫn tunnel đúng phiên bản; không tự động chạy sudo hoặc yêu cầu quyền admin toàn app. Nếu Xcode đang kết nối, thử tuần tự khi phát sinh xung đột.

**Exit gate:**
- CPU và memory có dữ liệu hợp lệ trong 10 phút; FPS display hoạt động hoặc được ghi nhận là capability chưa hỗ trợ (nếu thiếu FPS thì MVP phải ghi rõ degraded mode và chưa đạt mục tiêu FPS).
- Ghi lại raw sample thực tế, schema, units, cadence, lỗi và cách reconnect.
- Kiểm tra process restart, app background/foreground, rút cáp và stop collector.
- Đối chiếu Instruments/Debug Gauges bằng cùng app, cùng kịch bản, cùng định nghĩa metric và khoảng đo; ưu tiên các lần chạy tuần tự nếu profiling đồng thời làm thay đổi kết quả.
- Test riêng Development, Ad Hoc nếu có, TestFlight và App Store; kết quả Unknown/Supported/Unsupported cho từng metric. Không suy ra hỗ trợ từ một loại build sang loại khác.
- Đóng băng phiên bản dependency và fixtures; chỉ bắt đầu UI production sau khi gate được chấp nhận.

## 6. Metric specification

| Metric key | Source / scope | Unit | Note |
|---|---|---|---|
| process.cpu | Sysmontap / process | percent | Giữ raw, xác minh quy ước core trước khi chuẩn hóa |
| process.memory.footprint | Sysmontap physFootprint / process | bytes | Không đồng nhất với Unity heap hoặc RSS |
| display.fps | Graphics/Core Animation / display | frames/s | Không khẳng định là FPS riêng của app |
| process.threads | Sysmontap / process | count | P1, kiểm tra field |
| process.network.* | DVT network / scope verified | bytes/s | P2, delta counter theo thời gian thực |
| device.gpu.* | source TBD | TBD | P2, không giả lập giá trị |
| device.thermal | source TBD | enum | P2, cần xác minh |

Cadence MVP: CPU/RAM request 1s; FPS theo cadence nguồn (CLI hiện mô tả khoảng 1s). Timestamp mỗi observation riêng; không join bằng cách giả định cùng timestamp. CPU convention unknown phải hiện raw label và không so sánh khác backend. Memory hiển thị MiB = bytes/1048576; export raw bytes. FPS sampling 1Hz không đủ tính 1% low frame time, jank count hoặc p99 frame time. Không nội suy dữ liệu mất kết nối hoặc thay null bằng 0. Display FPS khi app không foreground phải đánh dấu context không xác định nếu không xác minh được foreground.

## 7. Collector protocol v1

NDJSON UTF-8, mỗi dòng một JSON object; stdout chỉ protocol, stderr chỉ log. Request có id, reply tương ứng id, event có sessionId khi phù hợp. Schema được chia sẻ bằng JSON Schema và validate cả hai phía.

```json
{"v":1,"type":"request","id":"r1","method":"session.start","params":{"deviceId":"dev1","bundleId":"com.example.game","intervalMs":1000}}
```

```json
{"v":1,"type":"response","id":"r1","ok":true,"result":{"sessionId":"s1","pid":123}}
```

```json
{"v":1,"type":"metric","sessionId":"s1","seq":1,"elapsedMs":1000,"timestamp":"2026-12-17T09:00:01Z","metric":"process.memory.footprint","scope":"process","pid":123,"value":509607936,"unit":"bytes","quality":"ok","source":"ios.dvt.sysmontap"}
```

```json
{"v":1,"type":"event","sessionId":"s1","event":"stream.gap","elapsedMs":2000,"reason":"DEVICE_DISCONNECTED"}
```

```json
{"v":1,"type":"response","id":"r2","ok":false,"error":{"code":"TUNNEL_FAILED","message":"Developer services unavailable","retryable":true}}
```

Methods: `hello`, `device.list`, `device.capabilities`, `app.list`, `app.resolve`, `app.launch` (optional), `session.start`, `session.stop`, `shutdown`.

Handshake trả protocolVersion, collectorVersion, platform. Capability theo metric gồm status, reason, source, scope, unit, sampling limit. Timeout request mặc định 15s, setup tunnel 60s (configurable). Heartbeat 5s; mất 3 heartbeat chuyển degraded. Giới hạn line 1 MiB; reject malformed payload, nonfinite values và unknown version. Dùng monotonic clock cho elapsed, UTC cho metadata; sequence per session. Nếu process restart: kết thúc session hoặc tạo segment mới có PID/start identity mới; MVP chọn kết thúc và yêu cầu Start lại. Không ghép hai process thành một chuỗi im lặng.

## 8. Lifecycle and error handling

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connecting: USB attached
    Connecting --> Ready: capability check passed
    Connecting --> Error: setup failed
    Ready --> Recording: start
    Recording --> Degraded: stream gap
    Degraded --> Recording: same process recovered
    Recording --> Finalizing: stop or app exited
    Degraded --> Finalizing: timeout or identity changed
    Finalizing --> Ready: persisted
    Finalizing --> Disconnected: device removed
    Error --> Connecting: retry
    Ready --> Disconnected: USB removed
```

Error codes: DEVICE_NOT_FOUND, DEVICE_LOCKED, TRUST_REQUIRED, DEVELOPER_MODE_REQUIRED, TUNNEL_FAILED, SERVICE_UNAVAILABLE, APP_NOT_RUNNING, PID_CHANGED, METRIC_UNSUPPORTED, PROTOCOL_ERROR, STORAGE_FAILED, COLLECTOR_EXITED. Mỗi lỗi có hướng dẫn người dùng và khả năng retry. Stop idempotent; cancel tasks, close service channels, flush DB, terminate own subprocess only; force kill nếu quá timeout. USB disconnect tạo gap và cho phép reconnect tối đa 30s (configurable). Nếu storage lỗi, dừng recording an toàn và báo dữ liệu chưa lưu. Không hiển thị số cuối như số live khi stream stale.

## 9. Storage design

SQLite chạy trong main process hoặc storage worker; WAL, foreign keys, migrations, transaction batch mỗi 1s. Tables:

```sql
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, device_key TEXT NOT NULL,
  device_model TEXT, os_version TEXT, bundle_id TEXT NOT NULL,
  app_version TEXT, build_number TEXT, signing_type TEXT,
  started_at TEXT NOT NULL, ended_at TEXT, status TEXT NOT NULL,
  collector_version TEXT NOT NULL, config_json TEXT NOT NULL
);
CREATE TABLE samples (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, elapsed_ms INTEGER NOT NULL,
  timestamp_utc TEXT NOT NULL, metric TEXT NOT NULL,
  scope TEXT NOT NULL, pid INTEGER, value REAL, unit TEXT NOT NULL,
  quality TEXT NOT NULL, source TEXT NOT NULL,
  PRIMARY KEY(session_id, seq)
);
CREATE INDEX samples_lookup ON samples(session_id, metric, elapsed_ms);
CREATE TABLE events (
  id INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  elapsed_ms INTEGER NOT NULL, event_type TEXT NOT NULL, payload_json TEXT NOT NULL
);
```

Metadata thêm test scenario, target FPS, power/network conditions và app identity nếu biết. Lưu capability snapshot và raw normalization version trong config. Retention đề xuất 90 ngày hoặc người dùng xóa thủ công; không tự xóa phiên đang record. Crash recovery: session chưa kết thúc → interrupted, giữ samples đã commit. Export CSV long format, JSON có schemaVersion + metadata + events + samples; không chứa UDID đầy đủ mặc định. CSV escape đúng chuẩn, chống spreadsheet formula injection ở text do user nhập. Import chưa thuộc MVP.

## 10. UI requirements

| Screen | Nội dung |
|---|---|
| Device & Setup | USB list, OS, connection, permission help, retry, capability |
| App Selector | Installed/running apps, search, version/build, PID |
| Live Monitor | CPU/RAM/display FPS cards, line charts, current/avg/peak, quality, timer |
| Session Summary | Duration, coverage, metric stats, markers, anomalies, export |
| History | Filter device/app/build, open/delete sessions |
| Comparison (P1) | Baseline/candidate, delta, warning về test condition khác nhau |
| Settings | Sampling, retention, thresholds, diagnostics |

Default dark mode; màu biểu đồ ổn định theo metric, có legend và text status. Charts chỉ giữ 60–300 giây live trong bộ nhớ, update theo batch 1Hz; history query theo range và downsample min/max để giữ spike. Các metric unsupported hiện N/A + reason, không hiện 0. Start disabled khi chưa chọn đúng app/process hoặc capability tối thiểu chưa đạt. Add Marker gợi ý: Start Gameplay, Load Scene, Show Ads, Return Home, Background, Custom.

## 11. Analysis and regression

Summary từng metric: valid count, coverage, min/max, mean, median, p95 sample value, duration. Time-weighted mean nếu cadence không đều, chỉ tính khoảng liên tục hợp lệ và giới hạn hold tối đa 2x cadence. Không tính gap như zero. Percentile trên samples phải ghi rõ là sample percentile, không phải frame percentile. Coverage = valid observation intervals / elapsed duration theo metric, cap 100%.

Comparison chỉ đáng tin nếu cùng model/OS, app scenario, target FPS, metric scope, source và unit; ghi cảnh báo nếu khác. Delta = candidate - baseline; relative delta = delta / baseline * 100 nếu baseline khác 0. Memory trend: so sánh các checkpoint cùng trạng thái app sau nhiều vòng; tăng footprint chưa đủ kết luận memory leak.

Alert P1: threshold do user cấu hình; yêu cầu liên tục 3s mặc định và reset trên gap, cooldown 10s; chỉ cảnh báo FPS khi scope phù hợp. Ví dụ 50 FPS cho test 60 FPS, memory +10% so baseline; đây là cấu hình minh họa, không phải chuẩn Apple.

## 12. Security, privacy and packaging

- Local-first; không gửi telemetry ra ngoài; không đọc nội dung network payload, ảnh hoặc log app mặc định.
- Electron contextIsolation=true, sandbox=true, nodeIntegration=false; CSP; chỉ expose IPC allowlist; validate sender/args.
- Spawn executable cố định từ app resources bằng argv, không dùng shell interpolation; không cho renderer truyền command tùy ý.
- Pairing records để hệ thống/thư viện quản lý; không đưa secrets, full UDID vào logs/reports; log rotation và redaction.
- Không tự động trust device, bypass signing, thay jetsam limit, kill process ngoài phiên hay elevate quyền toàn app.
- macOS: build arm64/x64 nếu hỗ trợ, sign/notarize theo kênh phân phối; kiểm tra collector bundled và dependency native. Windows: driver Apple Mobile Device/USB và tunnel theo yêu cầu bản pin; ký installer nếu phân phối.
- CI không có iPhone thật: mock fixtures + integration tests; hardware test là release gate riêng. Không tuyên bố hardware coverage chỉ vì CI pass.

## 13. Testing and acceptance criteria

| Test | Acceptance |
|---|---|
| Discovery | Nhận đúng thiết bị và không nhầm khi nhiều thiết bị |
| Identity | Resolve đúng bundle/process; từ chối match mơ hồ |
| Stable session | 30 phút không crash, không tăng queue vô hạn |
| Metric integrity | >=95% coverage CPU/RAM trong test ổn định; FPS đánh giá độc lập |
| Reference comparison | Mục tiêu thử nghiệm: memory median sai khác <= max(10%, 20 MiB), CPU <=10 điểm % cùng convention; FPS display <=5 FPS cùng workload ổn định. Đây là tiêu chí đề xuất cần hiệu chỉnh bằng PoC, không bảo đảm độ chính xác |
| Disconnect | UI báo stale/gap trong 3s từ khi phát hiện; không ghi zero |
| Process exit | Kết thúc đúng session; không gán PID mới vào chuỗi cũ |
| Storage | Crash recovery, disk full, export round-trip, migration |
| Stop | Flush, đóng collector/channel thuộc sở hữu trong 5s ở điều kiện bình thường |
| Overhead | A/B test collector off/on trên cùng workload, nhiều lần; mục tiêu sơ bộ FPS delta <=2 FPS ở 60 FPS và ghi nhận thermal/CPU; đo bằng phương thức tham chiếu độc lập |
| Security | Invalid IPC, malicious filename, oversized NDJSON, renderer isolation |
| Packaging | Cài app sạch trên máy không có môi trường dev Python; kết nối thật |

Fixtures: normal, missing field, null, malformed, out-of-order, duplicate seq, app restart, tunnel error, disconnection. Hardware matrix: macOS version, iOS version, model, signing type, transport, CPU/RAM/FPS support, notes. iPhone 15 Pro là thiết bị test đầu tiên đề xuất; thêm thiết bị cấu hình thấp và iOS khác sau đó.

## 14. Dancing Road test scenarios

| Scenario | Procedure | Observe |
|---|---|---|
| Gameplay | 10 bài hát cùng danh sách và quality | CPU, memory, display FPS |
| Scene cycling | Home → Gameplay → Home 20 lần | Footprint ở cùng checkpoint |
| Ads | Interstitial/rewarded; đánh dấu show/close | Spike và recovery |
| VFX | Cùng bài, so sánh background/VFX build | CPU/memory/display FPS |
| Soak | 30 phút gameplay, điều kiện nhiệt và sạc giống nhau | Trend, coverage, stability |

Không kết luận hiệu năng Unity từ display FPS khi màn hình hiển thị ads hoặc app background. Ghi chú ad creative/network variability. Muốn GC Alloc, Draw Calls, main/render thread time: bổ sung Unity ProfilerRecorder SDK ở phase riêng.

## 15. Implementation backlog

| Phase | Deliverables | Done when |
|---|---|---|
| 0 PoC | CLI samples, capability matrix, dependency pin | Hardware gate mục 5 |
| 1 Collector | Device/app/tunnel, CPU/RAM/FPS adapters, protocol | Unit tests + live 10min |
| 2 Desktop MVP | Electron shell, setup, live dashboard, IPC | Start/stop + reconnect |
| 3 Session | SQLite, markers, summary, CSV/JSON | Record/export + crash recovery |
| 4 QA release | Packaging, diagnostics, hardware testing | Acceptance mục 13 |
| 5 Analysis | Alerts, comparison, baseline | Reproducible comparisons |
| 6 Expansion | Windows, xctrace, optional extra metrics | Per-platform capability gate |

Không đưa estimate thời gian khi chưa có PoC. Thứ tự trên nhằm tránh build UI hoàn chỉnh trước khi chứng minh dữ liệu nguồn.

### First engineering tasks

1. Init monorepo, contracts, ADRs, CI lint/test.
2. Chạy PoC và lưu sample fixtures đã bỏ thông tin nhận dạng.
3. Implement mock collector và NDJSON contract tests.
4. Implement real iOS adapter, capability discovery, process identity.
5. Test concurrency và disconnect trên hardware; pin version.
6. Implement Electron main/preload và renderer bằng mock trước, nối real collector sau.
7. Implement storage, export, QA scenarios, packaging.

## 16. Optional xctrace backend (macOS)

Dùng khi cần profiling chuyên sâu, không coi là API streaming của Debug Navigator.

```bash
xcrun xctrace list devices
xcrun xctrace list templates
xcrun xctrace record --template 'Time Profiler' --device 'DEVICE_UDID' \
  --attach 'APP_PROCESS_NAME' --time-limit 60s --output performance.trace
xcrun xctrace export --input performance.trace --toc --output toc.xml
```

Xác minh cú pháp/template theo Xcode cài đặt; dùng XPath theo TOC thực tế để xuất bảng dữ liệu. Lưu trace như artifact tùy chọn, không hợp nhất metric khác định nghĩa vào baseline. Không yêu cầu Xcode cho collector chính nếu transport thực tế hỗ trợ.

## 17. Implementation instructions for coding agent

Implement phase-by-phase, không tự mở rộng scope. Trước khi viết production adapter, đọc source/API của pymobiledevice3 tại đúng version pin và xác minh signature/units bằng fixtures; không bịa API, metric hoặc mock data trong live mode. Dùng mock mode riêng có nhãn rõ. Mỗi PR gồm code, tests, docs, error handling, capability caveats; không commit pairing record, UDID, app logs hoặc secrets. Khi chưa có thiết bị thật, report test là not run; không đánh dấu hardware gate pass. Ưu tiên core collector chạy ổn định trước UI polish. Mỗi phase cập nhật ADR và checklist.

## 18. References and unresolved decisions

- pymobiledevice3 repository: https://github.com/doronz88/pymobiledevice3
- CLI reference: https://doronz88.github.io/pymobiledevice3/latest/cli/developer/
- CLI examples: https://doronz88.github.io/pymobiledevice3/latest/guides/cli-recipes/
- DVT API: https://doronz88.github.io/pymobiledevice3/latest/api/dvt/
- Apple Instruments: https://developer.apple.com/documentation/xcode/improving-your-app-s-performance
- Electron security: https://www.electronjs.org/docs/latest/tutorial/security

CLI sysmon và FPS đã được đối chiếu tài liệu upstream ngày 17/12/2026; các trang latest có thể thay đổi. Chưa chạy lệnh trên thiết bị thực tế. Các vấn đề cần chốt sau PoC: phiên bản library pin, transport chính, CPU unit convention, display FPS applicability, quyền từng signing type, native packaging/driver, tolerance reference. Tên PerfScope, macOS-first, SQLite, các threshold và UI stack là quyết định đề xuất, có thể thay đổi theo yêu cầu team.
