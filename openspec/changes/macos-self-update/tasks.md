# Tasks

## 1. PoC trên Mac thật (gate trước khi viết UI cho App Management)

- [ ] 1.1 Trên Mac Apple Silicon (macOS 14 hoặc 15), với `Devkit.app` 1.2.x ký ad-hoc trong `/Applications`, chạy thủ công chuỗi lệnh thay app của design D2 từ một tiến trình con của Devkit:
  - `ditto -x -k`, `mv` hai bước, `xattr -dr`, `open`;
  - ghi lại có bị App Management chặn không, thông báo nào hiện ra, mã lỗi của `mv`.

  Xác minh: ghi kết quả vào `docs/macos-self-update-poc.md`, kèm phiên bản macOS và chip.
- [ ] 1.2 Lặp lại 1.1 trên Mac Intel hoặc macOS 13 nếu có máy; nếu không có thì ghi "not run". Xác minh: bảng kết quả trong `docs/macos-self-update-poc.md` có đủ các dòng macOS 13/14/15 × arm64/x64, ô chưa chạy ghi rõ "not run".

## 2. Lõi updater: chọn zip và lập kế hoạch cài (`desktop/updater.cjs`)

- [x] 2.1 Đổi `pickAsset` trên darwin: ưu tiên `-macOS-<arch>.zip`, chỉ dùng `.dmg` khi không có zip. `summarizeRelease` trả `installKind: 'swap'` khi chọn được zip có checksum (digest hoặc `.sha256`). Xác minh: test trong `test/updater.test.mjs` cho các trường hợp có zip, chỉ có dmg, zip thiếu checksum, sai arch.
- [x] 2.2 Thêm hàm thuần `planMacInstall({ exePath, isWritable, isReadOnlyVolume, hasChecksum })` theo design D4, trả `swap` hoặc `manual` kèm `reason` (`TRANSLOCATED`, `DMG_VOLUME`, `NOT_WRITABLE`, `NO_CHECKSUM`, `NOT_BUNDLE`). Xác minh: test cho từng reason và cho đường dẫn chuẩn `/Applications/Devkit.app/Contents/MacOS/Devkit` hoặc `~/Applications/...`.
- [x] 2.3 Thêm chuỗi script `MAC_SWAP_SCRIPT` cùng hàm `macSwapArgs(...)` trả argv theo design D2 (không ghép chuỗi shell). Xác minh bằng test:
  - argv chứa đường dẫn có dấu cách và ký tự `'` nguyên vẹn;
  - script có `set -u` (không dùng `-e` để mọi lỗi đều đi qua bước khôi phục) và đủ các bước kiểm tra version, arch, codesign và khôi phục.
- [ ] 2.4 Viết test chạy `MAC_SWAP_SCRIPT` thật bằng `/bin/sh`, chỉ chạy khi `process.platform === 'darwin'` (skip ở nơi khác). Dùng zip giả chứa `Devkit.app` tối thiểu, có `Info.plist` và binary của `/usr/bin/true` đã ký ad-hoc. Các kịch bản:
  - thay thành công;
  - version sai → giữ bản cũ;
  - thư mục đích chỉ đọc → giữ bản cũ và ghi `update-result.json` có reason.

  Xác minh: `node --test test/updater-mac-swap.test.mjs` pass trên macOS runner, skip trên Windows.

## 3. Luồng cài trong app (`desktop/main.cjs`, `desktop/preload.cjs`)

- [x] 3.1 IPC `devkit:update-check` trả thêm `plan` từ `planMacInstall` trên darwin. Xác minh: test (hoặc smoke) với `process.platform` giả, kiểm tra phản hồi có `plan.mode`.
- [x] 3.2 Nhánh darwin của `devkit:update-install` khi `plan.mode === 'swap'`:
  - hỏi tác vụ đang chạy, gồm cả phiên đo hiệu năng qua `/api/perf/live`;
  - ghi script vào thư mục tạm với quyền `0700`;
  - spawn `/bin/sh` detached với argv của `macSwapArgs`, rồi `requestQuit(true)`.

  Khi `plan.mode === 'manual'`, giữ hành vi mở file hiện tại. Xác minh: `npm run electron:smoke` vẫn pass trên Windows; test đơn vị cho hàm dựng argv.
- [x] 3.3 Khi khởi động, đọc `update-result.json` trong thư mục dữ liệu, xóa file, gửi kết quả sang renderer qua IPC `devkit:update-result`. Xác minh: test cho hàm đọc/xóa với file hợp lệ, file hỏng và không có file.

## 4. Giao diện cập nhật (`public/update-ui.js`, `public/index.html`)

- [x] 4.1 Nhãn nút theo `plan`: "Cập nhật và mở lại (<size>)" khi `swap`; "Tải về (cài thủ công)" kèm câu lý do tiếng Việt cho từng `reason` khi `manual`. Hộp xác nhận ghi rõ Devkit sẽ đóng rồi tự mở lại. Xác minh: kiểm tra trực quan trên Electron với dữ liệu giả cho cả `swap` và `manual`, chụp màn hình.
- [ ] 4.2 Hiện kết quả từ `devkit:update-result`: toast "Đã cập nhật lên X", hoặc lỗi kèm hướng dẫn theo `reason`. Với `APP_MANAGEMENT`, hướng dẫn dùng kết quả PoC nhóm 1. Xác minh: kiểm tra trực quan với file kết quả giả.

## 5. Script cài lần đầu (`install.sh`)

