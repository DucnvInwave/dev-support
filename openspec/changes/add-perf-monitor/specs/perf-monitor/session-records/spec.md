# Spec Delta

## Purpose

Lưu các phiên đo hiệu năng trên máy local, tính tóm tắt thống kê chính xác, cho xem lại, xóa và xuất CSV/JSON an toàn, để team đối chiếu kết quả giữa các build.

## ADDED Requirements

### Requirement: Lưu phiên local kèm metadata
Mỗi phiên SHALL được lưu trong thư mục dữ liệu local của Devkit, kèm metadata: nền tảng, model, phiên bản OS, khóa thiết bị đã rút gọn/băm, bundle ID/package, version/build nếu biết, thời điểm bắt đầu/kết thúc, trạng thái, cấu hình lấy mẫu, capability snapshot, phiên bản schema và ghi chú kịch bản test do người dùng nhập. Dữ liệu đang ghi SHALL được ghi xuống đĩa định kỳ (tối đa mỗi 5 giây) để giới hạn mất mát khi có sự cố.

#### Scenario: Phiên hoàn tất được lưu
- **WHEN** người dùng Stop một phiên 5 phút
- **THEN** phiên xuất hiện trong danh sách đã lưu với trạng thái `completed`, đủ metadata và toàn bộ mẫu/sự kiện đã thu

#### Scenario: Ghi đĩa thất bại
- **WHEN** việc ghi dữ liệu phiên xuống đĩa bị lỗi (ví dụ đầy ổ đĩa)
- **THEN** hệ thống dừng ghi an toàn, báo lỗi `STORAGE_FAILED` và cho biết phần dữ liệu chưa được lưu

### Requirement: Phục hồi phiên bị gián đoạn
Khi Devkit khởi động và tìm thấy phiên chưa kết thúc, hệ thống SHALL đánh dấu phiên đó là `interrupted` và giữ các mẫu đã ghi xuống đĩa.

#### Scenario: Devkit bị tắt đột ngột
- **WHEN** tiến trình Devkit bị kill trong lúc ghi rồi được mở lại
- **THEN** phiên trước đó hiển thị trạng thái `interrupted` với các mẫu đã ghi, và có thể xem tóm tắt/xuất file như phiên khác

### Requirement: Tóm tắt thống kê theo metric
Với mỗi metric của phiên, hệ thống SHALL tính số mẫu hợp lệ, coverage, min, max, mean, median, p95 và thời lượng. Percentile SHALL được ghi rõ là percentile theo mẫu, không phải percentile frame. Mẫu thiếu và khoảng gap SHALL NOT được tính là 0. Coverage SHALL bằng tổng khoảng quan sát hợp lệ chia cho thời lượng phiên, tối đa 100%.

#### Scenario: Phiên có gap
- **WHEN** phiên 100 giây CPU có chu kỳ 1 giây nhưng mất dữ liệu 20 giây ở giữa
- **THEN** coverage CPU xấp xỉ 80%, mean/median chỉ tính trên các mẫu hợp lệ, không có giá trị 0 nào được thêm cho khoảng gap

#### Scenario: Metric không được hỗ trợ
- **WHEN** phiên không có mẫu `display.fps` vì capability `unsupported`
- **THEN** tóm tắt FPS hiển thị N/A kèm lý do, không hiển thị 0

### Requirement: Lịch sử phiên và xóa phiên
Hệ thống SHALL hiển thị danh sách phiên đã lưu, lọc được theo nền tảng, thiết bị, app và build. Người dùng SHALL mở lại được tóm tắt và biểu đồ của phiên, và xóa phiên sau khi xác nhận. Phiên đang ghi SHALL NOT xóa được.

#### Scenario: Xóa phiên cũ
- **WHEN** người dùng chọn xóa một phiên đã kết thúc và xác nhận
- **THEN** dữ liệu phiên bị xóa khỏi đĩa và biến mất khỏi danh sách

#### Scenario: Xóa phiên đang ghi
- **WHEN** gửi yêu cầu xóa phiên đang ở trạng thái ghi
- **THEN** hệ thống từ chối và phiên tiếp tục ghi

#### Scenario: Mã phiên không hợp lệ
- **WHEN** yêu cầu đọc/xóa/xuất phiên chứa mã phiên không đúng định dạng (ví dụ có `..` hoặc dấu gạch chéo)
- **THEN** backend từ chối và không truy cập file nào ngoài thư mục phiên

### Requirement: Xuất CSV và JSON an toàn
Hệ thống SHALL xuất phiên ra CSV dạng long format (mỗi dòng một mẫu; bộ nhớ đổi sang MB với 1 MB = 1.048.576 bytes, làm tròn 2 chữ số; cột `unit` ghi kèm tên chỉ số: `percent (CPU)`, `MB (RAM)`, `frame/s (FPS)`) và JSON có `schemaVersion`, metadata, events và samples. File xuất SHALL NOT chứa UDID/serial đầy đủ. CSV SHALL escape đúng chuẩn và vô hiệu hóa công thức bảng tính trong văn bản do người dùng nhập (ví dụ bắt đầu bằng `=`, `+`, `-`, `@`).

#### Scenario: Xuất CSV có marker do người dùng nhập
- **WHEN** phiên có marker Custom "=HYPERLINK(...)" và người dùng xuất CSV
- **THEN** ô chứa marker được tiền tố để Excel không thực thi công thức, nội dung vẫn đọc được

#### Scenario: Xuất CSV có mẫu bộ nhớ
- **WHEN** phiên có mẫu `process.memory.footprint` = 509607936 bytes và người dùng xuất CSV
- **THEN** dòng đó có `value` = 486 và `unit` = `MB (RAM)`

#### Scenario: Xuất JSON rồi đọc lại
- **WHEN** người dùng xuất JSON một phiên rồi phân tích file bằng JSON parser chuẩn
- **THEN** file có `schemaVersion`, số mẫu và sự kiện khớp với phiên đã lưu, đơn vị bộ nhớ là bytes gốc

#### Scenario: Tên file xuất
- **WHEN** bundle ID hoặc ghi chú phiên chứa ký tự không hợp lệ cho tên file
- **THEN** tên file tải về được làm sạch và không chứa đường dẫn hoặc ký tự điều khiển
