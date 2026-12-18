# Spec Delta

## Purpose

Cho người dùng macOS cài Devkit lần đầu bằng một lệnh, sau đó cập nhật ngay trong app mà không phải mở DMG và kéo vào Applications. Việc cập nhật vẫn an toàn: kiểm tra toàn vẹn, khôi phục khi lỗi và có đường lui thủ công.

## ADDED Requirements

### Requirement: Cài lần đầu bằng một lệnh
Repo SHALL cung cấp script cài cho macOS, chạy được bằng `curl -fsSL <url>/install.sh | bash`. Script SHALL tải bản `.zip` đúng kiến trúc máy (`arm64` hoặc `x64`) từ GitHub Release mới nhất (không lấy bản nháp hay pre-release), đặt `Devkit.app` vào `/Applications`, rồi mở app. Script SHALL chỉ dùng công cụ có sẵn trên macOS 13+ và SHALL NOT gọi `sudo`.

#### Scenario: Cài mới trên Apple Silicon
- **WHEN** người dùng chạy lệnh cài trên Mac Apple Silicon chưa có Devkit
- **THEN** `/Applications/Devkit.app` là bản `arm64` mới nhất, mở được ngay, không cần thao tác trong Privacy & Security

#### Scenario: Terminal chạy dưới Rosetta
- **WHEN** lệnh cài chạy trong Terminal dưới Rosetta trên Mac Apple Silicon
- **THEN** script vẫn chọn bản `arm64` theo phần cứng thật

#### Scenario: Không ghi được vào /Applications
- **WHEN** tài khoản hiện tại không có quyền ghi `/Applications`
- **THEN** script cài vào `~/Applications/Devkit.app` và in rõ vị trí đã cài

### Requirement: Kiểm tra toàn vẹn trước khi cài
Script cài và updater trong app SHALL kiểm tra SHA-256 của file tải về với checksum công bố trên GitHub Release, trước khi giải nén hoặc thay app. Nếu Release không có checksum hoặc checksum không khớp, quá trình SHALL dừng và bản đang cài SHALL giữ nguyên.

#### Scenario: Checksum không khớp
- **WHEN** file tải về có SHA-256 khác checksum của Release
- **THEN** script/updater báo lỗi bằng tiếng Việt, xóa file tạm và không thay đổi `Devkit.app` hiện có

#### Scenario: Release thiếu checksum
- **WHEN** Release không có digest SHA-256 lẫn file `.sha256` cho asset `.zip`
- **THEN** script dừng; updater trong app không tự thay app mà chuyển sang cập nhật thủ công

### Requirement: Cập nhật trong app tự thay và mở lại
Trên macOS, khi người dùng xác nhận cập nhật, Devkit SHALL:
- tải và kiểm tra bản mới;
- dừng backend như khi thoát bình thường;
- thay `Devkit.app` tại đúng vị trí đang chạy;
- mở lại Devkit bản mới.

Người dùng SHALL NOT phải mở DMG hay kéo thả.

#### Scenario: Cập nhật thành công
- **WHEN** Devkit 1.2.6 đang chạy từ `/Applications` và người dùng bấm cập nhật lên 1.2.7 rồi xác nhận
- **THEN** Devkit đóng, trong vòng 60 giây Devkit 1.2.7 tự mở tại `/Applications/Devkit.app`, và cài đặt cùng lịch sử vẫn còn nguyên

#### Scenario: Có tác vụ đang chạy
- **WHEN** người dùng bấm cập nhật trong lúc đang có lệnh hoặc phiên đo chạy
- **THEN** Devkit hỏi xác nhận dừng tác vụ trước khi thoát; nếu người dùng hủy, không có gì bị thay

### Requirement: Khôi phục khi thay app thất bại
Nếu thay app thất bại, hoặc bản mới không đúng phiên bản và kiến trúc mong đợi, hệ thống SHALL khôi phục `Devkit.app` cũ tại vị trí cũ, mở lại bản cũ và ghi lý do vào log cập nhật. Hệ thống SHALL NOT để lại tình trạng không có `Devkit.app` nào chạy được.

#### Scenario: Thay app bị từ chối giữa chừng
- **WHEN** bước sao chép bản mới thất bại do không có quyền hoặc hết dung lượng
- **THEN** bản cũ được khôi phục và mở lại, lần mở sau Devkit hiện thông báo cập nhật thất bại kèm lý do

### Requirement: Quay về cập nhật thủ công khi không tự thay được
Updater SHALL phát hiện trước các trường hợp không thể tự thay app và chuyển sang cách thủ công, kèm lý do và hướng dẫn bằng tiếng Việt. Cách thủ công là mở file tải về như bản hiện tại. Các trường hợp:
- app chạy từ ổ DMG;
- app bị App Translocation;
- thư mục chứa app không ghi được;
- Release thiếu checksum.

