## Cài đặt

### macOS 13 trở lên (Apple Silicon và Intel)

Mở **Terminal** và chạy:

```sh
curl -fsSL https://raw.githubusercontent.com/DucnvInwave/dev-support/main/install.sh | bash
```

Script tự chọn bản arm64 hoặc x64, kiểm tra SHA-256, cài `Devkit.app` vào `/Applications` (hoặc `~/Applications`) rồi mở app. Không cần kéo vào Applications; các lần cập nhật sau bấm **Cập nhật và mở lại** ngay trong app. Hướng dẫn đầy đủ: [Cài đặt trên macOS](https://github.com/DucnvInwave/dev-support#cài-đặt-trên-macos).

Đang dùng bản 1.2.6 trở về trước: chạy lệnh trên một lần, từ đó app tự cập nhật.

### Windows 10/11 x64

Tải `Devkit-{{VERSION}}-Windows-x64-Setup.exe` ở mục **Assets** bên dưới, chạy và chọn **Only for me**. Nếu SmartScreen cảnh báo, chọn **More info → Run anyway**. Hướng dẫn: [Ứng dụng Electron](https://github.com/DucnvInwave/dev-support#ứng-dụng-electron--windows-và-macos).
