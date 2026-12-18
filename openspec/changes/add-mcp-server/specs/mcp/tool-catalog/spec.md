# Spec Delta

## Purpose

Xác định những việc agent làm được với Devkit qua MCP: tool và resource nào có sẵn, được phân quyền ra sao, nhận và trả dữ liệu thế nào. Mục tiêu là agent dùng lại đúng hành vi giao diện đang có mà không làm tràn ngữ cảnh.

## ADDED Requirements

### Requirement: Phân nhóm quyền cho tool
Mỗi tool SHALL thuộc đúng một nhóm:
- **Đọc**: luôn khả dụng khi MCP bật.
- **Điều khiển**: thay đổi trạng thái trên máy hoặc thiết bị, ví dụ DebugView hay phiên perf.
- **Gửi ra ngoài**: gửi dữ liệu lên dịch vụ bên ngoài, ví dụ Firebase.

Nhóm điều khiển và nhóm gửi ra ngoài mặc định tắt và được bật riêng trong trang MCP Server. Mỗi tool SHALL khai báo annotation MCP `readOnlyHint`, `destructiveHint`, `idempotentHint` và `openWorldHint` đúng với hành vi của nó.

#### Scenario: Danh sách tool luôn đầy đủ
- **WHEN** agent gọi `tools/list` trong lúc nhóm điều khiển đang tắt
- **THEN** danh sách vẫn gồm mọi tool. Mô tả của mỗi tool nêu nhóm quyền của nó, để danh sách không đổi khi người dùng bật hoặc tắt quyền

#### Scenario: Gọi tool của nhóm đang tắt
- **WHEN** agent gọi `perf_start` trong lúc nhóm điều khiển đang tắt
- **THEN** tool trả lỗi "Quyền điều khiển qua MCP đang tắt. Bật trong Devkit → MCP Server." và không thực hiện thao tác nào

#### Scenario: Bật quyền trong lúc agent đang kết nối
- **WHEN** người dùng bật nhóm điều khiển trong lúc agent đang kết nối
- **THEN** lời gọi tool tiếp theo của nhóm đó thành công mà không cần kết nối lại

### Requirement: Kiểm tra đầu vào giống API hiện có
Mỗi tool SHALL khai báo `inputSchema` dạng JSON Schema. Server SHALL kiểm tra đầu vào bằng đúng các quy tắc mà API giao diện đang dùng, gồm serial thiết bị, package, Firebase App ID, bundle ID và ID phiên. Đầu vào sai SHALL trả lỗi tool tiếng Việt, không thực thi lệnh.

#### Scenario: Package không hợp lệ
- **WHEN** agent gọi `debugview_set` với package `abc; rm -rf /`
- **THEN** tool trả lỗi package không hợp lệ và không chạy lệnh ADB nào

#### Scenario: Thiếu thiết bị khi có nhiều máy
- **WHEN** agent gọi một tool cần thiết bị mà không truyền `device`, trong lúc có nhiều hơn một thiết bị đang kết nối
- **THEN** tool trả lỗi yêu cầu chọn thiết bị, kèm danh sách serial và model đang kết nối

#### Scenario: Chỉ có một thiết bị
- **WHEN** agent gọi một tool cần thiết bị mà không truyền `device`, trong lúc chỉ có đúng một thiết bị phù hợp
- **THEN** tool dùng thiết bị đó và nêu rõ serial đã dùng trong kết quả

### Requirement: Lỗi trả về có hướng khắc phục
Lỗi nghiệp vụ SHALL được trả dưới dạng kết quả tool có `isError: true`, không phải lỗi giao thức, kèm nội dung tiếng Việt giống thông báo mà giao diện đang dùng. Khi lỗi có mã và hướng dẫn khắc phục, ví dụ lỗi kiểm tra thiết bị perf, kết quả SHALL giữ nguyên mã và hướng dẫn đó.

#### Scenario: Chưa có ADB
- **WHEN** agent gọi `debugview_get` trên máy chưa tìm thấy ADB
- **THEN** kết quả có `isError: true` với nội dung "Chưa tìm thấy ADB. Cấu hình Android SDK trong Cài đặt."

### Requirement: Tool trạng thái môi trường
Tool đọc `devkit_status` SHALL trả về phiên bản Devkit, hệ điều hành, đường dẫn và trạng thái phát hiện của ADB và Firebase CLI, danh sách thiết bị Android (serial, trạng thái, model), và việc có phiên perf hoặc job nào đang chạy hay không.

