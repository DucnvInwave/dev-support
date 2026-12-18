# Spec Delta

## Purpose

Quản lý vòng đời một phiên đo hiệu năng trên thiết bị thật, từ lúc Start tới Stop: thu mẫu từng metric, xử lý mất kết nối và đổi process, đánh dấu sự kiện, và hiển thị dashboard realtime trung thực.

## ADDED Requirements

### Requirement: Một phiên đo tại một thời điểm
Hệ thống SHALL chỉ cho phép một phiên đo đang chạy (một thiết bị, một app). Yêu cầu Start khi đã có phiên đang chạy SHALL bị từ chối kèm thông báo.

#### Scenario: Start phiên thứ hai
- **WHEN** một phiên đang ghi và người dùng gửi yêu cầu Start khác
- **THEN** hệ thống từ chối với thông báo "Một phiên đo đang chạy" và phiên hiện tại không bị ảnh hưởng

### Requirement: Thu mẫu metric có timestamp riêng
Trong phiên đo, hệ thống SHALL thu `process.cpu` và bộ nhớ của process theo chu kỳ đã cấu hình (mặc định 1 giây), cùng FPS theo chu kỳ của nguồn nếu được hỗ trợ. Mỗi mẫu SHALL có số thứ tự tăng dần trong phiên, thời gian trôi qua tính bằng đồng hồ monotonic, timestamp UTC, metric key, scope, PID, giá trị, đơn vị, chất lượng và nguồn. Các metric SHALL NOT được ghép bằng cách giả định cùng timestamp.

#### Scenario: Mẫu CPU và bộ nhớ đầu tiên
- **WHEN** phiên iOS bắt đầu với chu kỳ 1000 ms
- **THEN** trong vòng 3 giây dashboard nhận được ít nhất một mẫu `process.cpu` (đơn vị percent, kèm nhãn quy ước CPU gốc) và một mẫu `process.memory.footprint` (giá trị gốc là bytes, hiển thị MiB = bytes/1048576)

#### Scenario: Giá trị không hợp lệ từ nguồn
- **WHEN** công cụ đo trả về dòng sai định dạng, giá trị NaN/Infinity hoặc thiếu trường bắt buộc
- **THEN** dòng đó bị bỏ, sự kiện cảnh báo được ghi vào phiên, và không có mẫu 0 nào được tạo thay thế

### Requirement: Gap và trạng thái stale khi mất dữ liệu
Khi một luồng metric ngừng gửi dữ liệu quá 3 chu kỳ hoặc thiết bị mất kết nối, hệ thống SHALL ghi sự kiện gap, chuyển phiên sang trạng thái Degraded và đánh dấu metric là stale trên UI trong vòng 3 giây. Hệ thống SHALL NOT nội suy hoặc ghi 0 cho khoảng mất dữ liệu, và SHALL kết thúc phiên nếu không khôi phục được trong thời gian chờ reconnect (mặc định 30 giây, cấu hình được).

#### Scenario: Rút cáp USB rồi cắm lại trong 30 giây
- **WHEN** đang ghi thì rút cáp, sau 10 giây cắm lại và cùng process vẫn chạy
- **THEN** phiên có sự kiện gap với lý do `DEVICE_DISCONNECTED`, UI hiện stale trong lúc mất kết nối, rồi tiếp tục ghi khi dữ liệu trở lại

#### Scenario: Không khôi phục được
- **WHEN** thiết bị mất kết nối lâu hơn thời gian chờ reconnect
- **THEN** phiên được kết thúc với trạng thái `interrupted`, các mẫu đã thu vẫn được lưu

### Requirement: Kết thúc phiên khi process thay đổi
Nếu app thoát hoặc PID của bundle ID thay đổi trong lúc ghi, hệ thống SHALL kết thúc phiên hiện tại (sự kiện `PID_CHANGED` hoặc app exited) và yêu cầu người dùng Start lại. Hệ thống SHALL NOT nối dữ liệu của process mới vào phiên cũ.

#### Scenario: Game bị crash và mở lại
- **WHEN** đang ghi phiên với PID 123 thì app crash và được mở lại với PID 456
- **THEN** phiên PID 123 kết thúc kèm sự kiện `PID_CHANGED`, không có mẫu nào của PID 456 nằm trong phiên đó

### Requirement: Stop an toàn và idempotent
Stop SHALL dừng mọi tiến trình con do phiên tạo ra, flush dữ liệu và chuyển phiên sang trạng thái kết thúc trong vòng 5 giây ở điều kiện bình thường. Gọi Stop nhiều lần SHALL cho cùng kết quả. Khi Devkit tắt, phiên đang chạy SHALL được dừng và lưu như khi gọi Stop. Hệ thống SHALL NOT dừng tiến trình không do Devkit tạo (ví dụ tunnel của Xcode).

#### Scenario: Bấm Stop hai lần
- **WHEN** người dùng bấm Stop rồi bấm Stop lần nữa
- **THEN** lần thứ hai trả về phiên đã kết thúc như lần đầu, không báo lỗi và không tạo dữ liệu trùng

#### Scenario: Đóng Devkit khi đang ghi
- **WHEN** người dùng thoát ứng dụng Devkit trong lúc phiên đang ghi
- **THEN** tiến trình đo bị dừng, dữ liệu đã thu được lưu và phiên có trạng thái kết thúc hợp lệ

### Requirement: Marker thủ công
Trong phiên đang ghi, người dùng SHALL thêm được marker tại thời điểm hiện tại, chọn từ danh sách gợi ý (Start Gameplay, Load Scene, Show Ads, Return Home, Background) hoặc nhập Custom tối đa 100 ký tự. Marker SHALL được lưu thành sự kiện với thời gian trôi qua của phiên và hiển thị trên biểu đồ.