- [ ] 5.1 Viết `install.sh` theo design D3:
  - kiểm tra Darwin và macOS ≥ 13, chọn arch qua `hw.optional.arm64`;
  - đọc `releases/latest` bằng JXA, tải zip, kiểm tra SHA-256;
  - chọn thư mục đích, thoát Devkit đang chạy, gọi hàm thay app dùng chung, mở app;
  - hỗ trợ `DEVKIT_ZIP`, `DEVKIT_INSTALL_DIR`, `--no-open`;
  - không dùng `sudo`.

  Xác minh: `bash -n install.sh`; chạy trên Mac với `DEVKIT_ZIP` trỏ file build local cài được vào thư mục tạm.
- [x] 5.2 Thêm test so sánh khối hàm thay app giữa marker `# >>> devkit-swap` / `# <<< devkit-swap` trong `install.sh` với `MAC_SWAP_SCRIPT`. Xác minh: test pass; sửa một bên mà không sửa bên kia thì test fail.
- [x] 5.3 Viết mục "Cài đặt trên macOS" trong README theo spec "README hướng dẫn cài và cập nhật trên macOS", gồm:
  - lệnh `curl -fsSL https://raw.githubusercontent.com/DucnvInwave/dev-support/main/install.sh | bash` trong khối code;
  - script làm gì, cài vào đâu, yêu cầu macOS 13+;
  - tùy chọn `DEVKIT_INSTALL_DIR`;
  - cài thủ công bằng DMG;
  - gỡ cài đặt: xóa `Devkit.app`, còn dữ liệu nằm ở `~/Library/Application Support/Devkit`.

  Đồng thời thay đoạn "kéo Devkit.app vào Applications" và câu "Chưa có chức năng tự cập nhật" hiện có trong mục Ứng dụng Electron. Xác minh: đọc lại mục mới trên GitHub preview, lệnh sao chép được nguyên dòng.
- [x] 5.4 Cập nhật mục "Kiểm tra cập nhật trong app" và thêm phần mức tin cậy theo spec "README nêu rõ mức tin cậy và cách chuyển từ bản cũ":
  - trên Mac, cập nhật giờ tự thay app và mở lại;
  - các trường hợp quay về cách thủ công và cách xử lý khi macOS chặn quyền App Management;
  - bản ≤ 1.2.6 cần cập nhật thủ công một lần cuối hoặc chạy lệnh cài;
  - app chưa notarize, có kiểm tra SHA-256.

  Xác minh: các đoạn này có trong README.
- [x] 5.5 Thêm test tài liệu trong `test/readme.test.mjs`:
  - README chứa đúng URL `install.sh` trên nhánh `main`;
  - mọi biến `DEVKIT_*` README nhắc tới đều xuất hiện trong `install.sh`;
  - README không còn câu "Chưa có chức năng tự cập nhật".

  Xác minh: `npm test` pass; đổi tên biến trong `install.sh` mà không sửa README thì test fail.
- [x] 5.6 Thêm mục "Cài đặt nhanh" đầu README (macOS: lệnh Terminal; Windows: tải Setup.exe ở Releases mới nhất) và file `.github/release-notes.md` làm phần "Cài đặt" của ghi chú Release; job `release` thay `{{VERSION}}` rồi truyền `--notes-file` cùng `--generate-notes`. Xác minh: test trong `test/readme.test.mjs` kiểm tra link, anchor và template.

## 6. CI và phát hành

- [ ] 6.1 Trong `.github/workflows/build-electron.yml`, job mac thêm bước sau "Verify packaged app":
  - chạy `DEVKIT_ZIP=dist/electron/Devkit-*-macOS-<arch>.zip DEVKIT_INSTALL_DIR=$RUNNER_TEMP/apps bash install.sh --no-open`;
  - kiểm tra `Devkit.app` tồn tại, đúng version, không có quarantine, `codesign --verify` đạt.

  Xác minh: workflow chạy xanh trên `macos-15` và `macos-15-intel`.
- [ ] 6.2 Job mac chạy `npm test` có cả test 2.4 (không skip trên macOS), và job `release` thất bại nếu thiếu `-macOS-arm64.zip`, `-macOS-x64.zip` hoặc file `.sha256` tương ứng. Xác minh: log CI cho thấy test swap chạy trên macOS; bước kiểm tra asset liệt kê đủ 4 file.

## 7. Kiểm tra tích hợp trên Mac thật

- [ ] 7.1 Cập nhật thật từ bản đầu có tính năng (1.2.7) lên một bản thử (ví dụ 1.3.1-rc qua Release thử hoặc fork). Kiểm tra:
  - app tự đóng và mở lại đúng bản mới trong 60 giây;
  - settings, lịch sử và phiên đo còn nguyên;
  - không còn `.Devkit-old-*` hay `.Devkit-update-*`.

  Xác minh: ghi kết quả vào `docs/macos-self-update-poc.md`.
- [ ] 7.2 Kiểm tra các đường lui trên Mac thật:
  - chạy từ DMG ra `DMG_VOLUME`;
  - mở bằng cách tải về rồi chạy tại chỗ ra `TRANSLOCATED`;
  - thư mục chỉ đọc ra `NOT_WRITABLE`.

  Xác minh: mỗi trường hợp hiện đúng hướng dẫn thủ công và bản cũ vẫn chạy; ghi vào `docs/macos-self-update-poc.md`.

## Workflow follow-up

- Archive change sau khi nhóm 7 có kết quả trên Mac thật và Release đầu tiên có tính năng này đã phát hành.
