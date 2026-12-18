# Design

## Context

Hiện trạng liên quan (lý do thay đổi: xem proposal.md):

- **Updater:** `desktop/updater.cjs` đã có kiểm tra Release (`fetchLatestRelease`), chọn asset (`pickAsset`), tải và kiểm tra SHA-256 (`downloadAsset`), dọn file cũ (`cleanupDownloads`). Trên Mac, `pickAsset` ưu tiên `.dmg`. IPC `devkit:update-install` trong `desktop/main.cjs` chỉ gọi `shell.openPath` để mở DMG.
- **Windows:** IPC đó chạy NSIS `/S --updated --force-run`, rồi gọi `requestQuit(true)`. Cách thoát này là mẫu để làm theo.
- **Đóng gói:**
  - `desktop/**` nằm trong `app.asar`, nên `/bin/sh` không chạy trực tiếp được file script đóng gói trong đó;
  - `scripts/after-pack.cjs` ký ad-hoc (`codesign --sign -`), không có Developer ID hay notarization;
  - electron-builder tạo cả `dmg` lẫn `zip` cho `arm64` và `x64`.
- **CI:** job `release` đã tạo file `<asset>.sha256` cho mọi file. GitHub cũng trả trường `digest: sha256:…` cho asset.
- **Ràng buộc:**
  - Devkit không có runtime dependency;
  - trên Mac chỉ được dùng công cụ hệ thống (`ditto`, `shasum`, `xattr`, `codesign`, `osascript`, `open`, `curl`);
  - macOS tối thiểu là 13.0.

## Goals / Non-Goals

**Goals:**
- Một hàm thuần dùng chung, quyết định có tự thay được hay phải quay về cách thủ công, để test được trên Windows/Linux CI.
- Logic thay app nằm trong một script shell duy nhất. Cả `install.sh` và updater đều dùng script này, nên hai luồng chỉ có một cách làm và cùng được test trên runner macOS.
- Thay app gần như nguyên tử: luôn còn một `Devkit.app` chạy được.

**Non-Goals:**
- Không tự động cập nhật mà không hỏi người dùng.
- Không đổi luồng Windows.
- Không hỗ trợ macOS < 13.
- Không thêm Homebrew cask.
- Không ký hoặc notarize.

## Decisions

### D1. Dùng `.zip` thay `.dmg` cho cả cài và cập nhật
- **Vì sao:**
  - Giải nén bằng `ditto -x -k` không cần mount hay unmount ổ và giữ nguyên chữ ký ad-hoc cùng symlink trong bundle.
  - Không phải dọn ổ DMG bị kẹt khi lỗi.
- **Phương án khác:**
  - **Mount DMG bằng `hdiutil` như Haze:** chậm hơn, dễ kẹt mount khi app bị kill giữa chừng.
- **Hệ quả:** `pickAsset` trên darwin ưu tiên `.zip`; `.dmg` chỉ dùng cho cài thủ công.

### D2. Script thay app `devkit-swap.sh` sinh từ chuỗi trong `updater.cjs`
Lúc cài, main process ghi script ra thư mục tạm cập nhật với quyền `0700` rồi chạy `/bin/sh <script>` dạng detached. Tham số truyền bằng argv, không ghép chuỗi shell:
- PID Devkit;
- đường dẫn `Devkit.app` đích;
- đường dẫn zip;
- version mong đợi;
- arch mong đợi;
- file log.

Script thực hiện:
1. Đợi PID thoát (tối đa 60 giây, kiểm tra bằng `kill -0`). Nếu quá thời gian thì bỏ dở, không thay gì.
2. `ditto -x -k` zip vào `<thư mục cha>/.Devkit-update-<rand>/`, cùng volume với đích để `mv` là thao tác rename.
3. Kiểm tra bản mới:
   - `CFBundleShortVersionString` bằng version mong đợi (`/usr/libexec/PlistBuddy`);
   - kiến trúc khớp (`lipo -archs`);
   - `codesign --verify --deep --strict` đạt.