#### Scenario: Có thiết bị chưa cho phép USB debugging
- **WHEN** một thiết bị đang ở trạng thái `unauthorized`
- **THEN** `devkit_status` liệt kê thiết bị đó kèm trạng thái `unauthorized`

### Requirement: Tool Firebase DebugView
Hệ thống SHALL cung cấp tool đọc `debugview_get(device?)`, trả về package đang bật DebugView hoặc `.none.`. Hệ thống SHALL cung cấp tool điều khiển `debugview_set(package, device?)` và `debugview_clear(device?)`, chạy đúng lệnh `setprop` như giao diện. Hai tool điều khiển SHALL chờ kết quả đọc lại bằng `getprop` rồi mới trả về.

#### Scenario: Bật DebugView thành công
- **WHEN** agent gọi `debugview_set` với package `com.amanotes.pamadancingroad`
- **THEN** tool trả về khi `getprop` đã xác nhận đúng package, kèm `job_id` của thao tác trong Lịch sử

#### Scenario: Không xác nhận được
- **WHEN** lệnh `setprop` chạy xong nhưng `getprop` trả về giá trị khác
- **THEN** tool trả lỗi "Không xác nhận được thuộc tính debug trên thiết bị."

### Requirement: Tool upload Crashlytics symbols
Tool gửi ra ngoài `symbols_upload(zip_path, app_id?)` SHALL nhận đường dẫn tuyệt đối tới một file `.zip` local tối đa 1 GB. File phải qua cùng bước kiểm tra ZIP như giao diện. Nếu không truyền `app_id`, tool dùng App ID trong Cài đặt. Tool SHALL trả về ngay `job_id` và SHALL NOT xóa hay sửa file gốc của người dùng.

#### Scenario: Upload chạy nền
- **WHEN** agent gọi `symbols_upload` với file ZIP hợp lệ
- **THEN** tool trả về `job_id` ngay, còn tiến trình Firebase CLI chạy nền và được theo dõi bằng `job_get`

#### Scenario: Đường dẫn không hợp lệ
- **WHEN** `zip_path` không phải đường dẫn tuyệt đối, không tồn tại, là thư mục, không có đuôi `.zip` hoặc lớn hơn 1 GB
- **THEN** tool trả lỗi tương ứng và không tạo job

#### Scenario: File gốc giữ nguyên
- **WHEN** job upload kết thúc, dù thành công hay thất bại
- **THEN** file ZIP tại `zip_path` vẫn còn nguyên

### Requirement: Một lệnh chạy tại một thời điểm
Tool tạo job SHALL tuân theo đúng quy tắc của giao diện: tại một thời điểm chỉ có một job chạy, bất kể job được tạo từ giao diện hay từ MCP.

#### Scenario: Giao diện đang chạy upload
- **WHEN** giao diện đang upload symbols và agent gọi `debugview_set`
- **THEN** tool trả lỗi "Một lệnh đang chạy. Vui lòng chờ hoàn tất." kèm `job_id` của job đang chạy

### Requirement: Tool theo dõi job
Hệ thống SHALL cung cấp tool đọc `jobs_list(limit?)` và `job_get(job_id, tail_lines?)`. `jobs_list` trả về tối đa 20 job gần nhất theo mặc định, gồm id, loại, tiêu đề, trạng thái, nguồn và thời gian, không kèm log. `job_get` trả về trạng thái kèm phần cuối log, mặc định 100 dòng và tối đa 1000 dòng.

#### Scenario: Log dài
- **WHEN** job có log 5000 dòng và agent gọi `job_get` không truyền `tail_lines`
- **THEN** kết quả chứa 100 dòng cuối và ghi rõ log đã bị cắt bớt

#### Scenario: Job không tồn tại
- **WHEN** agent gọi `job_get` với id không có trong lịch sử
- **THEN** tool trả lỗi không tìm thấy job

### Requirement: Tool điều khiển phiên perf
Hệ thống SHALL cung cấp tool đọc `perf_list_apps(platform, device?)` và `perf_live`, cùng tool điều khiển `perf_start(platform, bundle, device?, note?)`, `perf_marker(label)` và `perf_stop`. Các tool này SHALL dùng đúng dịch vụ phiên perf của giao diện, kể cả quy tắc chỉ một phiên tại một thời điểm và bước kiểm tra thiết bị.

#### Scenario: Bắt đầu phiên khi thiết bị chưa đạt
- **WHEN** agent gọi `perf_start` trên thiết bị iOS chưa bật Developer Mode
- **THEN** tool trả lỗi có mã `DEVELOPER_MODE_REQUIRED` kèm hướng dẫn, và không tạo phiên

