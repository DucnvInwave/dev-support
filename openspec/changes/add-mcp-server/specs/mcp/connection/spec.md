# Spec Delta

## Purpose

Cho phép agent AI như Claude Code hay Codex kết nối an toàn tới Devkit đang chạy trên cùng máy qua Model Context Protocol. Người dùng quyết định có bật hay không, và mỗi lệnh agent thực hiện đều được ghi nhận.

## ADDED Requirements

### Requirement: Endpoint MCP trong server Devkit
Khi MCP đang bật, hệ thống SHALL cung cấp MCP qua Streamable HTTP tại `/mcp` trên đúng địa chỉ và cổng của server Devkit đang chạy. Endpoint SHALL dùng chung trạng thái jobs, phiên perf và settings với giao diện. Endpoint SHALL NOT mở trên địa chỉ khác ngoài `127.0.0.1` và SHALL NOT chạy khi Devkit đã tắt.

#### Scenario: Khởi tạo phiên MCP
- **WHEN** client gửi `initialize` hợp lệ có token đúng tới `/mcp`
- **THEN** server trả về thông tin `serverInfo` gồm tên `devkit` và phiên bản Devkit, kèm khai báo hỗ trợ `tools` và `resources`

#### Scenario: Thấy cùng trạng thái với giao diện
- **WHEN** người dùng đang ghi một phiên perf từ giao diện và agent gọi `perf_live`
- **THEN** agent nhận dữ liệu của chính phiên đó, không tạo phiên mới

#### Scenario: Phương thức không hỗ trợ
- **WHEN** client gửi một method JSON-RPC mà server không hỗ trợ
- **THEN** server trả lỗi JSON-RPC `-32601` và không làm hỏng phiên MCP

### Requirement: MCP mặc định tắt
Trên cài đặt mới, MCP SHALL ở trạng thái tắt. Khi MCP tắt, mọi request tới `/mcp` SHALL bị từ chối với thông báo tiếng Việt hướng dẫn bật MCP trong Cài đặt. Bật hay tắt MCP SHALL có hiệu lực ngay, không cần khởi động lại Devkit.

#### Scenario: Gọi khi MCP đang tắt
- **WHEN** client gửi request tới `/mcp` trong lúc MCP đang tắt
- **THEN** server trả HTTP 403 với thông báo "MCP đang tắt. Bật trong Devkit → MCP Server."

#### Scenario: Tắt MCP khi agent đang kết nối
- **WHEN** người dùng tắt MCP trong lúc agent đang kết nối
- **THEN** các request tiếp theo của agent bị từ chối, còn job đang chạy vẫn chạy tiếp tới khi xong

### Requirement: Xác thực bằng token MCP riêng
Mọi request tới `/mcp` SHALL mang token MCP qua header `Authorization: Bearer <token>`. Token MCP SHALL dài ít nhất 256 bit ngẫu nhiên, được lưu bền vững qua các lần khởi động lại, và SHALL tách biệt với token phiên của giao diện. Server SHALL so sánh token theo thời gian hằng.

#### Scenario: Thiếu hoặc sai token
- **WHEN** request tới `/mcp` không có token hoặc token sai
- **THEN** server trả HTTP 401 và không thực thi tool nào

#### Scenario: Token giữ nguyên sau khi khởi động lại
- **WHEN** người dùng thoát rồi mở lại Devkit
- **THEN** token MCP cũ vẫn dùng được, không phải cấu hình lại agent

#### Scenario: Tạo lại token
- **WHEN** người dùng bấm "Tạo lại token" trong Cài đặt
- **THEN** token cũ hết hiệu lực ngay, file khám phá được cập nhật token mới, và giao diện hiện lệnh kết nối mới

### Requirement: Chặn truy cập từ trình duyệt và host lạ
Endpoint `/mcp` SHALL áp dụng cùng kiểm tra Host như các route hiện có. Server SHALL từ chối request có header `Origin` không trùng origin của Devkit, nhằm chặn trang web độc hại và tấn công DNS rebinding.

#### Scenario: Request từ trang web khác
- **WHEN** một trang web bất kỳ gửi request tới `http://127.0.0.1:<cổng>/mcp` với `Origin: https://evil.example`
- **THEN** server trả HTTP 403 dù request có token

#### Scenario: Host không hợp lệ
- **WHEN** request tới `/mcp` mang header `Host` không phải `127.0.0.1:<cổng>` hoặc `localhost:<cổng>`
- **THEN** server trả HTTP 403

### Requirement: File khám phá cổng
Khi server đã lắng nghe và MCP đang bật, hệ thống SHALL ghi một file khám phá ở vị trí cố định trong thư mục người dùng. File gồm URL endpoint, token MCP, PID và phiên bản Devkit, và chỉ người dùng hiện tại được đọc ở mức hệ điều hành hỗ trợ. Khi MCP tắt hoặc Devkit dừng bình thường, hệ thống SHALL xóa file này nếu file vẫn thuộc về tiến trình hiện tại.

#### Scenario: Cổng thay đổi giữa các lần mở
- **WHEN** Devkit được mở lại và chạy ở cổng 3211 thay vì 3210
- **THEN** file khám phá chứa URL với cổng 3211

#### Scenario: Hai bản Devkit chạy cùng lúc
- **WHEN** một bản Devkit dừng trong khi file khám phá đang trỏ tới bản Devkit khác
- **THEN** bản đang dừng không xóa file của bản kia