#### Scenario: App đang chạy từ DMG
- **WHEN** người dùng mở Devkit trực tiếp từ ổ DMG rồi bấm cập nhật
- **THEN** Devkit không thử thay app, mà hướng dẫn kéo Devkit vào Applications hoặc chạy lệnh cài

#### Scenario: macOS chặn quyền sửa app
- **WHEN** macOS từ chối ghi vào `Devkit.app` (quyền App Management)
- **THEN** bản cũ vẫn chạy được, và Devkit hướng dẫn cấp quyền trong System Settings → Privacy & Security → App Management hoặc cài lại bằng lệnh cài

### Requirement: Chỉ thay đổi Devkit.app
Script cài và quá trình tự cập nhật SHALL chỉ tạo, thay hoặc xóa `Devkit.app` cùng các file tạm của chính nó. Chúng SHALL NOT sửa dữ liệu trong `~/Library/Application Support/Devkit`, không gọi `sudo`, và chỉ gỡ thuộc tính quarantine trên `Devkit.app` vừa cài.

#### Scenario: Dữ liệu người dùng được giữ
- **WHEN** cập nhật hoặc cài lại bằng script trên máy đã có dữ liệu Devkit
- **THEN** settings, lịch sử và phiên đo hiệu năng trước đó vẫn hiển thị sau khi mở bản mới

### Requirement: README hướng dẫn cài và cập nhật trên macOS
README SHALL có mục hướng dẫn cài Devkit trên macOS, gồm:
- lệnh cài một dòng (sao chép được) trỏ tới `install.sh` trên nhánh `main`;
- script làm gì và cài vào đâu (`/Applications` hoặc `~/Applications`);
- yêu cầu macOS 13+;
- cách cài thủ công bằng DMG;
- cách cập nhật trong app;
- cách gỡ cài đặt.

#### Scenario: Người dùng mới làm theo README
- **WHEN** một người chưa từng cài Devkit mở README và chạy đúng lệnh cài trong mục macOS
- **THEN** Devkit được cài và mở được mà không cần tài liệu nào khác

#### Scenario: Lệnh trong README khớp script thật
- **WHEN** chạy test tài liệu
- **THEN** URL trong lệnh cài của README trỏ đúng tới `install.sh` có trong repo, và các biến môi trường README nhắc tới (`DEVKIT_INSTALL_DIR`, `DEVKIT_ZIP`) đều được `install.sh` hỗ trợ

### Requirement: README có mục cài đặt nhanh theo nền tảng
Ngay đầu README SHALL có mục "Cài đặt nhanh": macOS chạy lệnh trong Terminal (link tới mục hướng dẫn macOS), Windows tải `Devkit-<version>-Windows-x64-Setup.exe` trong bản phát hành mới nhất (link tới trang Releases).

#### Scenario: Người dùng Windows mở README
- **WHEN** người dùng Windows đọc phần đầu README
- **THEN** họ thấy link tới trang Releases mới nhất và tên file Setup.exe cần tải, không phải đọc mục chạy từ mã nguồn

### Requirement: README nêu rõ mức tin cậy và cách chuyển từ bản cũ
README SHALL ghi rõ hai điểm:
- **Mức tin cậy:** app chưa có Apple Developer ID/notarization; script gỡ quarantine và chỉ dựa vào HTTPS tới GitHub cùng checksum SHA-256.
- **Chuyển từ bản cũ:** máy đang dùng bản ≤ 1.2.6 cần cập nhật thủ công một lần cuối, hoặc chạy lệnh cài để lên bản tự cập nhật.

#### Scenario: Người dùng bản cũ đọc README
- **WHEN** người dùng Devkit 1.2.6 trên Mac đọc mục cập nhật trong README
- **THEN** họ biết phải làm gì để lần cập nhật sau không cần kéo thả nữa

### Requirement: Bản phát hành hỗ trợ tự cập nhật
Mỗi GitHub Release SHALL có:
- `Devkit-<version>-macOS-arm64.zip` và `Devkit-<version>-macOS-x64.zip`, mỗi file kèm checksum SHA-256;
- `.dmg` cho cài thủ công;
- phần ghi chú có mục "Cài đặt" đứng trước changelog: lệnh Terminal cài trên macOS kèm link tới hướng dẫn trong README, và tên file Setup.exe cho Windows.

Pipeline phát hành SHALL kiểm tra việc cài bằng script và việc thay app trên runner macOS của cả hai kiến trúc trước khi công bố Release.

#### Scenario: Thiếu file zip của một kiến trúc
- **WHEN** build `x64` không tạo được `.zip`
- **THEN** workflow thất bại và Release không được công bố

#### Scenario: Ghi chú bản phát hành có hướng dẫn cài
- **WHEN** workflow tạo Release cho tag `v1.2.9`
- **THEN** ghi chú Release bắt đầu bằng lệnh `curl … install.sh | bash` cho macOS và tên `Devkit-1.2.9-Windows-x64-Setup.exe` cho Windows, sau đó mới tới changelog tự sinh
