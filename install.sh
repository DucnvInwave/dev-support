#!/bin/bash
# Devkit installer for macOS 13+ (Apple Silicon and Intel). No sudo, no Python, no jq.
#
#   curl -fsSL https://raw.githubusercontent.com/DucnvInwave/dev-support/main/install.sh | bash
#
# Downloads Devkit-<version>-macOS-<arch>.zip from the latest GitHub Release, checks its SHA-256,
# installs Devkit.app into /Applications (or ~/Applications when /Applications is not writable)
# and opens it. Running it again updates or repairs the installed app.
#
# Options (environment variables):
#   DEVKIT_INSTALL_DIR=<dir>   install into this folder instead
#   DEVKIT_ZIP=<file.zip>      install from a local Devkit-<version>-macOS-<arch>.zip; its checksum
#                              comes from DEVKIT_SHA256 or <file.zip>.sha256
#   DEVKIT_SHA256=<hex>        expected SHA-256 for DEVKIT_ZIP
# Flags:
#   --no-open                  do not open Devkit after installing
set -euo pipefail

REPO="DucnvInwave/dev-support"
APP_ID="local.devkit.desktop"
DOWNLOAD_PREFIX="https://github.com/$REPO/releases/download/"

say() { printf '%s\n' "$*"; }
die() { printf 'Lỗi: %s\n' "$*" >&2; exit 1; }

NO_OPEN=0
for arg in "$@"; do
  case "$arg" in
    --no-open) NO_OPEN=1 ;;
    -h|--help) sed -n '2,17p' "$0" 2>/dev/null || true; exit 0 ;;
    *) die "Tùy chọn không hợp lệ: $arg" ;;
  esac
done

[ "$(uname -s)" = "Darwin" ] || die "Script này chỉ dành cho macOS. Trên Windows hãy tải Devkit-<version>-Windows-x64-Setup.exe từ https://github.com/$REPO/releases"
OS_MAJOR=$(sw_vers -productVersion | cut -d. -f1)
[ "$OS_MAJOR" -ge 13 ] || die "Devkit cần macOS 13 trở lên (máy đang chạy $(sw_vers -productVersion))."
# Real hardware, also when this Terminal runs under Rosetta.
ARCH=x64
if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = "1" ]; then ARCH=arm64; fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/devkit-install.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

sha256_of() { /usr/bin/shasum -a 256 "$1" | awk '{print $1}'; }

if [ -n "${DEVKIT_ZIP:-}" ]; then
  ZIP="$DEVKIT_ZIP"
  [ -f "$ZIP" ] || die "Không thấy file $ZIP"
  NAME=$(basename "$ZIP")
  VERSION=$(printf '%s' "$NAME" | sed -nE 's/^Devkit-([0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?)-macOS-(arm64|x64)\.zip$/\1/p')
  ZIP_ARCH=$(printf '%s' "$NAME" | sed -nE 's/^Devkit-.*-macOS-(arm64|x64)\.zip$/\1/p')
  [ -n "$VERSION" ] || die "Tên file phải có dạng Devkit-<version>-macOS-<arm64|x64>.zip"
  [ "$ZIP_ARCH" = "$ARCH" ] || die "File $NAME dành cho chip $ZIP_ARCH, máy này là $ARCH."
  EXPECTED="${DEVKIT_SHA256:-}"
  if [ -z "$EXPECTED" ] && [ -f "$ZIP.sha256" ]; then EXPECTED=$(awk '{print $1; exit}' "$ZIP.sha256"); fi