### Requirement: Cầu nối stdio cho Claude Code và Codex
Hệ thống SHALL kèm một cầu nối stdio. Cầu nối đọc file khám phá, chuyển tiếp từng message MCP giữa stdin/stdout và endpoint `/mcp`, và không lưu trạng thái riêng. Cầu nối SHALL chạy được bằng file thực thi của bản cài Devkit mà máy không cần cài Node, và chạy được bằng Node 20+ khi dùng từ mã nguồn.

#### Scenario: Devkit chưa chạy
- **WHEN** agent khởi động cầu nối trong lúc Devkit chưa chạy hoặc không có file khám phá
- **THEN** cầu nối vẫn hoàn tất `initialize`, còn mọi lời gọi tool đều trả lỗi tool có nội dung "Devkit chưa chạy hoặc chưa bật MCP. Mở Devkit và bật MCP trong Cài đặt."

#### Scenario: File khám phá cũ
- **WHEN** file khám phá trỏ tới một cổng không còn phản hồi hoặc trả về instance khác
- **THEN** cầu nối báo Devkit chưa chạy, không treo và không thử cổng khác ngoài file

#### Scenario: Devkit mở lại khi agent đang chạy
- **WHEN** Devkit được mở lại ở cổng mới trong lúc cầu nối vẫn chạy
- **THEN** ở lời gọi kế tiếp, cầu nối đọc lại file khám phá và kết nối tới cổng mới mà không cần khởi động lại agent

#### Scenario: Stdout chỉ chứa giao thức
- **WHEN** cầu nối gặp lỗi bất kỳ
- **THEN** thông tin chẩn đoán chỉ ghi ra stderr; stdout chỉ chứa message JSON-RPC hợp lệ

### Requirement: Trang MCP Server
Devkit SHALL có trang riêng **MCP Server** trong nhóm AI của menu (tìm được bằng Ctrl+K), tách khỏi trang Cài đặt, gồm: công tắc bật MCP, công tắc cho nhóm quyền điều khiển và nhóm quyền gửi ra ngoài, nút tạo lại token, và lệnh kết nối điền sẵn đường dẫn thực tế của máy cho Claude Code và Codex, mỗi lệnh có nút Sao chép. Các thiết lập này SHALL được lưu riêng, không bị mất khi lưu các cài đặt khác.

#### Scenario: Lệnh kết nối cho bản cài Electron
- **WHEN** người dùng mở trang MCP Server trên bản cài Electron
- **THEN** lệnh Claude Code có dạng `claude mcp add devkit` kèm biến `ELECTRON_RUN_AS_NODE=1`, file thực thi Devkit và đường dẫn cầu nối; còn cấu hình Codex là khối `[mcp_servers.devkit]` cho `~/.codex/config.toml` với `command`, `args` và `env` tương ứng

#### Scenario: Lệnh kết nối khi chạy từ mã nguồn
- **WHEN** Devkit chạy bằng `npm start`
- **THEN** lệnh kết nối dùng `node` và đường dẫn tuyệt đối tới cầu nối trong thư mục mã nguồn

#### Scenario: Lưu cài đặt khác không làm mất cấu hình MCP
- **WHEN** MCP đang bật và người dùng lưu thay đổi đường dẫn ADB trong Cài đặt
- **THEN** MCP vẫn bật, token và các nhóm quyền giữ nguyên

#### Scenario: Thay đổi cấu hình MCP cần token phiên UI
- **WHEN** một request thay đổi cấu hình MCP không mang token phiên của giao diện
- **THEN** server từ chối giống các API ghi hiện có

### Requirement: Hướng dẫn tool trên trang MCP Server
Trang MCP Server SHALL liệt kê mọi tool theo nhóm quyền, kèm trạng thái của nhóm (luôn bật, đang bật, đang tắt, hoặc MCP đang tắt). Với mỗi tool, trang hiển thị: tên, mô tả, tham số (bắt buộc/tùy chọn) và một câu ví dụ có thể sao chép để nói với agent. Trang cũng SHALL liệt kê các resource. Danh sách SHALL lấy từ cùng nguồn khai báo tool mà agent nhận được.

#### Scenario: Xem tool khi chưa bật quyền điều khiển
- **WHEN** MCP đang bật nhưng nhóm điều khiển đang tắt
- **THEN** nhóm Đọc hiển thị "Luôn bật", nhóm Điều khiển hiển thị "Đang tắt", và mọi tool của cả hai nhóm vẫn được liệt kê kèm tham số và ví dụ

#### Scenario: Danh sách khớp với agent
- **WHEN** một tool mới được thêm vào khai báo tool của MCP
- **THEN** tool đó xuất hiện trên trang MCP Server mà không cần sửa giao diện

### Requirement: Nhật ký hoạt động MCP
Hệ thống SHALL ghi lại 50 lời gọi tool MCP gần nhất, gồm thời điểm, tên tool, kết quả thành công hoặc lỗi, và tham số đã che giá trị nhạy cảm. Trang MCP Server SHALL hiển thị nhật ký này. Nhật ký SHALL NOT chứa token.

#### Scenario: Agent gọi tool
- **WHEN** agent gọi `debugview_set` thành công
- **THEN** nhật ký hoạt động có một dòng mới với tên tool, thời điểm và trạng thái thành công

#### Scenario: Lời gọi bị từ chối vì quyền
- **WHEN** agent gọi một tool thuộc nhóm đang tắt
- **THEN** nhật ký ghi lời gọi với trạng thái "bị từ chối"
