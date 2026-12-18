# Proposal

## Why

Trên macOS, mỗi lần cập nhật Devkit người dùng phải tự mở DMG, thoát app và kéo `Devkit.app` vào Applications. Updater hiện tại đã tải file và kiểm tra SHA-256, chỉ thiếu bước tự thay app. Windows thì đã cập nhật một chạm: tải bộ cài, chạy ngầm, tự mở lại.

Haze (https://github.com/aprius/Haze#install) cho thấy cách làm được với app chưa notarize: cài lần đầu bằng một lệnh, sau đó cập nhật trong app bằng một nút. Devkit cần trải nghiệm tương đương trên Mac.

## What Changes

- **Thêm `install.sh` ở gốc repo cho lần cài đầu.** Người dùng chạy `curl -fsSL …/install.sh | bash`. Script thực hiện:
  - chọn bản `.zip` đúng chip (`arm64`/`x64`) của Release mới nhất;
  - kiểm tra SHA-256, giải nén bằng `ditto`, đặt vào `/Applications` (hoặc `~/Applications` nếu không ghi được);
  - gỡ cờ quarantine rồi mở app.

  Script không dùng `sudo` và không cần Python/jq.
- **Đổi updater trong app trên macOS: tự thay app và mở lại.** Updater tải `.zip` (thay vì `.dmg`) và bắt buộc có SHA-256. Sau khi người dùng xác nhận, Devkit thoát; một script phụ đợi Devkit dừng hẳn rồi thực hiện:
  - thay `Devkit.app` tại đúng vị trí đang cài;
  - kiểm tra bản mới, khôi phục bản cũ nếu lỗi;
  - mở lại Devkit.
- **Quay về cách thủ công khi không tự thay được.** Các trường hợp: app đang chạy từ DMG hoặc bị App Translocation, thư mục cài không ghi được, Release thiếu checksum, hoặc macOS chặn sửa app (quyền *App Management*). Khi đó Devkit mở file tải về như hiện nay, kèm lý do và hướng dẫn.
- **README:** thêm mục "Cài đặt trên macOS" (lệnh cài một dòng, script làm gì, cài thủ công bằng DMG, gỡ cài đặt), cập nhật mục cập nhật trong app, nêu mức tin cậy và cách chuyển từ bản ≤ 1.2.x. Có test để lệnh trong README luôn khớp `install.sh`.
- **CI:** thêm bước trên runner macOS chạy `install.sh` và script thay app với file `.zip` vừa build, để phát hiện lỗi trước khi phát hành.
- **Windows không đổi.**

## Capabilities

### New Capabilities
- `desktop-updates/macos-install`: cài lần đầu và tự cập nhật Devkit trên macOS. Gồm script cài, thay app tại chỗ, kiểm tra toàn vẹn, khôi phục khi lỗi, và các trường hợp phải quay về cách thủ công.

### Modified Capabilities
- (không có; repo chưa có spec nào cho updater)

## Impact

- **Code:**
  - `desktop/updater.cjs`: chọn asset `.zip` trên Mac, thêm hàm thuần lập kế hoạch thay app;
  - `desktop/main.cjs`: IPC `devkit:update-install` nhánh macOS;
  - `public/update-ui.js`: nhãn nút, xác nhận, thông báo lỗi/fallback;
  - file mới `install.sh`, `desktop/mac-swap.sh` (đóng gói theo app).
- **Đóng gói:** thêm `desktop/mac-swap.sh` vào danh sách file của electron-builder. Release vẫn giữ cả `.dmg` và `.zip`.
- **CI:** `.github/workflows/build-electron.yml` thêm bước kiểm tra cài/thay app trên `macos-15` và `macos-15-intel`.
- **Bảo mật:** app chưa có Apple Developer ID/notarization. Gỡ quarantine nghĩa là chỉ dựa vào HTTPS tới GitHub và SHA-256 của Release, đây là cùng mức tin cậy với cách Haze đang dùng. Script không dùng `sudo` và không thay đổi gì ngoài `Devkit.app`.
- **Rủi ro chưa kiểm chứng:**
  - Trên macOS 13+, quyền *App Management* có thể chặn một app chưa ký tự thay chính nó. Phải kiểm tra trên Mac thật (macOS 13, 14, 15) trước khi phát hành.
  - Nếu bị chặn, Devkit quay về cách thủ công.
- **Dữ liệu người dùng:** `~/Library/Application Support/Devkit` không bị đụng tới.
- **Ngoài phạm vi:** Homebrew cask (`brew install --cask`), ký và notarize bằng Apple Developer ID, cập nhật delta.
