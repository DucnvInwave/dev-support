# Spec Delta

## Purpose

Cho Developer/QC chuẩn bị thiết bị iOS hoặc Android để đo hiệu năng ngay trong Devkit, không cần Xcode: phát hiện thiết bị, kiểm tra điều kiện, báo metric nào đo được và xác định đúng process của app cần đo.

## ADDED Requirements

### Requirement: Phát hiện công cụ đo theo nền tảng
Hệ thống SHALL tự tìm công cụ cần cho từng nền tảng: `pymobiledevice3` cho iOS (theo đường dẫn trong Cài đặt, PATH hoặc Python module) và ADB đang có cho Android. Hệ thống SHALL báo rõ công cụ nào thiếu kèm hướng dẫn cài. Hệ thống SHALL NOT tự cài hay tự nâng cấp khi người dùng chưa bấm nút cài, và SHALL NOT chạy lệnh với quyền admin.

#### Scenario: Đường dẫn tùy chỉnh không hợp lệ
- **WHEN** người dùng lưu đường dẫn `pymobiledevice3` chứa ký tự xuống dòng, ký tự null hoặc dài hơn 2048 ký tự
- **THEN** hệ thống từ chối lưu và báo đường dẫn không hợp lệ

#### Scenario: Thiếu công cụ iOS không chặn Android
- **WHEN** máy chưa có Python hoặc `pymobiledevice3` nhưng có ADB và một thiết bị Android
- **THEN** người dùng vẫn chọn và đo được thiết bị Android mà không phải qua bước kiểm tra Python

### Requirement: Kiểm tra Python cho iOS
Khi người dùng chọn hoặc làm mới thiết bị iOS, hệ thống SHALL kiểm tra trên máy tính: có Python 3 chạy được không, phiên bản có đạt mức tối thiểu không, và đã có `pymobiledevice3` chưa. Kết quả SHALL hiện thành checklist có phiên bản đã phát hiện. Hệ thống SHALL chặn bước kiểm tra thiết bị iOS cho tới khi đạt.

#### Scenario: Máy chưa có Python
- **WHEN** người dùng chọn thiết bị iOS và không tìm thấy Python 3 chạy được
- **THEN** checklist báo "Chưa có Python", kèm hướng dẫn cài theo hệ điều hành (Windows: winget hoặc python.org với tùy chọn "Add python.exe to PATH"; macOS: Homebrew hoặc python.org), lệnh có nút Sao chép, link mở trang tải, nút Kiểm tra lại, và lưu ý mở lại Devkit nếu vẫn chưa thấy Python sau khi cài

#### Scenario: Lệnh python giả của Windows
- **WHEN** trên Windows, lệnh `python` chỉ là lối tắt Microsoft Store (App Execution Alias) và không trả về phiên bản Python
- **THEN** hệ thống coi như chưa có Python và hiển thị hướng dẫn cài, không báo nhầm là đã có Python

#### Scenario: Python quá cũ
- **WHEN** phiên bản Python tìm được thấp hơn mức tối thiểu mà `pymobiledevice3` đã pin yêu cầu
- **THEN** checklist hiển thị phiên bản hiện có, phiên bản tối thiểu cần dùng, và hướng dẫn cài bản mới

#### Scenario: Có Python nhưng chưa có pymobiledevice3
- **WHEN** Python đạt yêu cầu nhưng không tìm thấy `pymobiledevice3`
- **THEN** checklist báo "Chưa có pymobiledevice3" kèm lệnh cài dùng đúng trình Python đã phát hiện (ví dụ `py -3 -m pip install -U pymobiledevice3` trên Windows, `python3 -m pip install -U pymobiledevice3` trên macOS, có ghim phiên bản khi đã pin) và nút Sao chép lệnh

#### Scenario: Đủ điều kiện Python
- **WHEN** Python và `pymobiledevice3` đều đạt yêu cầu
- **THEN** checklist hiển thị dấu đạt kèm phiên bản của cả hai và tự chuyển sang kiểm tra Trust, Developer Mode, tunnel

#### Scenario: Kiểm tra lại sau khi cài
- **WHEN** người dùng cài xong Python hoặc `pymobiledevice3` rồi bấm Kiểm tra lại
- **THEN** hệ thống chạy lại việc phát hiện, không dùng kết quả cũ trong cache, và cập nhật checklist

### Requirement: Cài Python và pymobiledevice3 bằng một nút bấm
Khi checklist iOS báo thiếu Python hoặc `pymobiledevice3`, hệ thống SHALL hiện nút cài. Lệnh cài SHALL do server dựng lại từ một lần kiểm tra mới, chỉ chạy khi người dùng bấm, chạy với quyền người dùng hiện tại, ghi log vào Lịch sử thao tác, và SHALL NOT chạy khi đang có phiên đo. Sau khi cài, hệ thống SHALL kiểm tra lại, kể cả tìm Python trong các thư mục cài mặc định.

#### Scenario: Windows có winget
- **WHEN** máy Windows chưa có Python và `winget --version` chạy được
- **THEN** checklist có nút "Cài Python bằng winget"; bấm nút thì Devkit chạy `winget install --id Python.Python.3.13 --scope user`, kiểm tra lại và hiện bước cài pymobiledevice3

#### Scenario: Windows không có winget
- **WHEN** máy Windows chưa có Python và không tìm thấy hoặc không chạy được winget
- **THEN** checklist không có nút cài, báo rõ máy chưa có winget nên Devkit không tự cài được, và đề xuất link trang chủ python.org để người dùng tự tải bộ cài

#### Scenario: macOS không có Homebrew
- **WHEN** máy Mac chưa có Python và không có Homebrew
- **THEN** checklist không có nút cài, báo lý do và đưa link python.org

