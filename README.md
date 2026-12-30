# devkit.

Website local dành cho developer và QC, hỗ trợ Firebase DebugView, upload Crashlytics native symbols và mở Android Device Monitor. Giao diện tiếng Việt, responsive, có tìm kiếm Ctrl+K, sáng/tối, lịch sử thao tác và log thực thi.

![Trang Tổng quan của Devkit](docs/images/overview.png)

## Cài đặt nhanh

| Hệ điều hành | Cách cài |
|---|---|
| **macOS 13+** (Apple Silicon và Intel) | Mở **Terminal** và chạy lệnh bên dưới. Chi tiết: [Cài đặt trên macOS](#cài-đặt-trên-macos). |
| **Windows 10/11 x64** | Tải `Devkit-<version>-Windows-x64-Setup.exe` trong [bản phát hành mới nhất](https://github.com/DucnvInwave/dev-support/releases/latest), chạy file và chọn **Only for me** để sau này cập nhật không cần quyền Administrator. Chi tiết: [Ứng dụng Electron](#ứng-dụng-electron--windows-và-macos). |

```sh
curl -fsSL https://raw.githubusercontent.com/DucnvInwave/dev-support/main/install.sh | bash
```

Sau khi cài, Devkit tự kiểm tra và cập nhật bản mới ngay trong app trên cả hai hệ điều hành, xem [Kiểm tra cập nhật trong app](#kiểm-tra-cập-nhật-trong-app).

## Chạy từ mã nguồn

Yêu cầu **Node.js 20+**. Không cần cài dependency.

```powershell
cd D:\dev-support
npm start
```

Mở **http://localhost:3210**. Chạy `npm run dev` để Node tự khởi động lại khi sửa backend; tải lại trình duyệt sau khi sửa frontend. Đổi port bằng `$env:PORT = '4000'` trước khi chạy.

Chỉ chạy một trong hai lệnh `npm start` hoặc `npm run dev` trên cùng cổng. Nếu cổng 3210 đã được sử dụng, mở trang đang chạy tại địa chỉ trên, hoặc nhấn Ctrl+C ở terminal chạy phiên cũ rồi khởi động lại. Khi dùng `npm run dev`, nhấn Ctrl+C để thoát cả chế độ watch trước khi chạy lệnh khác. Có thể chọn cổng khác trong PowerShell:

```powershell
$env:PORT = '3211'
npm start
```

Khi đó mở **http://localhost:3211**. Server sẽ báo rõ khi trùng cổng và giữ nguyên tiến trình đang sử dụng cổng đó.

## Cấu hình công cụ

- **ADB:** Cài Android SDK Platform Tools. Devkit tự tìm qua `ANDROID_SDK_ROOT`, `ANDROID_HOME`, Android SDK mặc định, SDK đi kèm Unity Hub trên Windows và `PATH`. Có thể ghi đè Android SDK root hoặc đường dẫn `adb.exe` trong **Cài đặt**. Bật USB debugging và cấp quyền trên điện thoại. Khi có nhiều thiết bị, chọn đúng thiết bị trước khi chạy.
- **Firebase CLI:** Upload native symbols còn cần Java cài trên máy (khuyến nghị JDK 17 64-bit). Bộ cài Electron chưa kèm Java. Kiểm tra `java -version`; có thể đặt `JAVA_HOME` tới JDK, sau đó thoát hẳn Devkit và mở lại để nhận môi trường mới. Cài `npm install -g firebase-tools`, sau đó chạy `firebase login` trong terminal bằng cùng tài khoản người dùng đang chạy Devkit. Có thể đặt đường dẫn `firebase.cmd` hoặc `firebase.js` trong Cài đặt. Tài khoản cần quyền upload symbols cho Firebase app đã chọn. Việc phát hiện CLI chưa đồng nghĩa đã đăng nhập.
- **Android Monitor:** Cần Android SDK Tools cũ có `tools/monitor.bat` trên Windows hoặc `tools/monitor` trên macOS, cùng Java/SWT tương thích với hệ điều hành và kiến trúc máy. Bản SDK Tools cũ có thể không chạy trên Mac Apple Silicon. SDK mới đã loại bỏ công cụ này. Chọn SDK root phù hợp trong Cài đặt. Tùy chọn Administrator dùng `Start-Process -Verb RunAs -WindowStyle Hidden`; Windows có thể yêu cầu chấp nhận UAC. Kết quả thành công xác nhận đã gửi yêu cầu mở tiến trình, không xác nhận GUI Java đã khởi động hoàn tất.

## Các thao tác

**Firebase DebugView** có sẵn lựa chọn mặc định **Dancing Road** với package `com.amanotes.pamadancingroad`. Chọn **Ứng dụng khác** để nhập package riêng. Ứng dụng ghi nhớ lựa chọn trên trình duyệt và giữ lại package tùy chỉnh đã lưu từ trước. Lệnh dùng thiết bị đã chọn:

```text
adb -s DEVICE_SERIAL shell setprop debug.firebase.analytics.app PACKAGE_NAME
adb -s DEVICE_SERIAL shell setprop debug.firebase.analytics.app .none.
```

Sau mỗi thao tác, server đọc lại thuộc tính bằng `getprop` để xác nhận. Xem sự kiện trong Firebase Console → Analytics → DebugView.

**Upload symbols:** App ID mặc định là `1:528923424982:android:46195f809d709f94`. Nhập App ID, kéo thả hoặc chọn một file `.zip` tối đa 1 GB rồi nhấn Upload. Trình duyệt chuyển file đến backend local; backend thực thi:

```text
firebase crashlytics:symbols:upload --app=APP_ID "LOCAL_TEMP_FILE.zip" --non-interactive
```

Thanh tiến độ thể hiện bước chuyển file đến backend. Quá trình Firebase upload được theo dõi qua log và trạng thái tác vụ. File tạm được xóa sau khi CLI kết thúc, kể cả khi thất bại. Cần dùng native symbols phù hợp với đúng bản build; file ZIP có chữ ký hợp lệ vẫn có thể bị Firebase từ chối nếu không có symbols hợp lệ.

## Đọc & định dạng JSON

![JSON Formatter với nội dung gốc, bản định dạng và cây thông tin](docs/images/json-formatter.png)

Mở **Đọc & định dạng JSON** từ menu hoặc trang Tổng quan. Không gian làm việc gồm 3 cột: nội dung gốc, JSON đã định dạng và cây thông tin dễ đọc. Trên màn hình nhỏ, các cột tự xuống hàng.

- Dán nội dung, mở file hoặc kéo thả một file JSON tối đa **5 MB**. Có ví dụ Dancing Road để dùng thử.
- Thụt lề **2 dấu cách**, **4 dấu cách**, **tab**, hoặc **thu gọn một dòng**; sắp xếp tên trường ở mọi cấp; Unicode giữ nguyên hoặc chuyển thành `\uXXXX`; xuống dòng LF hoặc CRLF. Tùy chọn CRLF được giữ khi sao chép/tải file.
- Có thể sửa trực tiếp ở cả cột JSON gốc và cột đã định dạng. Khi gõ ở cột 2, nội dung gốc được đồng bộ; con trỏ và nội dung đang gõ được giữ nguyên, kể cả JSON chưa hợp lệ. Cây thông tin và chức năng sao chép/tải xuống chỉ sẵn sàng khi JSON hợp lệ. Nhấn **Định dạng** để áp dụng lại kiểu trình bày đã chọn.
- Ở cột thông tin, bấm **Sửa** tại trường hoặc nhóm để đổi tên trường, kiểu dữ liệu và giá trị. Văn bản nhập trực tiếp; nhóm/danh sách nhập dạng JSON. **Lưu** kiểm tra dữ liệu rồi cập nhật cả 3 cột; **Hủy** hoặc Esc bỏ phần đang sửa. Hoạt động cả khi phóng to.
- Tự động định dạng sau khi nhập hoặc nhấn **Định dạng** khi tắt tự động. JSON sai được báo dòng/cột; kết quả cũ bị xóa để tránh dùng nhầm.
- Hai cột mã JSON có màu riêng cho tên trường, văn bản, số, boolean và null; ngoặc và đường thụt lề đổi màu theo cấp lồng nhau. Có số dòng và làm nổi bật cặp ngoặc khi đặt con trỏ cạnh ngoặc. Hoạt động ở giao diện sáng/tối và khi phóng to; không thay đổi dữ liệu hoặc nội dung sao chép/tải xuống. Lớp màu chỉ dựng các dòng đang xem để giữ giao diện nhẹ; dòng thu gọn quá dài có giới hạn số token được tô cùng lúc.
- Mỗi cột có nút **Phóng to** để mở cửa sổ rộng gần toàn màn hình. Vẫn có thể sửa nội dung gốc, sao chép/tải kết quả hoặc mở/thu nhóm thông tin trong cửa sổ này. Nhấn **Thu nhỏ** hoặc **Esc** để trở lại 3 cột; nội dung được giữ nguyên.
- Cây thông tin có thể mở/thu từng nhóm, hiển thị loại dữ liệu và số phần tử. Nhóm lớn tải thêm 50 mục mỗi lần; văn bản dài chỉ xem trước 2.000 ký tự ở cây, bản JSON vẫn giữ toàn bộ nội dung.
- Giữ nguyên biểu diễn số (kể cả ID dài), thứ tự phần tử mảng và các tên trường trùng. Tên trường trùng có cảnh báo. Hỗ trợ JSON chuẩn; không tự sửa JSON sai, không hỗ trợ comment hoặc dấu phẩy cuối.
- Sao chép hoặc tải file `.json`. Dữ liệu chỉ nằm trong bộ nhớ trang, không gửi lên backend, không lưu history/localStorage; tải lại trang sẽ xóa nội dung. Giới hạn lồng nhau 128 cấp, kết quả tối đa 20 MB.

Sau khi cập nhật phiên bản có công cụ JSON, khởi động lại backend để nạp đường dẫn phục vụ hai module JavaScript mới, rồi tải lại trình duyệt.

## Xem bảng CSV

![CSV Viewer hiển thị bảng dữ liệu ví dụ](docs/images/csv-viewer.png)

Mở **Xem bảng CSV** từ menu hoặc trang Tổng quan. Chọn/kéo thả file `.csv`, `.tsv`, hoặc mở **Dán nội dung CSV** rồi nhấn **Xem bảng**. Có ví dụ Dancing Road để dùng thử.

- Nhận diện tự động dấu phẩy, chấm phẩy, tab hoặc gạch đứng; có thể chọn lại bằng tay. Đọc được dòng `sep=;` của Excel, dấu ngoặc kép kép và ô có xuống dòng.
- Bảng mã mặc định nhận diện UTF-8 và BOM của UTF-16 LE/BE. Có lựa chọn UTF-8, UTF-16 LE/BE, Windows-1252 và Windows-1258. Tùy chọn encoding áp dụng cho file, nội dung dán đã là văn bản Unicode.
- Bật/tắt dòng đầu là tiêu đề và bỏ qua dòng trống. Dòng có số ô khác nhau được cảnh báo, giữ toàn bộ ô thừa và để trống vị trí thiếu.
- Tìm trong toàn bộ dữ liệu, hỗ trợ tìm tiếng Việt không dấu. Bấm tiêu đề cột để sắp xếp tăng/giảm; thứ tự sắp xếp tự nhiên theo văn bản. Giá trị vẫn là chuỗi, giữ số 0 đầu, ID dài và nội dung bắt đầu bằng dấu `=`.
- Chọn 50/100/250 dòng mỗi trang; bảng giữ tối đa 10.000 ô trên một trang khi có nhiều cột. Tiêu đề và số dòng được giữ khi cuộn. Bấm vào ô để xem/sao chép toàn bộ nội dung hoặc **Phóng to bảng**, nhấn Esc để thu nhỏ.
- Giới hạn file/nội dung 10 MB, 100.000 bản ghi (gồm tiêu đề), 1.000 cột và 1.000.000 ô. Khi vượt giới hạn, công cụ báo lỗi thay vì cắt dữ liệu.
- CSV được xử lý trong trình duyệt, không gửi lên backend và không lưu vào history/localStorage. Nội dung mất khi tải lại trang. Đây là trình xem; file gốc không bị sửa.

Sau khi cập nhật tính năng CSV, khởi động lại Node một lần để nạp các đường dẫn module mới, rồi tải lại trình duyệt.

## Config Editor (Claude & Codex)

![Config Editor đang mở settings.json của Claude Code](docs/images/config-editor.png)

Mở **Config Editor** từ menu để sửa trực tiếp các file cấu hình trên máy đang chạy Devkit (chỉ bản local):

| Nhóm | File | Định dạng |
| --- | --- | --- |
| Claude | `~/.claude.json`, `~/.claude/settings.json` | JSON |
| Codex | `~/.codex/config.toml`, `~/.codex/auth.json` | TOML / JSON |

- `~` là thư mục người dùng của máy hiện tại (`C:\Users\<tên>` trên Windows, `/Users/<tên>` trên macOS), nên cùng một bản Devkit dùng được trên mọi máy. Nếu đặt biến môi trường `CLAUDE_CONFIG_DIR` hoặc `CODEX_HOME`, Devkit dùng các thư mục đó giống Claude Code/Codex.
- Trình soạn thảo tô màu cú pháp JSON/TOML (khóa, chuỗi, số, ngày giờ, comment, tên bảng `[section]`), tô cặp ngoặc theo cấp và làm nổi cặp ngoặc tại con trỏ.
- **Phóng to:** nút **Phóng to** (hoặc `Ctrl/Cmd+Shift+E`) mở khung soạn thảo gần toàn màn hình, vẫn giữ tìm kiếm, kiểm tra định dạng và nút Lưu; `Esc` hoặc **Thu nhỏ** để quay lại.
- **Tìm kiếm:** `Ctrl/Cmd+F` mở ô tìm, `Enter`/`Shift+Enter` (hoặc `F3`) chuyển kết quả, `Aa` để phân biệt hoa/thường, `Esc` quay lại ô soạn thảo. `Ctrl/Cmd+H` mở **Thay thế** (`Enter` thay một, `Ctrl+Enter` thay tất cả; `Ctrl+Z` để hoàn tác).
- Định dạng được kiểm tra ngay khi gõ (JSON và TOML 1.0) và báo dòng/cột lỗi. Nút **Lưu** bị khóa khi nội dung sai định dạng; server kiểm tra lại lần nữa trước khi ghi.
- Nếu file bị Claude/Codex ghi lại sau khi bạn mở, Devkit báo xung đột thay vì ghi đè âm thầm.
- Mỗi lần lưu, bản cũ được sao lưu vào `config-backups/` trong thư mục dữ liệu Devkit (giữ 10 bản gần nhất); nút **Nạp bản sao lưu gần nhất** đưa bản đó vào trình soạn thảo.
- File chưa tồn tại sẽ được tạo khi lưu. Khởi động lại Claude Code/Codex để áp dụng thay đổi.

## RC Sandbox (Dancing Road)

Mở **RC Sandbox** từ menu để soạn thử condition và A/B test Remote Config của Dancing Road mà **không ghi vào Firebase Remote Config** (chỉ bản local):

- Nhập tên và mật khẩu QC (chính là khóa admin trong popup RC Conditions của game). Có thể chọn nhớ trên máy này.
- Tạo bản nháp hoặc nhân bản condition / A/B test từ Firebase, sửa giá trị, xem **What it changes** (từng field so với giá trị mặc định trên Firebase, field game bỏ qua, JSON hỏng).
- **Send to device**: gửi bản nháp sang máy test theo mã máy (`QC-XXXX`, hiện trong popup RC Conditions) hoặc mã QR. Tester vẫn tự bấm Apply trong game.
- Dùng chung dữ liệu với trang https://dancing-road.web.app. Trình duyệt chỉ gọi server Devkit; server chuyển tiếp `/api/rc/*` sang máy chủ QC. Không lưu mật khẩu trong mã nguồn.
- Giao diện nằm trong `public/rc-sandbox/`, được chép từ trang QC bằng `npm run sync:rc` (đừng sửa tay các file đó). Biến môi trường `DEVKIT_RC_API` đổi máy chủ QC khi cần thử.

## Check performance (iOS & Android)

![Đo hiệu năng trực tiếp: CPU, bộ nhớ, FPS, GPU và nhiệt độ pin](docs/images/perf-live.png)

![Báo cáo phiên đo đã lưu với nhận xét nhanh, bảng tóm tắt và biểu đồ](docs/images/perf-report.png)

*Ảnh minh họa dùng dữ liệu của chế độ mô phỏng, không phải số đo trên máy thật.*

Mở **Check performance** trong nhóm **Analysis** ở menu bên trái (cùng nhóm với Android Monitor) hoặc từ trang Tổng quan. Công cụ đo CPU, bộ nhớ và FPS của game trên thiết bị thật qua cáp USB, không cần mở Xcode, không cần jailbreak. Các bước: chọn thiết bị → kiểm tra điều kiện → chọn ứng dụng đang chạy → **Bắt đầu đo** → thêm marker (Start Gameplay, Load Scene, Show Ads, Return Home, Background hoặc Custom) → **Dừng và lưu** → xem tóm tắt, xuất CSV/JSON.

**Trạng thái hiện tại:** đo được trên iOS (đã thử với iPad 10, iPadOS 17.4.1) và Android (đã thử với Redmi Note 11, Android 13) qua cáp USB, từ Windows. Kết quả thử trên máy thật ghi ở [docs/perf-monitor-poc.md](docs/perf-monitor-poc.md).

**Yêu cầu cho iOS trên máy tính** (điện thoại không cần cài gì):

- **Python 3.9 trở lên.** Devkit tự tìm `py -3` / `python` / `python3` (Windows) hoặc `python3` / `python` (macOS), bỏ qua lối tắt Microsoft Store giả. Nếu chưa có, bấm nút **Cài Python bằng winget** (Windows, cài cho riêng người dùng, không cần quyền Administrator) hoặc **Cài Python bằng Homebrew** (macOS) ngay trong màn hình thiết lập. Máy không có winget/Homebrew thì Devkit báo rõ và đưa link tải từ python.org (Windows nhớ tick **Add python.exe to PATH**). Devkit tự tìm Python vừa cài trong thư mục mặc định; nếu vẫn chưa thấy, thoát hẳn Devkit rồi mở lại để nhận PATH mới.
- **pymobiledevice3**: bấm nút **Cài pymobiledevice3**, Devkit chạy `pip install` bằng đúng Python đã phát hiện (Python của Homebrew chặn cài chung thì tự thử lại với `--user`). Vẫn có thể tự chạy lệnh, ví dụ `py -3 -m pip install -U pymobiledevice3` (Windows) hoặc `python3 -m pip install -U pymobiledevice3` (macOS). Log cài xem ở **Lịch sử thao tác**. Bản cài bằng `pipx` cũng được nhận. Có thể chỉ định đường dẫn python hoặc pymobiledevice3 trong **Cài đặt**.
- Windows cần driver Apple Mobile Device (cài iTunes hoặc Apple Devices). iPhone phải được **Tin cậy** máy tính và bật **Developer Mode**. iOS 17+ cần tunnel cho developer services; lệnh tunnel có thể cần quyền admin nên người dùng tự chạy. Devkit không tự chạy sudo/UAC, không tự Trust thiết bị.
- Bản TestFlight/App Store có thể không cho đo một số metric; Devkit báo từng metric là Hỗ trợ / Không hỗ trợ / Chưa xác định, metric không đo được hiện N/A kèm lý do (không hiện 0).

**Yêu cầu cho Android:**

- Chỉ cần **ADB** (Android SDK Platform-Tools, hoặc ADB đi kèm Android Studio / Unity). Devkit tự tìm như các công cụ Android khác; có thể chỉ đường dẫn trong **Cài đặt**. Điện thoại không cần root, không cần cài gì.
- Bật **Tùy chọn nhà phát triển → Gỡ lỗi USB** và bấm **Cho phép** khi điện thoại hỏi. Máy Xiaomi/MIUI không cần bật "USB debugging (Security settings)".
- Mở game trước rồi chọn ứng dụng trong Devkit. Danh sách ứng dụng hiện theo tên package (ví dụ `com.amanotes.pamadancingroad`).

**Ý nghĩa số liệu:**

- `process.cpu`: CPU của process, giữ nhãn quy ước gốc của nguồn. Không so sánh CPU giữa hai nguồn khác quy ước.
- `process.memory.footprint` (iOS) và `process.memory.pss` (Android) là hai định nghĩa khác nhau, không so sánh trực tiếp. Hiển thị MiB = bytes / 1048576, file xuất giữ bytes gốc.
- `display.fps` là FPS của màn hình, không khẳng định là FPS riêng của game, nhất là khi đang hiện quảng cáo hoặc app ở nền.
- **Android:**
  - `process.cpu` tính từ `/proc` theo cùng quy ước với iOS (100% = 1 nhân, có thể vượt 100%).
  - `process.memory.pss` đọc bằng `dumpsys meminfo --local` khoảng 2 giây một lần. Không dùng `dumpsys meminfo <pid>` thường, vì lệnh đó làm game đứng hình khoảng 0,2 giây mỗi lần đọc (đo trên Redmi Note 11: FPS tụt từ 60 xuống khoảng 40).
  - `surface.fps` đếm khung hình thật của layer game qua SurfaceFlinger (Unity vẽ vào SurfaceView). Khi quảng cáo toàn màn hình che game, Devkit chuyển sang đo layer quảng cáo và ghi sự kiện **Quảng cáo đang che game** để bạn tách đoạn đó ra. App ở nền hoặc không vẽ gì thì FPS = 0.
  - `gpu.utilization` chỉ có trên chip Qualcomm (GPU Adreno); máy khác báo Không hỗ trợ.
  - `device.thermal.status`: trạng thái nhiệt của Android, từ 0 (bình thường) đến 6 (sắp tắt máy). Từ mức 3 hệ thống bắt đầu hạ hiệu năng.
  - Nhiệt độ pin, mức pin, trạng thái sạc và số luồng có ý nghĩa như phía iOS.
- **Chỉ số phụ (iOS, phần lớn cũng có trên Android):**
  - `gpu.utilization`: % sử dụng của cả GPU (Device Utilization), không riêng app. GPU thường xuyên ≥ 90% nghĩa là game có thể đang nghẽn ở phần đồ họa.
  - `device.battery.temperature`: nhiệt độ pin (°C), gần với nhiệt độ thân máy, cập nhật chậm (vài chục giây). Từ khoảng 40 °C iOS thường hạ xung và FPS dễ tụt. iOS không cho đọc nhiệt độ CPU/GPU hay trạng thái nhiệt qua cáp.
  - `device.battery.level` và sự kiện cắm/rút sạc: dùng để ước lượng pin tụt bao nhiêu mỗi giờ. Khi máy đang sạc qua cáp, con số này không phản ánh mức hao pin thật.
  - `process.threads`: số luồng của game. Tăng mãi không giảm là dấu hiệu rò luồng.
  - Chi tiết phiên đo có mục **Nhận xét nhanh**: máy nóng lên bao nhiêu, pin tụt bao nhiêu %/giờ, FPS dưới 30 trong bao nhiêu % thời gian, GPU có bị nghẽn không.
- Mỗi metric có timestamp riêng. Khi mất kết nối, Devkit ghi sự kiện gap, đánh dấu "Mất dữ liệu" trong ≤ 3 giây, không nội suy và không ghi 0. Không khôi phục trong thời gian chờ (mặc định 30 giây) thì phiên kết thúc với trạng thái **Gián đoạn**. App thoát hoặc đổi PID thì phiên kết thúc, cần bắt đầu phiên mới.
- Tóm tắt gồm số mẫu hợp lệ, coverage, min/trung bình/median/p95/max. p95 là percentile theo mẫu (khoảng 1 mẫu/giây), không phải percentile theo frame.

**Lưu trữ và xuất file:** mỗi phiên là một thư mục trong `perf-sessions/` của thư mục dữ liệu Devkit (`.local/` khi chạy mã nguồn; bấm **Mở thư mục** ở tab **Phiên đã lưu** để mở nơi chứa tất cả phiên, hoặc trong chi tiết một phiên để mở đúng thư mục phiên đó). Phiên đang ghi khi Devkit bị tắt đột ngột được đánh dấu **Gián đoạn** ở lần mở sau, giữ các mẫu đã ghi. CSV dạng long format (mỗi dòng một mẫu hoặc một sự kiện, UTF-8 có BOM để Excel đọc tiếng Việt), chống chèn công thức trong marker/ghi chú. JSON có `schemaVersion`, metadata, summary, events, samples. File xuất không chứa UDID/serial đầy đủ. Chu kỳ lấy mẫu (500–10000 ms) và thời gian chờ kết nối lại (5000–120000 ms) chỉnh trong **Cài đặt**.

**Log ứng dụng (tùy chọn):** tick **Ghi log của ứng dụng** trước khi bấm Bắt đầu đo. Mặc định tắt.

- Android dùng `adb logcat`: gồm log của game và các dòng hệ thống nói về game (ANR, bị kill do thiếu RAM, native crash). iOS dùng `pymobiledevice3 syslog live`: chỉ gồm log do process của game ghi, không có báo cáo crash hay lý do bị hệ thống kill.
- Log khớp thời gian với biểu đồ: bấm vào một điểm trên biểu đồ để xem log lúc đó. Mỗi dòng hiện giờ thực tế (giờ của máy tính); rê chuột trên biểu đồ cũng thấy giờ này. Có lọc theo mức, tìm theo nội dung và nút **Mở rộng** để xem log toàn cửa sổ (Esc để thu nhỏ).
- Khi app thoát, Devkit đọc thêm khoảng 2,5 giây để giữ được log crash. Mỗi phiên lưu 100.000 dòng đầu và 2.000 dòng cuối.
- Lỗi khi đọc log không làm dừng phiên đo. Game phải tự ghi log thì mới có dữ liệu; bản build đã tắt `Debug.Log` sẽ có rất ít dòng.
- Log lưu ở `logs.ndjson` trong thư mục phiên, có thể chứa token hoặc user ID. CSV/JSON và MCP không kèm nội dung log; muốn gửi đi thì dùng nút **Xuất log** và tự kiểm tra trước.

**Chế độ mô phỏng cho phát triển/QA:** chạy với biến môi trường `DEVKIT_PERF_MOCK=1` (thêm `gaps` để giả lập mất dữ liệu 8 giây mỗi phút) để có một thiết bị **Mô phỏng (mock)**. Dữ liệu mock luôn được gắn nhãn rõ và không xuất hiện khi chạy bình thường.

```powershell
$env:DEVKIT_PERF_MOCK = 'gaps'
npm start
```

## MCP cho Claude Code và Codex

![Trang MCP Server với quyền và lệnh kết nối](docs/images/mcp-server.png)

Devkit có sẵn MCP server để agent AI trên **cùng máy** (Claude Code, Codex) xem thiết bị, bật Firebase DebugView, đo hiệu năng và đọc lịch sử thao tác. MCP chỉ chạy khi Devkit đang mở và dùng chung trạng thái với giao diện. Ví dụ: phiên đo do agent bắt đầu cũng hiện trong **Check performance**.

**Bật và kết nối**

1. Mở trang **MCP Server** (nhóm AI trên menu), tick **Bật MCP**. MCP mặc định tắt. Phần cuối trang liệt kê từng tool, tham số và câu ví dụ để nói với agent.
2. Sao chép lệnh **Claude Code** và chạy một lần trong terminal. Với **Codex**, dán khối `[mcp_servers.devkit]` vào `~/.codex/config.toml`.
3. Khởi động lại Claude Code hoặc Codex.

Lệnh kết nối chạy cầu nối `server/mcp-bridge.mjs`. Mỗi lần nhận yêu cầu, cầu nối tự tìm cổng Devkit đang chạy, nên mở lại Devkit ở cổng khác thì không cần cấu hình lại. Với bản cài Electron, cầu nối chạy bằng chính file thực thi Devkit (`ELECTRON_RUN_AS_NODE=1`), máy không cần cài Node. Nếu cài Devkit sang thư mục khác, hãy chạy lại lệnh mới. Khi Devkit đang tắt, agent vẫn thấy danh sách tool nhưng mỗi lần gọi sẽ nhận thông báo "Devkit chưa chạy hoặc chưa bật MCP".

**Tool theo nhóm quyền**

| Nhóm | Mặc định | Tool |
|---|---|---|
| Đọc | Bật cùng MCP | `devkit_status`, `debugview_get`, `jobs_list`, `job_get`, `perf_list_apps`, `perf_live`, `perf_sessions`, `perf_summary`, `perf_compare`, `config_read` |
| Điều khiển | Tắt | `debugview_set`, `debugview_clear`, `perf_start`, `perf_marker`, `perf_stop` |
| Gửi ra ngoài | Tắt | `symbols_upload`: upload file `.zip` theo đường dẫn tuyệt đối, file gốc không bị xóa |

Resource: `devkit://perf/session/{id}` (tóm tắt phiên đo) và `devkit://jobs/{id}/log` (log đầy đủ của job).

- Tool đo hiệu năng chỉ trả số liệu tóm tắt (min/mean/median/p95/max, chênh lệch giữa hai phiên), không trả toàn bộ mẫu.
- Mỗi lúc chỉ chạy một lệnh và một phiên đo, dù lệnh/phiên đó do giao diện hay agent tạo. Job và phiên do agent tạo có nhãn **MCP** trong Lịch sử và Check performance.
- Trang MCP Server có bảng **Hoạt động MCP gần đây**, liệt kê 50 lời gọi gần nhất, kể cả lời gọi bị từ chối vì chưa bật quyền. Bảng chỉ lưu trong bộ nhớ.
- Không có tool ghi file cấu hình hay dùng RC Sandbox. `config_read` ẩn token, key, password…, còn với `~/.codex/auth.json` thì ẩn toàn bộ giá trị.

**Bảo mật**

- Endpoint `http://127.0.0.1:<cổng>/mcp` chỉ lắng nghe trên máy này. Endpoint kiểm tra Host và Origin (chặn trang web lạ, DNS rebinding) và yêu cầu token MCP riêng (`Authorization: Bearer …`), khác với token phiên của giao diện.
- Token, trạng thái bật/tắt và quyền được lưu trong `mcp.json` ở thư mục dữ liệu Devkit. Khi MCP bật, URL và token được ghi vào `~/.devkit/mcp-endpoint.json` (có thể đổi bằng `DEVKIT_MCP_DISCOVERY`) để cầu nối đọc. File này bị xóa khi tắt MCP hoặc thoát Devkit. Tiến trình chạy dưới cùng tài khoản người dùng đọc được file này, giống như đọc được các file cấu hình khác của Devkit.
- **Tạo lại token** (mục Nâng cao) làm token cũ mất hiệu lực ngay. Kết nối qua cầu nối tự nhận token mới; kết nối HTTP trực tiếp phải cấu hình lại.

## Dữ liệu và thực thi

Server chỉ lắng nghe `127.0.0.1`; giao diện phải mở bằng `localhost` hoặc `127.0.0.1` với đúng port. Các API ghi dữ liệu có token phiên và kiểm tra origin/host. Backend chỉ cung cấp các thao tác cố định; input được kiểm tra và CLI nhận tham số riêng qua `spawn`, không có API thực thi shell tùy ý. Firebase CLI trên Windows được chạy qua Node entry point để giữ nguyên đường dẫn có dấu cách.

Cấu hình, tối đa 100 tác vụ gần nhất và file tạm nằm trong `.local/` (đã gitignore). Lựa chọn ứng dụng, package name, thiết bị gần nhất và theme được lưu trong localStorage của trình duyệt. Mỗi lần chỉ chạy một tác vụ. Không đưa server này lên hosting công khai; trình duyệt cần backend local để gọi công cụ trên máy.

### Khi đưa mã nguồn lên GitHub

- Cài đặt môi trường nằm ở `.local/settings.json`; lịch sử hoạt động và log nằm ở `.local/history.json`. Các file ZIP tạm nằm trong `.local/uploads/` và được xóa sau khi CLI kết thúc. Có thể đổi thư mục dữ liệu bằng biến môi trường `DEVKIT_DATA_DIR`.
- `.local/` đã có trong `.gitignore`, nên Git không thêm dữ liệu này khi commit thông thường. File đã được theo dõi từ trước vẫn cần được gỡ khỏi Git nếu có.
- Lựa chọn ứng dụng/package, thiết bị và giao diện sáng/tối nằm trong localStorage của trình duyệt với tiền tố `devkit.`; dữ liệu tách theo trình duyệt, profile và địa chỉ web (bao gồm cổng).
- Người clone và chạy dự án trên máy khác sẽ có dữ liệu local riêng.

## Ứng dụng Electron — Windows và macOS

Bản Electron mở Devkit trong cửa sổ riêng, có sẵn runtime; người dùng không cần cài Node.js để mở app. Backend tự chạy khi mở app và dừng khi chọn **Devkit → Dừng và thoát**. Nút X ẩn cửa sổ xuống khay hệ thống nếu khay khả dụng; nhấp đúp biểu tượng khay hoặc chọn **Mở Devkit** để mở lại. Nếu đang có tác vụ, app hỏi trước khi thoát. App chọn cổng local trống, không dừng ứng dụng đang chiếm cổng 3210. Thoát bản launcher cũ trước khi dùng Electron với cùng thư mục dữ liệu.

- **Windows 10/11 x64:** tải `Devkit-<version>-Windows-x64-Setup.exe` trong [bản phát hành mới nhất](https://github.com/DucnvInwave/dev-support/releases/latest), chạy file, chọn **Only for me** rồi mở Devkit từ shortcut. Bản chưa có chữ ký số nên Windows SmartScreen có thể hỏi; chọn **More info → Run anyway** nếu tải từ đúng trang Releases.
- **macOS 13+:** cài bằng một lệnh trong Terminal, xem [Cài đặt trên macOS](#cài-đặt-trên-macos). Vẫn có DMG để cài thủ công.
- JSON Formatter và CSV Viewer dùng ngay. ADB/Android SDK, Firebase CLI cùng đăng nhập Firebase và SDK Tools/Java cũ cho Android Monitor vẫn cần cài trên từng máy. Runtime Electron chạy được Firebase CLI dạng JS đã cài; gói này chưa bundle Firebase CLI hoặc ADB.
- **Cài đặt** có nút chọn SDK/ADB/Firebase qua hộp thoại và nút mở thư mục dữ liệu. Chọn đường dẫn rồi nhấn **Lưu cài đặt**.
- Windows lưu settings/history tại `%LOCALAPPDATA%\Devkit\data`, dùng tiếp dữ liệu bản EXE cũ. Mac lưu tại `~/Library/Application Support/Devkit/data`. Log Electron là `electron.log` trong thư mục Devkit tương ứng. Dữ liệu `.local` khi chạy mã nguồn không tự chuyển; có thể chép settings.json/history.json khi cả hai bản đã dừng.
- Theme/lựa chọn dự án và thiết bị nằm trong localStorage của profile Electron riêng, tách với trình duyệt; phân biệt theo cổng local. Nội dung JSON/CSV chỉ nằm trong bộ nhớ và mất khi tải lại/đóng ứng dụng.
- Gói ứng dụng dùng danh sách file cho phép, không chứa `.local`, lịch sử, symbol hay thông tin đăng nhập từ máy build. Bản mới được cập nhật ngay trong app, xem [Kiểm tra cập nhật trong app](#kiểm-tra-cập-nhật-trong-app).

### Cài đặt trên macOS

Yêu cầu macOS 13 trở lên, Apple Silicon hoặc Intel. Mở **Terminal** và chạy:

```sh
curl -fsSL https://raw.githubusercontent.com/DucnvInwave/dev-support/main/install.sh | bash
```

Script [install.sh](install.sh) làm các bước sau, không cần `sudo`, Python hay Homebrew:

1. Đọc bản phát hành mới nhất trên GitHub Releases của repo này và chọn file `Devkit-<version>-macOS-arm64.zip` (Apple Silicon) hoặc `-x64.zip` (Intel) theo chip thật của máy, kể cả khi Terminal chạy dưới Rosetta.
2. Kiểm tra mã SHA-256 của file với mã GitHub công bố. Không khớp hoặc không có mã thì dừng, không cài gì.
3. Nếu Devkit đang mở, thoát Devkit như khi chọn **Dừng và thoát**.
4. Đặt `Devkit.app` vào `/Applications`; nếu tài khoản không ghi được vào đó thì dùng `~/Applications`. Bản cũ chỉ bị thay khi bản mới đã giải nén và kiểm tra xong; nếu lỗi, bản cũ được giữ nguyên.
5. Gỡ cờ quarantine trên `Devkit.app` vừa cài rồi mở Devkit.

Chạy lại lệnh này bất cứ lúc nào để cập nhật hoặc sửa bản cài. Muốn cài vào thư mục khác, đặt biến `DEVKIT_INSTALL_DIR`:

```sh
curl -fsSL https://raw.githubusercontent.com/DucnvInwave/dev-support/main/install.sh | DEVKIT_INSTALL_DIR="$HOME/Apps" bash
```

Cài từ file zip đã tải sẵn (cần file `.sha256` cùng thư mục hoặc biến `DEVKIT_SHA256`): `DEVKIT_ZIP=~/Downloads/Devkit-<version>-macOS-arm64.zip bash install.sh`. Thêm `--no-open` nếu không muốn mở app sau khi cài.

**Mức tin cậy.** Devkit chưa có Apple Developer ID và chưa notarize, gói chỉ được ký ad-hoc. Script gỡ cờ quarantine nên Gatekeeper không hỏi lại; vì vậy độ an toàn dựa trên việc tải qua HTTPS từ GitHub Release của repo này và mã SHA-256 phải khớp. Chỉ chạy lệnh cài từ đúng địa chỉ trên.

**Cài thủ công (phương án dự phòng).** Tải `Devkit-<version>-macOS-<arm64|x64>.dmg` tại [Releases](https://github.com/DucnvInwave/dev-support/releases), mở DMG và kéo Devkit vào Applications. Nếu macOS chặn, dùng **System Settings → Privacy & Security → Open Anyway**. Bản cài thủ công vẫn tự cập nhật được như bên dưới, miễn là `Devkit.app` nằm trong thư mục bạn có quyền ghi (không chạy trực tiếp từ DMG).

**Gỡ cài đặt.** Thoát Devkit (**Dừng và thoát**), rồi xóa `Devkit.app` trong `/Applications` (hoặc `~/Applications`). Settings, lịch sử và phiên đo nằm ở `~/Library/Application Support/Devkit`; xóa thư mục này nếu muốn xóa cả dữ liệu.

**Chuyển từ bản 1.2.6 trở về trước.** Các bản này chưa biết tự thay app, nên lần cập nhật lên 1.2.7 (bản đầu tiên có tính năng tự cập nhật trên Mac) vẫn phải làm theo cách cũ (mở DMG, kéo vào Applications) — hoặc chạy ngay lệnh cài ở trên. Từ bản đó trở đi, cập nhật trên Mac không cần kéo thả nữa.

Phát triển và build (cần Node.js 22+ trên máy build):

```sh
npm ci
npm run electron
npm test
npm run electron:smoke
```

Bản 1.1.4 thêm Config Editor để sửa file cấu hình Claude Code (`~/.claude.json`, `~/.claude/settings.json`) và Codex (`~/.codex/config.toml`, `~/.codex/auth.json`), có kiểm tra định dạng JSON/TOML và sao lưu trước khi lưu. Bản 1.1.3 tự ký ad-hoc gói macOS để mở được trên Mac Apple Silicon. Bản 1.1.2 ghi kết quả kiểm tra Java vào tác vụ, hỗ trợ `JAVA_HOME` và chạy Firebase với `--debug` để hiển thị cả lỗi Java trên stderr. Không tự gửi lại tác vụ khi thất bại. Log chi tiết Firebase nằm trong thư mục làm việc bên dưới.

Firebase CLI và Java Buildtools chạy trong thư mục `firebase-workspace` bên dưới thư mục dữ liệu Devkit. Cache `.crashlytics` được ghi tại đó, không ghi vào thư mục cài đặt (ví dụ `C:\Program Files\Devkit`). Bản 1.1.1 sửa lỗi không tạo được `dump_syms.exe` khi cài vào thư mục được bảo vệ; không cần chạy app bằng quyền Administrator.

Build Windows trên Windows: `npm run electron:dist:win`. Build Mac trên Mac: `npm run electron:dist:mac -- --arm64` hoặc `npm run electron:dist:mac -- --x64`. Kết quả nằm trong `dist/electron/`. Kiểm tra bản Windows đã đóng gói bằng `node scripts/check-electron.mjs --packaged dist/electron/win-unpacked/Devkit.exe`. Bộ kiểm tra dùng dữ liệu/profile riêng trong `.build`, CLI giả lập và không gửi symbol lên Firebase.

Workflow [Build Electron desktop](.github/workflows/build-electron.yml) build và kiểm tra app trên Windows x64, Mac Intel và Mac Apple Silicon. Hai workflow launcher cũ vẫn được giữ để tương thích.

### Phát hành bản mới (tự động qua GitHub Actions)

1. Sửa `version` trong `package.json` (ví dụ `npm version 1.1.5 --no-git-tag-version`), commit.
2. Tạo và push tag trùng version — dạng `1.1.5` hoặc `v1.1.5`:
   ```sh
   git tag 1.1.5
   git push origin main 1.1.5
   ```
3. Workflow kiểm tra tag khớp `package.json`, build 3 bản, rồi tạo GitHub Release (bản nháp → tải file lên → công bố) kèm file `.sha256` và ghi chú thay đổi tự sinh. Nếu Release cho tag đó đã có sẵn (tạo tay), workflow chỉ tải/ghi đè file lên.

Chạy **Actions → Build Electron desktop → Run workflow** (không có tag) chỉ build thử; bộ cài nằm ở Artifacts, không tạo Release.

### Kiểm tra cập nhật trong app

- App Electron hỏi GitHub Releases API (`/releases/latest` của repo public này) khi mở app (sau ~4 giây) và mỗi 6 giờ; tắt được trong **Cài đặt → Cập nhật ứng dụng**. Menu **Devkit → Kiểm tra cập nhật…** kiểm tra ngay.
- Khi có bản mới hơn, trang hiện thông báo kèm ghi chú thay đổi; mục **Cài đặt** ở thanh bên có huy hiệu mũi tên ↑ và nhãn **↑ Mới**, trong Cài đặt có nút **Cập nhật ngay**. **Windows:** tải bộ cài trong app, kiểm tra SHA-256 (mã GitHub công bố cho file, hoặc file `.sha256` đi kèm), rồi đóng Devkit, cài im lặng vào đúng thư mục cũ (`/S --updated --force-run`) và tự mở lại bản mới sau khoảng 10–30 giây — không có cửa sổ cài đặt. Nếu đang có tác vụ chạy, app hỏi trước khi đóng. Nên cài Devkit **cho riêng người dùng** (bộ cài chọn "Only for me", vào `%LOCALAPPDATA%\Programs\Devkit`) để cập nhật không cần quyền Administrator; nếu cài cho mọi người dùng (`C:\Program Files`), mỗi lần cập nhật Windows sẽ hiện hộp thoại UAC — app báo trước điều này. Khi cài tay bằng file Setup, trang cuối có tùy chọn mở Devkit ngay. **macOS:** nút **Cập nhật và mở lại** tải file `.zip` đúng chip, kiểm tra SHA-256, rồi đóng Devkit; sau khi Devkit thoát, Devkit tự thay `Devkit.app` tại đúng chỗ đang cài, kiểm tra phiên bản, chip và chữ ký của bản mới, rồi mở lại bản mới — không cần mở DMG hay kéo vào Applications. Nếu bước nào lỗi, bản cũ được khôi phục và mở lại; lần mở sau Devkit báo lý do. Nếu Release chưa có file cho máy đó, nút sẽ mở trang GitHub.
- **Khi nào Mac phải cập nhật thủ công.** Devkit kiểm tra trước và đổi nút thành **Tải về – cài thủ công** kèm lý do khi: app đang chạy trực tiếp từ DMG; macOS chạy app từ vị trí tạm (App Translocation, khi mở app ngay trong thư mục Tải về); tài khoản không ghi được vào thư mục chứa `Devkit.app`; hoặc bản phát hành không có mã SHA-256. Cách nhanh nhất là chạy lại [lệnh cài](#cài-đặt-trên-macos). Nếu macOS chặn Devkit sửa ứng dụng (quyền **App Management**), mở **System Settings → Privacy & Security → App Management**, bật Devkit rồi cập nhật lại, hoặc chạy lệnh cài. Máy đang dùng bản 1.2.6 trở về trước cần cập nhật thủ công một lần cuối, xem [Chuyển từ bản 1.2.6 trở về trước](#cài-đặt-trên-macos).
- File cập nhật được tải vào thư mục tạm `%TEMP%\Devkit-update` (Mac: `$TMPDIR/Devkit-update`). Khi mở app, Devkit tự xóa bộ cài của các bản đã cài (≤ version đang chạy) và file tải dở; trước khi tải bản mới, xóa bộ cài của các bản khác. Trên Mac, log `swap.log` của các lần tự cập nhật nằm cùng thư mục; khi vượt 256 KB, Devkit chỉ giữ lại khoảng 64 KB dòng mới nhất.
- **Bỏ qua bản này** tắt nhắc cho phiên bản đó; kiểm tra thủ công vẫn hiện.
- Chỉ nhận Release đã công bố (không nhận bản nháp/pre-release). Tên file phải theo mẫu `Devkit-<version>-Windows-x64-Setup.exe` / `Devkit-<version>-macOS-<arm64|x64>.<dmg|zip>` như electron-builder tạo ra.

## Ứng dụng Windows EXE (launcher cũ)

Bản đóng gói nằm trong `dist/Devkit-1.0.3-win-x64.exe`. Chỉ cần gửi một file EXE này; người dùng không cần clone repository, cài Node.js hay chạy `npm start`. Hỗ trợ Windows 10/11 x64 với .NET Framework 4.8.

Nhấp đúp EXE để mở cửa sổ Devkit. Lần đầu ứng dụng giải nén runtime vào `%LOCALAPPDATA%\Devkit\runtime`, chạy backend bằng Node đi kèm và mở giao diện local trong trình duyệt mặc định. Nút **Mở Devkit** mở lại trang; nút **X** hoặc thu nhỏ sẽ ẩn xuống khay hệ thống và giữ backend chạy. Chọn **Dừng và thoát** trong cửa sổ hoặc menu khay hệ thống để dừng backend và các tiến trình con do nó chạy. Khi có tác vụ đang chạy, ứng dụng hỏi trước khi dừng.

Nếu tab báo mất kết nối khi gửi symbols, mở lại EXE rồi bấm **Mở Devkit** để đến đúng địa chỉ. Khi backend chạy lại ở cùng địa chỉ, trang tự kết nối lại; nút **Kết nối lại** cũng kiểm tra kết nối mà không cần tải lại trang. Giữ ứng dụng chạy trong khi upload.

Cổng mặc định là 3210; nếu bận, ứng dụng chọn một cổng trống trong 3211–3259. Một bản EXE thứ hai sẽ mở lại giao diện của bản đang chạy, không khởi động backend thứ hai.

- Cài đặt/lịch sử của bản EXE nằm trong `%LOCALAPPDATA%\Devkit\data`; log khởi động tại `%LOCALAPPDATA%\Devkit\launcher.log`. Có thể ghi đè thư mục bằng `DEVKIT_DATA_DIR` và `DEVKIT_DESKTOP_HOME`.
- Gói chỉ chứa mã ứng dụng, tài nguyên giao diện, Node runtime và giấy phép Node; không chứa `.local/`, tài khoản Firebase, symbols hoặc dữ liệu cá nhân trên máy build. Dữ liệu nguồn cũ không tự được sao chép. Khi ứng dụng đã dừng, có thể chép `settings.json` và `history.json` sang thư mục data để dùng tiếp; đường dẫn công cụ cần phù hợp với máy đích.
- ADB, Firebase CLI/tài khoản đăng nhập, SDK Tools cũ và Java vẫn cần được chuẩn bị riêng. Firebase có thể dùng bản standalone `firebase.exe` hoặc bản `firebase.js`/`firebase.cmd` có sẵn; bản JS dùng Node đi kèm. EXE chưa có chữ ký số.
- EXE mở giao diện **local** để dùng đầy đủ tính năng.

Build lại trên Windows x64 với Node.js 22+ và .NET Framework 4.8:

```powershell
npm run package:windows
```

Script dùng trình biên dịch C# và ZIP có sẵn trong Windows; không cần npm dependency hoặc tải binary đóng gói. Kết quả gồm EXE, checksum SHA-256 và `README-Windows.txt`. Thư mục `dist/` và `.build/` được bỏ qua bởi Git. Mỗi bản dùng Node runtime của máy build, vì vậy nên build bằng Node 22 LTS đã cập nhật.

Workflow **Build Windows EXE** chạy thủ công trong tab Actions hoặc khi push tag `v*`. Workflow chạy test, build, kiểm tra EXE khi PATH không có Node và xuất artifact **Devkit-Windows-x64** để tải xuống. Không tự xuất bản GitHub Release.

## Ứng dụng macOS (launcher cũ)

File **.exe chỉ chạy trên Windows**. Mac sử dụng **Devkit.app** riêng, hỗ trợ macOS 13+:

- **Apple Silicon** (M1/M2/M3/M4…): tải gói **Devkit-macOS-arm64**.
- **Intel**: tải gói **Devkit-macOS-x64**.

Workflow [Build macOS App](.github/workflows/build-macos.yml) build trên runner macOS riêng cho từng kiến trúc. Sau khi commit và push các thay đổi này lên GitHub, vào **Actions → Build macOS App → Run workflow**. Khi hai job thành công, tải artifact tương ứng, giải nén artifact rồi giải nén file `Devkit-VERSION-macos-ARCH.zip` bên trong. Kéo **Devkit.app** vào **Applications** và mở. Không đổi đuôi EXE thành APP.

Ứng dụng chứa Node.js riêng, tự mở trình duyệt tại localhost và chọn cổng trống 3210–3259. Đóng cửa sổ vẫn giữ backend chạy; menu **devkit.** trên thanh menu cho phép mở lại trang/cửa sổ hoặc **Dừng và thoát**. Khi có tác vụ chạy, ứng dụng hỏi trước khi thoát. Khi cập nhật, thoát bản cũ trước khi thay app. Một bản mở thứ hai dùng cùng thư mục dữ liệu sẽ mở lại backend đã chạy.

Cài đặt/lịch sử lưu trong `~/Library/Application Support/Devkit/data`; log trong `~/Library/Application Support/Devkit/launcher.log`. Không tự sao chép dữ liệu Windows. Đường dẫn ADB/Firebase/SDK và đăng nhập Firebase cần thiết lập trên từng máy. JSON/CSV dùng ngay; Firebase DebugView và Crashlytics cần ADB/Firebase CLI cho macOS. SDK mặc định là `~/Library/Android/sdk`, đồng thời tìm SDK trong Unity Hub. Bản npm Firebase được chạy bằng Node đi kèm, kể cả khi Finder không có Node trong PATH. Android Monitor vẫn cần SDK Tools/Java cũ tương thích; tùy chọn Administrator chỉ dành cho Windows.

Gói được ký ad-hoc, chưa có Apple Developer ID/notarization. Nếu macOS chặn ứng dụng từ nguồn bạn tin tưởng, dùng **System Settings → Privacy & Security → Open Anyway**. Không cần tắt Gatekeeper.

Build thủ công trên đúng dòng máy Mac với Node.js 22+ và Xcode Command Line Tools:

```sh
npm test
npm run package:macos
node scripts/check-macos.mjs
```

Kết quả trong `dist/Devkit-1.0.3-macos-arm64.zip` hoặc `dist/Devkit-1.0.3-macos-x64.zip`, kèm SHA-256. Bộ kiểm tra giải nén ZIP, chạy app hai lần với PATH không có Node, kiểm tra API/tài nguyên, backend được dừng và cài đặt/lịch sử được giữ nguyên. Workflow không tự tạo GitHub Release. Máy Windows không thể biên dịch hoặc xác nhận chạy launcher Cocoa; cần job macOS thành công trước khi phân phối gói.

Để dùng ngay khi chưa có gói app, cài Node.js 22 trên Mac, mở Terminal tại mã nguồn rồi chạy `npm start`; mở `http://localhost:3210`. Các công cụ ADB/Firebase vẫn cần cài cho Mac.

## Kiểm tra

```powershell
npm test
```

Kiểm tra lệnh bật/tắt debug, kiểm tra tham số và shell injection, parse thiết bị ADB, tiến trình/exit code/timeout, đường dẫn symbols có dấu cách, chữ ký ZIP, các API cấu hình và bảo vệ host/origin/token. API test sử dụng thư mục tạm riêng, không sửa cấu hình workspace hoặc thực hiện upload Firebase.