#### Scenario: Thêm marker Show Ads
- **WHEN** người dùng bấm Add Marker và chọn "Show Ads" ở giây 42
- **THEN** phiên có sự kiện marker "Show Ads" tại khoảng 42 giây và biểu đồ hiện vạch đánh dấu tương ứng

#### Scenario: Marker khi không có phiên
- **WHEN** gửi yêu cầu thêm marker khi không có phiên đang ghi
- **THEN** hệ thống từ chối và không ghi sự kiện

### Requirement: Dashboard realtime trung thực
Màn hình đo SHALL hiển thị thẻ cho từng metric (hiện tại, trung bình, đỉnh, chất lượng), biểu đồ đường giữ 60–300 giây gần nhất cập nhật khoảng 1 lần/giây, đồng hồ thời gian phiên và trạng thái phiên. Màu theo metric SHALL ổn định, kèm chú thích và trạng thái dạng chữ. Khi dữ liệu stale, giá trị cuối SHALL NOT hiển thị như giá trị live.

#### Scenario: Metric bị stale
- **WHEN** luồng bộ nhớ không có mẫu mới trong hơn 3 chu kỳ
- **THEN** thẻ bộ nhớ hiển thị nhãn "Mất dữ liệu" và giá trị cuối được làm mờ/ghi rõ thời điểm, biểu đồ có khoảng trống thay vì nối đường

#### Scenario: FPS ở chế độ display
- **WHEN** đang hiển thị `display.fps` trên iOS
- **THEN** thẻ FPS ghi rõ đây là FPS của màn hình (display), không khẳng định là FPS riêng của app

### Requirement: Chỉ số phụ cho game trên iOS
Khi đo trên iOS, hệ thống SHALL thu thêm các chỉ số phụ nếu thiết bị cung cấp: % sử dụng cả GPU (`gpu.utilization`), nhiệt độ pin (`device.battery.temperature`, °C), mức pin (`device.battery.level`), số luồng của game (`process.threads`), và ghi sự kiện khi trạng thái sạc thay đổi. Chỉ số phụ SHALL NOT làm phiên bị đánh dấu mất dữ liệu hay không bắt đầu được khi nguồn của nó không chạy. Hệ thống SHALL NOT hiển thị nhiệt độ CPU/GPU hay trạng thái nhiệt khi không có nguồn dữ liệu thật.

#### Scenario: Đo game trên iPad
- **WHEN** người dùng đo một game trên iPad iOS 17 qua cáp USB
- **THEN** dashboard có thêm các làn GPU (%), Nhiệt độ pin (°C), Mức pin (%) và Số luồng, mỗi làn có đơn vị và ghi chú phạm vi (ví dụ "cả GPU, không riêng app")

#### Scenario: Nguồn pin không chạy
- **WHEN** lệnh đọc pin không trả dữ liệu trong 10 giây đầu
- **THEN** phiên vẫn ghi CPU, bộ nhớ và FPS bình thường, không bị đánh dấu "Mất dữ liệu" vì thiếu chỉ số pin

#### Scenario: Máy đang sạc
- **WHEN** thiết bị đang sạc trong lúc đo
- **THEN** sự kiện "Thiết bị đang sạc pin" xuất hiện trong danh sách sự kiện, và nhận xét về pin ghi rõ con số không phản ánh mức hao pin thật

### Requirement: Nhận xét nhanh cho phiên đo
Chi tiết phiên đo SHALL có mục "Nhận xét nhanh" tính từ các mẫu đã ghi: nhiệt độ đầu → cuối và cao nhất, mức pin đầu → cuối và %/giờ (khi phiên dài ít nhất 2 phút), tỉ lệ mẫu FPS dưới 30 (không tính mẫu 0 khi màn hình đứng yên), và tỉ lệ mẫu GPU ≥ 90%. Mục này SHALL ẩn khi không có gì để nhận xét.

#### Scenario: Máy nóng trong lúc chơi
- **WHEN** nhiệt độ pin trong phiên lên tới 41 °C
- **THEN** nhận xét được đánh dấu cảnh báo và nhắc rằng từ khoảng 40 °C iOS thường hạ xung

### Requirement: Đo Android không làm game khựng
Khi đo trên Android, hệ thống SHALL thu CPU (từ `/proc`, cùng quy ước % một nhân với iOS), bộ nhớ PSS, FPS của layer app qua SurfaceFlinger, và các chỉ số phụ có sẵn (GPU trên chip Qualcomm, nhiệt độ và mức pin, trạng thái nhiệt, số luồng). Hệ thống SHALL NOT dùng lệnh đo làm process game phải tự dump dữ liệu theo chu kỳ, vì việc đó làm game đứng hình và làm sai FPS.

#### Scenario: Đọc bộ nhớ trong lúc chơi
- **WHEN** phiên đo Android đang ghi PSS mỗi 2 giây trong lúc chơi game 60 FPS
- **THEN** PSS được đọc bằng `dumpsys meminfo --local` và FPS không tụt theo chu kỳ đọc bộ nhớ

#### Scenario: Quảng cáo che game
- **WHEN** một quảng cáo toàn màn hình của SDK quảng cáo (Unity Ads, Pangle, AdMob, …) che game trong lúc đo
- **THEN** FPS chuyển sang đo layer đang vẽ, danh sách sự kiện có "Quảng cáo đang che game" kèm tên activity, và khi quay lại game có sự kiện đo lại layer game

#### Scenario: Máy không phải chip Qualcomm
- **WHEN** điện thoại không cho đọc `/sys/class/kgsl/kgsl-3d0/gpubusy`
- **THEN** GPU được báo "Không hỗ trợ" kèm lý do, các chỉ số khác vẫn đo bình thường