else
  say "Đang tìm bản Devkit mới nhất…"
  curl -fsSL -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28' \
    "https://api.github.com/repos/$REPO/releases/latest" -o "$TMP/release.json" \
    || die "Không đọc được bản phát hành từ GitHub. Kiểm tra mạng rồi thử lại."
  # JavaScript for Automation ships with macOS, so no jq/python is needed to read the JSON.
  INFO=$(/usr/bin/osascript -l JavaScript - "$TMP/release.json" "$ARCH" <<'JXA'
function run(argv) {
  ObjC.import('Foundation');
  const text = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null).js;
  const release = JSON.parse(text);
  const tag = String(release.tag_name || '').replace(/^v/, '');
  const name = 'Devkit-' + tag + '-macOS-' + argv[1] + '.zip';
  const assets = release.assets || [];
  const zip = assets.find(a => a.name === name);
  const sidecar = assets.find(a => a.name === name + '.sha256');
  const digest = zip && /^sha256:([a-f0-9]{64})$/i.exec(zip.digest || '');
  return [tag, zip ? zip.browser_download_url : '', digest ? digest[1].toLowerCase() : '', sidecar ? sidecar.browser_download_url : ''].join('|');
}
JXA
) || die "Không đọc được thông tin bản phát hành."
  IFS='|' read -r VERSION URL EXPECTED SIDECAR <<<"$INFO"
  [ -n "$VERSION" ] && [ -n "$URL" ] || die "Bản phát hành mới nhất chưa có file Devkit-$VERSION-macOS-$ARCH.zip."
  case "$URL" in "$DOWNLOAD_PREFIX"*) ;; *) die "Liên kết tải không thuộc GitHub Release của $REPO." ;; esac
  if [ -z "$EXPECTED" ] && [ -n "$SIDECAR" ]; then
    case "$SIDECAR" in "$DOWNLOAD_PREFIX"*) EXPECTED=$(curl -fsSL "$SIDECAR" | awk '{print $1; exit}') || EXPECTED="" ;; esac
  fi
  ZIP="$TMP/$(basename "$URL")"
  say "Đang tải Devkit $VERSION ($ARCH)…"
  curl -fL --progress-bar "$URL" -o "$ZIP" || die "Tải file thất bại."
fi

EXPECTED=$(printf '%s' "$EXPECTED" | tr 'A-F' 'a-f')
printf '%s' "$EXPECTED" | grep -Eq '^[a-f0-9]{64}$' || die "Bản phát hành không có mã SHA-256 cho file zip nên không cài. Hãy tải DMG thủ công tại https://github.com/$REPO/releases"
ACTUAL=$(sha256_of "$ZIP")
[ "$ACTUAL" = "$EXPECTED" ] || die "Mã SHA-256 không khớp (mong đợi $EXPECTED, nhận $ACTUAL). File có thể bị hỏng; đã hủy cài đặt."
say "Đã kiểm tra SHA-256."

if [ -n "${DEVKIT_INSTALL_DIR:-}" ]; then DEST="$DEVKIT_INSTALL_DIR"
elif [ -w /Applications ]; then DEST=/Applications
else DEST="$HOME/Applications"
fi
mkdir -p "$DEST" || die "Không tạo được thư mục $DEST"
APP="$DEST/Devkit.app"

# Quit a running Devkit the normal way (backend stops, recording sessions are saved).
WAS_RUNNING=0
if /usr/bin/pgrep -x Devkit >/dev/null 2>&1; then
  WAS_RUNNING=1
  say "Đang thoát Devkit…"
  /usr/bin/osascript -e "quit app id \"$APP_ID\"" >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do /usr/bin/pgrep -x Devkit >/dev/null 2>&1 || break; sleep 0.5; done
  if /usr/bin/pgrep -x Devkit >/dev/null 2>&1; then die "Devkit chưa thoát. Chọn Devkit → Dừng và thoát rồi chạy lại lệnh cài."; fi
fi