#### Scenario: Đã có phiên đang ghi
- **WHEN** giao diện đang ghi một phiên và agent gọi `perf_start`
- **THEN** tool trả lỗi đang có phiên đo và không dừng phiên hiện tại

#### Scenario: Xem số liệu trực tiếp gọn nhẹ
- **WHEN** agent gọi `perf_live` trong lúc đang ghi
- **THEN** kết quả gồm id phiên, thời lượng đã ghi, giá trị mới nhất và trung bình 10 giây gần nhất của mỗi metric, cùng các marker; kết quả không chứa toàn bộ mẫu

#### Scenario: Phiên do agent tạo hiển thị trên giao diện
- **WHEN** agent bắt đầu một phiên bằng `perf_start`
- **THEN** giao diện Đo hiệu năng hiển thị phiên đó đang ghi như phiên tạo từ giao diện, kèm nhãn nguồn MCP

### Requirement: Tool phân tích phiên perf đã lưu
Hệ thống SHALL cung cấp tool đọc `perf_sessions(limit?)`, `perf_summary(session_id)` và `perf_compare(session_a, session_b)`. Kết quả SHALL chỉ gồm thông tin phiên (app, thiết bị đã che bớt serial, thời gian, trạng thái, ghi chú), thống kê đã tóm tắt của từng metric, các nhận xét mà giao diện đang hiển thị và marker. Kết quả SHALL NOT chứa toàn bộ mẫu.

#### Scenario: So sánh hai phiên
- **WHEN** agent gọi `perf_compare` với hai phiên cùng app
- **THEN** kết quả liệt kê từng metric có ở cả hai phiên với mean, p95 và max của mỗi phiên, kèm chênh lệch tuyệt đối và phần trăm; metric chỉ có ở một phiên được liệt kê riêng

#### Scenario: So sánh khác nền tảng
- **WHEN** hai phiên thuộc hai nền tảng khác nhau
- **THEN** tool vẫn trả kết quả nhưng chỉ so các metric cùng key, kèm cảnh báo rằng định nghĩa metric có thể khác nhau

#### Scenario: Phiên đang ghi
- **WHEN** agent gọi `perf_summary` với id của phiên đang ghi
- **THEN** tool trả lỗi đề nghị dùng `perf_live` hoặc dừng phiên trước

### Requirement: Tool đọc file cấu hình Claude và Codex
Tool đọc `config_read(id)` SHALL đọc một trong các file mà Config Editor quản lý. Trước khi trả về, tool SHALL che giá trị của mọi khóa có tên giống thông tin bí mật (token, key, secret, password, auth, credential, cookie), và với `~/.codex/auth.json` thì che toàn bộ giá trị. Hệ thống SHALL NOT cung cấp tool ghi file cấu hình qua MCP.

#### Scenario: Che bí mật
- **WHEN** `~/.claude.json` có trường `"primaryApiKey": "sk-ant-..."` và agent gọi `config_read`
- **THEN** kết quả hiển thị `"primaryApiKey": "«đã ẩn»"`

#### Scenario: File không hợp lệ
- **WHEN** agent gọi `config_read` với id không thuộc danh sách của Config Editor
- **THEN** tool trả lỗi "File cấu hình không hợp lệ."

### Requirement: Resource MCP
Hệ thống SHALL cung cấp resource template `devkit://perf/session/{id}` (JSON tóm tắt phiên, cùng nội dung với `perf_summary`) và `devkit://jobs/{id}/log` (log đầy đủ của job dạng văn bản, tối đa 200.000 ký tự như lịch sử đang lưu). `resources/list` SHALL liệt kê tối đa 20 phiên và 20 job gần nhất.

#### Scenario: Đọc log job
- **WHEN** agent đọc `devkit://jobs/<id>/log` của một job đã xong
- **THEN** server trả nội dung `text/plain` là toàn bộ log job đó

### Requirement: Ghi nguồn MCP vào lịch sử
Job và phiên perf được tạo qua MCP SHALL mang nguồn `mcp`; dữ liệu cũ không có trường nguồn được coi là tạo từ giao diện. Lịch sử thao tác và danh sách phiên perf trên giao diện SHALL hiển thị nhãn "MCP" cho các mục này.

#### Scenario: Job do agent tạo
- **WHEN** agent gọi `symbols_upload`
- **THEN** mục tương ứng trong Lịch sử thao tác có nhãn "MCP"

#### Scenario: Lịch sử cũ
- **WHEN** Devkit đọc `history.json` từ phiên bản trước, khi job chưa có trường nguồn
- **THEN** các job đó hiển thị bình thường, không có nhãn "MCP"
