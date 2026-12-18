# Proposal

## Why

Developer và QC đã bắt đầu dùng agent AI (Claude Code, Codex) hằng ngày. Tuy vậy, agent chưa thao tác được với những gì Devkit đang quản lý, như thiết bị ADB, Firebase DebugView, upload symbols và phiên đo hiệu năng. Muốn nhờ agent "bật DebugView rồi đo hiệu năng 5 phút, sau đó so với build trước", người dùng vẫn phải tự bấm trên giao diện rồi chép số liệu sang. Devkit đã có sẵn backend local, trạng thái jobs/perf và các module xử lý. Vì vậy, thêm một MCP server ngay trong Devkit là cách ít tốn công nhất để agent dùng lại đúng những logic này. Cách này không tạo thêm một bản sao logic và không gây tranh chấp thiết bị với giao diện.

## What Changes

- Thêm endpoint MCP **Streamable HTTP** tại `/mcp` trong server Devkit hiện có:
  - Endpoint chỉ hoạt động khi Devkit đang chạy và dùng chung trạng thái jobs, phiên perf và settings với giao diện.
  - Giao thức JSON-RPC của MCP được tự viết, không thêm dependency runtime.
- Thêm **cầu nối stdio** `devkit-mcp`. Đây là cách kết nối khuyến nghị cho cả Claude Code và Codex:
  - Cầu nối tự tìm cổng đang chạy của Devkit, vì cổng có thể thay đổi giữa các lần mở app.
  - Khi Devkit chưa mở, cầu nối báo lỗi tiếng Việt dễ hiểu thay vì `ECONNREFUSED`.
  - Với bản cài Electron, cầu nối chạy bằng chính file thực thi Devkit, máy không cần cài Node.
- Bảo mật:
  - MCP mặc định **tắt**.
  - Token MCP lưu bền vững, tách riêng khỏi token phiên UI, và có nút tạo lại.
  - Giữ kiểm tra Host/Origin như các route hiện có.
  - Mỗi tool được phân loại đọc / điều khiển / gửi ra ngoài, kèm annotation MCP tương ứng. Nhóm điều khiển và nhóm gửi ra ngoài có công tắc riêng, mặc định tắt.
  - Không có tool ghi file cấu hình Claude/Codex. Tool đọc file cấu hình che các giá trị bí mật.
- Tool giai đoạn 1:
  - `devkit_status`
  - `debugview_get`, `debugview_set`, `debugview_clear`
  - `symbols_upload`: nhận đường dẫn file `.zip` local và trả về `job_id`.
  - `jobs_list`, `job_get`
  - `perf_list_apps`, `perf_start`, `perf_marker`, `perf_stop`, `perf_live`
  - `perf_sessions`, `perf_summary`, `perf_compare`: chỉ trả về số liệu tóm tắt, không trả toàn bộ mẫu.
  - `config_read`
- Resource: `devkit://perf/session/{id}` và `devkit://jobs/{id}/log`.
- Màn hình **Cài đặt** có thêm mục MCP:
  - Bật/tắt MCP và các nhóm quyền, tạo lại token.
  - Hiện lệnh kết nối có sẵn để sao chép cho Claude Code và Codex.
  - Xem hoạt động MCP gần đây.
- Lịch sử thao tác ghi nhận nguồn **MCP** cho các job và phiên perf do agent tạo.

**Ngoài phạm vi:**
- Tool cho RC Sandbox, vì cần mật khẩu QC.
- Ghi file cấu hình.
- Mở Android Monitor và cài công cụ iOS.
- Giai đoạn 2: logcat, chụp màn hình, mở/xóa dữ liệu/cài app, deeplink.
- MCP chạy độc lập khi Devkit tắt.
- Truy cập từ máy khác trong mạng.

## Capabilities

### New Capabilities
- `mcp/connection`: Cách agent kết nối tới Devkit, gồm endpoint `/mcp`, xác thực token, kiểm tra Host/Origin, bật/tắt MCP, file khám phá cổng, cầu nối stdio, mục MCP trong Cài đặt kèm lệnh kết nối cho Claude Code/Codex, và nhật ký hoạt động.
- `mcp/tool-catalog`: Danh sách tool và resource MCP mà Devkit cung cấp, phân nhóm quyền đọc/điều khiển/gửi ra ngoài, hành vi và giới hạn dữ liệu trả về của từng tool, cùng cách ghi nguồn MCP vào lịch sử.

### Modified Capabilities
<!-- openspec/specs/ chưa có spec hiện hữu; hành vi các tính năng cũ không đổi. -->

## Impact

- **Code mới:**
  - `server/mcp/`: giao thức JSON-RPC, danh sách tool, cấu hình MCP, file khám phá cổng.
  - `server/mcp-bridge.mjs`: cầu nối stdio.
  - Mục MCP trong `public/app.js` và `public/index.html`.
  - Test mới trong `test/`.
- **Code sửa:**
  - `server/index.mjs`: tách các thao tác status/DebugView/upload symbols thành hàm dùng chung cho API và MCP; thêm route `/mcp` và `/api/mcp`; job có trường `source`.
  - `server/perf/session.mjs`: phiên có trường `source`.
  - `README.md`: thêm hướng dẫn kết nối.
- **API:**
  - Thêm `POST/GET/DELETE /mcp` cùng `GET/POST /api/mcp`.
  - Các API hiện có giữ nguyên hành vi.
- **Dữ liệu:**
  - Thêm `mcp.json` trong thư mục dữ liệu Devkit để lưu token, công tắc và quyền. Không lưu vào `settings.json` vì `POST /api/settings` ghi đè toàn bộ.
  - Thêm file khám phá cổng trong thư mục người dùng.
- **Dependency:** không thêm.
- **Đóng gói:** `server/**` đã được unpack khỏi asar, nên cầu nối đã có sẵn trong bản cài.