# >>> devkit-swap
# devkit_swap PID APP ZIP VERSION ARCH RESULT_FILE LOG_FILE OPEN
# Replaces APP (…/Devkit.app) with the Devkit.app inside ZIP after PID exits.
# Always leaves a runnable app behind: the old bundle is restored on any failure.
devkit_swap() {
  ds_pid="$1"; ds_app="$2"; ds_zip="$3"; ds_version="$4"; ds_arch="$5"; ds_result="$6"; ds_log="$7"; ds_open="$8"
  ds_parent=$(dirname "$ds_app"); ds_name=$(basename "$ds_app" .app)
  ds_stage=""; ds_old=""
  ds_say() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S')" "$*" >> "$ds_log" 2>/dev/null || true; }
  ds_report() {
    [ -n "$ds_result" ] || return 0
    printf '{"ok":%s,"version":"%s","reason":"%s","at":"%s"}\n' "$1" "$ds_version" "$2" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$ds_result.tmp" 2>/dev/null && mv -f "$ds_result.tmp" "$ds_result" 2>/dev/null
    return 0
  }
  ds_launch() { if [ "$ds_open" = 1 ] && [ -d "$ds_app" ]; then /usr/bin/open "$ds_app" >/dev/null 2>&1 || true; fi; }
  ds_fail() {
    ds_say "FAIL $1${2:+: $2}"
    if [ -n "$ds_old" ] && [ -d "$ds_old" ] && [ ! -e "$ds_app" ]; then mv "$ds_old" "$ds_app" 2>/dev/null && ds_say "restored previous app"; fi
    if [ -n "$ds_stage" ]; then rm -rf "$ds_stage"; fi
    ds_report false "$1"; ds_launch
    return 1
  }

  ds_say "swap $ds_app -> $ds_version ($ds_arch)"
  if [ "$ds_pid" != 0 ]; then
    ds_wait=0
    while kill -0 "$ds_pid" 2>/dev/null; do
      ds_wait=$((ds_wait + 1))
      if [ "$ds_wait" -ge 120 ]; then ds_fail WAIT_TIMEOUT; return 1; fi
      sleep 0.5
    done
  fi

  # Leftovers from an interrupted run: put a missing app back, then clear temp folders.
  if [ ! -e "$ds_app" ]; then
    for ds_dir in "$ds_parent/.$ds_name-old-"*; do
      if [ -d "$ds_dir" ]; then mv "$ds_dir" "$ds_app" && ds_say "recovered $ds_dir"; break; fi
    done
  fi
  for ds_dir in "$ds_parent/.$ds_name-old-"* "$ds_parent/.$ds_name-update-"*; do
    if [ -d "$ds_dir" ]; then rm -rf "$ds_dir"; fi
  done

  # Stage next to the target so the final move is a rename on the same volume.
  ds_stage=$(mktemp -d "$ds_parent/.$ds_name-update-XXXXXX" 2>/dev/null) || { ds_stage=""; ds_fail NOT_WRITABLE; return 1; }
  /usr/bin/ditto -x -k "$ds_zip" "$ds_stage" 2>>"$ds_log" || { ds_fail EXTRACT_FAILED; return 1; }
  ds_new="$ds_stage/$ds_name.app"
  if [ ! -d "$ds_new" ]; then ds_fail BAD_ARCHIVE; return 1; fi

  ds_plist="$ds_new/Contents/Info.plist"
  ds_got=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$ds_plist" 2>/dev/null || true)
  if [ "$ds_got" != "$ds_version" ]; then ds_fail VERSION_MISMATCH "$ds_got"; return 1; fi
  ds_exe=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$ds_plist" 2>/dev/null || true)
  ds_lipo=x86_64; if [ "$ds_arch" = arm64 ]; then ds_lipo=arm64; fi
  ds_archs=$(/usr/bin/lipo -archs "$ds_new/Contents/MacOS/$ds_exe" 2>/dev/null || true)
  case " $ds_archs " in *" $ds_lipo "*) ;; *) ds_fail ARCH_MISMATCH "$ds_archs"; return 1 ;; esac
  /usr/bin/codesign --verify --deep --strict "$ds_new" 2>>"$ds_log" || { ds_fail SIGNATURE_INVALID; return 1; }
  # Only the bundle being installed loses the quarantine flag.
  /usr/bin/xattr -dr com.apple.quarantine "$ds_new" 2>/dev/null || true

  if [ -e "$ds_app" ]; then
    ds_old="$ds_parent/.$ds_name-old-$$"
    if ! mv "$ds_app" "$ds_old" 2>"$ds_stage/mv.err"; then
      ds_err=$(cat "$ds_stage/mv.err" 2>/dev/null || true); ds_old=""
      case "$ds_err" in *"not permitted"*) ds_fail APP_MANAGEMENT "$ds_err" ;; *) ds_fail NOT_WRITABLE "$ds_err" ;; esac
      return 1
    fi
  fi
  if ! mv "$ds_new" "$ds_app" 2>>"$ds_log"; then ds_fail MOVE_FAILED; return 1; fi

  rm -rf "$ds_stage"
  if [ -n "$ds_old" ]; then rm -rf "$ds_old"; fi
  ds_say "OK $ds_version"
  ds_report true OK; ds_launch
  return 0
}
# <<< devkit-swap
if ! devkit_swap 0 "$APP" "$ZIP" "$VERSION" "$ARCH" "" "$TMP/install.log" 0; then
  cat "$TMP/install.log" >&2 || true
  die "Không cài được Devkit vào $DEST. Bản cũ (nếu có) được giữ nguyên."
fi

say "Đã cài Devkit $VERSION vào $APP"
if [ "$NO_OPEN" = 0 ]; then /usr/bin/open "$APP" || true
elif [ "$WAS_RUNNING" = 1 ]; then say "Devkit đã được thoát để cài; mở lại khi cần."
fi