#### Scenario: Cài pymobiledevice3 bằng nút bấm
- **WHEN** Python đạt yêu cầu nhưng thiếu `pymobiledevice3` và người dùng bấm "Cài pymobiledevice3"
- **THEN** Devkit chạy `<python đã phát hiện> -m pip install -U pymobiledevice3` (thử lại với `--user` nếu Python từ chối cài chung theo PEP 668 hoặc không có quyền ghi), kiểm tra lại, và nếu thành công thì tìm thiết bị iOS ngay mà không cần mở lại app

#### Scenario: Cài thất bại
- **WHEN** lệnh cài kết thúc lỗi
- **THEN** trang hiện vài dòng cuối của log kèm lời nhắc xem chi tiết ở Lịch sử thao tác, và checklist vẫn giữ hướng dẫn cài thủ công

### Requirement: Liệt kê thiết bị iOS và Android
Hệ thống SHALL liệt kê thiết bị iOS kết nối USB (tên/model, phiên bản iOS, trạng thái kết nối) và thiết bị Android từ ADB trong cùng một danh sách có nhãn nền tảng. Mã định danh thiết bị hiển thị trên UI SHALL được rút gọn (không hiện UDID/serial đầy đủ).

#### Scenario: Một iPhone và một điện thoại Android cùng kết nối
- **WHEN** có một iPhone đã Trust và một thiết bị Android đã cấp quyền USB debugging
- **THEN** danh sách hiện hai mục với nhãn iOS và Android, model, phiên bản OS, và người dùng phải chọn một thiết bị trước khi tiếp tục

#### Scenario: Nhiều thiết bị cùng nền tảng
- **WHEN** có hai iPhone cùng kết nối
- **THEN** mỗi thiết bị là một mục riêng và mọi thao tác sau đó chỉ áp dụng cho thiết bị đã chọn

### Requirement: Kiểm tra điều kiện iOS và hướng dẫn xử lý
Với thiết bị iOS đã chọn, hệ thống SHALL kiểm tra Trust (pairing), Developer Mode và khả năng kết nối developer services/tunnel, rồi hiển thị từng điều kiện là Đạt/Chưa đạt/Không xác định kèm hướng dẫn bằng tiếng Việt và nút Thử lại. Hệ thống SHALL NOT tự Trust thiết bị, tự bật Developer Mode, tự chạy sudo hoặc kill tunnel không do Devkit tạo.

#### Scenario: Thiết bị chưa Trust
- **WHEN** iPhone chưa chấp nhận "Tin cậy máy tính này"
- **THEN** điều kiện Trust hiển thị "Chưa đạt" với mã lỗi `TRUST_REQUIRED` và hướng dẫn mở khóa máy, bấm Tin cậy rồi bấm Thử lại

#### Scenario: iOS 17+ cần tunnel nhưng chưa có
- **WHEN** developer services không truy cập được do thiếu tunnel
- **THEN** hệ thống báo `TUNNEL_FAILED` kèm lệnh tunnel gợi ý cho hệ điều hành hiện tại, ghi rõ lệnh có thể cần quyền admin và người dùng phải tự chạy

#### Scenario: Developer Mode tắt
- **WHEN** thiết bị báo Developer Mode chưa bật
- **THEN** hệ thống báo `DEVELOPER_MODE_REQUIRED` kèm đường dẫn cài đặt trên iPhone để bật

### Requirement: Báo capability theo từng metric
Sau khi kiểm tra thiết bị, hệ thống SHALL báo từng metric với trạng thái `supported`, `unsupported` hoặc `unknown`, kèm lý do, nguồn, phạm vi (process/display) và đơn vị. Metric `unsupported` SHALL hiển thị "N/A" kèm lý do, không hiển thị 0.

#### Scenario: FPS không khả dụng trên iOS
- **WHEN** dịch vụ đồ họa không trả dữ liệu FPS cho thiết bị đã chọn
- **THEN** `display.fps` có trạng thái `unsupported` kèm lý do, CPU/RAM vẫn có thể đo, và giao diện ghi rõ phiên đang ở chế độ thiếu FPS

#### Scenario: Metric Android khác định nghĩa với iOS
- **WHEN** thiết bị đã chọn là Android
- **THEN** metric bộ nhớ được báo là `process.memory.pss`, không phải `process.memory.footprint`, và đơn vị/nguồn hiển thị đúng theo adapter Android

### Requirement: Chọn app và resolve process
Hệ thống SHALL liệt kê app trên thiết bị đã chọn kèm tìm kiếm, bundle ID/package, version/build nếu có, và resolve PID đang chạy theo bundle ID/package. Nếu không tìm thấy process hoặc kết quả có nhiều process mơ hồ, hệ thống SHALL từ chối và SHALL NOT chọn PID chỉ theo tên trùng.

#### Scenario: App chưa chạy
- **WHEN** người dùng chọn Dancing Road nhưng app chưa mở trên điện thoại
- **THEN** hệ thống báo `APP_NOT_RUNNING`, hướng dẫn mở app rồi bấm Kiểm tra lại, và nút Start vẫn bị vô hiệu

#### Scenario: Resolve thành công
- **WHEN** app đang chạy và có đúng một process khớp bundle ID
- **THEN** giao diện hiển thị PID, version/build (nếu biết) và bật nút Start khi các metric tối thiểu (CPU hoặc bộ nhớ) có trạng thái `supported` hoặc `unknown`

#### Scenario: Bundle ID không hợp lệ
- **WHEN** yêu cầu resolve chứa bundle ID/package không đúng định dạng tên miền đảo ngược
- **THEN** backend trả lỗi đầu vào và không chạy lệnh nào trên thiết bị