4. `mv Devkit.app → .Devkit-old-<rand>`, rồi `mv` bản mới vào vị trí `Devkit.app`. Nếu bước thứ hai lỗi thì `mv` bản cũ về chỗ cũ.
5. `xattr -dr com.apple.quarantine` chỉ trên `Devkit.app` mới.
6. `open` app mới. Nếu thành công thì xóa `.Devkit-old-*`; nếu lỗi thì khôi phục, ghi `update-result.json` để lần mở sau UI báo lỗi, và `open` bản cũ.

- **Vì sao sinh script lúc chạy:** file trong asar không chạy được. Sinh từ chuỗi thì test được nội dung, và không phải thêm `asarUnpack`.
- **Phương án khác:**
  - **Thay app trong main process trước khi thoát:** không thay được bundle đang chạy một cách an toàn.
  - **Helper nhị phân (Swift, Go):** phải build và ký thêm một file.

### D3. `install.sh` dùng chung logic thay app
`install.sh` (ở gốc repo) thực hiện:
1. Kiểm tra `uname -s` là Darwin và macOS ≥ 13.
2. Xác định kiến trúc: `arm64` nếu `sysctl -n hw.optional.arm64` = 1 (đúng cả khi Terminal chạy dưới Rosetta), ngược lại là `x64`.
3. Gọi GitHub API `releases/latest` và đọc JSON bằng `osascript -l JavaScript`, không cần jq hay Python.
4. Tải zip bằng `curl` và kiểm tra SHA-256 bằng `shasum -a 256`, so với `digest` hoặc file `.sha256`.
5. Chọn đích: `$DEVKIT_INSTALL_DIR`, nếu không có thì `/Applications` nếu ghi được, nếu không thì `~/Applications`.
6. Nếu Devkit đang chạy, gọi `osascript -e 'quit app id "<appId>"'`.
7. Gọi cùng phần thân thay app của D2: một hàm shell dùng chung, được nhúng vào `install.sh` bằng bước build và kiểm tra trùng khớp bằng test.

Script có biến `DEVKIT_ZIP=<path>` và cờ `--no-open` để CI cài từ file vừa build mà không gọi mạng.

- **Vì sao nhúng chung:** tránh hai bản logic thay app lệch nhau. Test so sánh phần thân trong `install.sh` với chuỗi trong `updater.cjs`.
- **Phương án khác:**
  - **`install.sh` tải `devkit-swap.sh` riêng từ repo:** thêm một lần tải cần kiểm tra toàn vẹn.

### D4. Kế hoạch cài là hàm thuần `planMacInstall`
Hàm nhận:
- `exePath` (`process.execPath`);
- danh sách volume mount;
- kết quả `fs.accessSync(dir, W_OK)` truyền vào;
- trạng thái checksum của asset.

Hàm trả về `{ mode: 'swap', appPath, parent }` hoặc `{ mode: 'manual', reason }`. Các `reason`:
- `TRANSLOCATED`: đường dẫn có `/AppTranslocation/`;
- `DMG_VOLUME`: app nằm dưới `/Volumes/` và volume chỉ đọc;
- `NOT_WRITABLE`;
- `NO_CHECKSUM`;
- `NOT_BUNDLE`: không tìm thấy `*.app` trong đường dẫn.

UI đổi nhãn nút theo `mode`: "Cập nhật và mở lại" hoặc "Tải về (cài thủ công)", kèm lý do tiếng Việt.

### D5. Thoát và báo kết quả
- **Thoát:**
  1. Kiểm tra tác vụ đang chạy: dùng `confirmStopRunningJobs`, mở rộng thêm việc hỏi `/api/perf/live`.
  2. Ghi script, spawn detached với `stdio: 'ignore'`, rồi `requestQuit(true)`.
  3. Backend dừng bình thường; phiên đo đang ghi được lưu vào lịch sử.
- **Báo kết quả:**
  - script ghi `update-result.json` (`ok`, `version`, `reason`, `log`) vào thư mục dữ liệu Devkit;
  - khi mở, main đọc file rồi xóa nó, UI hiện toast "Đã cập nhật lên X" hoặc lý do thất bại;
  - đây là ngoại lệ duy nhất cho phép script ghi vào thư mục dữ liệu, và chỉ ghi đúng file này.
- **Vì sao:** sau khi thay, app cũ đã thoát, nên chỉ có file trên đĩa mới chuyển được kết quả sang app mới.

### D6. Quyền App Management (macOS 13+)
Không tìm được cách chắc chắn để biết trước macOS có chặn hay không, nên script dùng `mv` và bắt lỗi:
- nếu `mv` trả `Operation not permitted`, script khôi phục bản cũ và ghi `reason: APP_MANAGEMENT`;
- lần mở sau, UI hướng dẫn mở System Settings → Privacy & Security → App Management, bật quyền cho Devkit, hoặc chạy lại lệnh cài.

Task PoC 1.x kiểm tra hành vi thật trước khi viết UI cho trường hợp này.

## Risks / Trade-offs

- **[App chưa notarize, gỡ quarantine bỏ qua Gatekeeper]** → Chỉ tải từ `https://github.com/DucnvInwave/dev-support/releases/download/` (giống `DOWNLOAD_PREFIX` hiện có), bắt buộc SHA-256 khớp, chỉ `xattr` trên `Devkit.app` vừa cài. README ghi rõ mức tin cậy này.
- **[macOS chặn sửa app (App Management)]** → Dùng `mv` hai bước có khôi phục, ghi lý do, có đường lui thủ công. PoC trên macOS 13/14/15 trước khi phát hành.
- **[Bị kill giữa hai lệnh `mv`]** → Bản cũ vẫn nằm ở `.Devkit-old-*` cùng thư mục. `install.sh` và lần cập nhật sau tự dọn hoặc khôi phục nếu thấy `Devkit.app` thiếu mà còn bản `.Devkit-old-*`.
- **[Người dùng có nhiều bản Devkit]** → Chỉ thay bundle đang chạy (theo `process.execPath`), không tìm kiếm thêm.
- **[Đổi `pickAsset` sang zip làm bản cũ hiểu sai]** → Bản ≤ 1.2.x vẫn dùng logic cũ của chính nó (mở file tải về). Release vẫn giữ `.dmg` nên bản cũ vẫn cập nhật thủ công được.
- **[`osascript` JXA có thể bị chặn bởi MDM]** → Có biến `DEVKIT_ZIP` để cài từ file. Thông báo lỗi chỉ ra cách tải thủ công.

## Migration Plan

1. **Phát hành bản đầu có tính năng này (ví dụ 1.3.0).** Người dùng Mac đang ở ≤ 1.2.x cập nhật **một lần cuối** theo cách cũ (DMG). Từ bản này trở đi, cập nhật không cần kéo thả.
2. **README:** hướng dẫn cài mới bằng `curl -fsSL https://raw.githubusercontent.com/DucnvInwave/dev-support/main/install.sh | bash`; người đang có bản cũ cũng có thể chạy lệnh này để lên bản mới ngay.
3. **Rollback:** nếu tự thay app gặp lỗi diện rộng, phát hành bản vá trong đó `planMacInstall` luôn trả `manual`. Updater lúc đó quay về đúng hành vi hiện tại, Release vẫn còn `.dmg`.

## Open Questions

- Trên macOS 15, quyền App Management có hiện hộp thoại xin quyền hay chặn im lặng khi app ký ad-hoc tự thay chính nó? Kết quả chỉ quyết định nội dung thông báo; cơ chế khôi phục và đường lui thủ công vẫn giữ nguyên.
