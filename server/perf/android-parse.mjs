// Pure parsers for ADB shell output. Formats verified on a Redmi Note 11 (Android 13, Snapdragon 680)
// with Dancing Road (Unity) over USB from Windows; fixtures in test/fixtures/perf/android/.

/** `adb devices -l` → devices. `unauthorized` means the phone has not accepted this computer yet. */
export function parseAdbDevices(text) {
  return String(text || '').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('List of devices') && !line.startsWith('*')).map(line => {
    const [serial, state, ...parts] = line.split(/\s+/);
    const field = key => parts.find(part => part.startsWith(`${key}:`))?.slice(key.length + 1) || '';
    return { serial, state, model: field('model').replaceAll('_', ' '), device: field('device'), usb: !serial.includes(':') };
  }).filter(device => device.serial && device.state);
}

/** `getprop` lines like `[ro.product.model]: [2201117TG]` → object. */
export function parseGetprop(text) {
  const props = {};
  for (const match of String(text || '').matchAll(/^\[([^\]]+)\]: \[([^\]]*)\]/gm)) props[match[1]] = match[2];
  return props;
}

/** `pm list packages -3` → sorted package names. */
export function parsePackages(text) {
  return [...String(text || '').matchAll(/^package:([A-Za-z0-9_.]+)\s*$/gm)].map(match => match[1]).sort();
}

/** `pidof <pkg>` → list of PIDs (several when the package name is shared). */
export function parsePidof(text) {
  return String(text || '').trim().split(/\s+/).filter(item => /^\d+$/.test(item)).map(Number);
}

/** `dumpsys package <pkg>` → versionName / versionCode of the installed app. */
export function parsePackageVersion(text) {
  const source = String(text || '');
  return { version: /versionName=(\S+)/.exec(source)?.[1] || '', build: /versionCode=(\d+)/.exec(source)?.[1] || '' };
}

/**
 * `/proc/<pid>/stat`. The process name is in parentheses and may contain spaces, so fields are
 * read after the last ')'. utime/stime are clock ticks; num_threads is field 20.
 */
export function parseProcStat(text) {
  const source = String(text || '');
  const close = source.lastIndexOf(')');
  const pid = Number.parseInt(source, 10);
  if (close < 0 || !Number.isInteger(pid)) return null;
  const fields = source.slice(close + 2).trim().split(/\s+/);
  const utime = Number(fields[11]), stime = Number(fields[12]), threads = Number(fields[17]), start = Number(fields[19]);
  if (![utime, stime, threads, start].every(Number.isFinite)) return null;
  return { pid, ticks: utime + stime, threads, start };
}

/** First line of `/proc/stat`: total clock ticks of all CPUs (user..steal). */
export function parseCpuTotal(text) {
  const match = /^cpu\s+([\d\s]+)$/m.exec(String(text || ''));
  if (!match) return null;
  const values = match[1].trim().split(/\s+/).slice(0, 8).map(Number);
  return values.length >= 4 && values.every(Number.isFinite) ? values.reduce((sum, value) => sum + value, 0) : null;
}

/**
 * Process CPU as percent of one core (same convention as iOS sysmon, can exceed 100):
 * process ticks / (all-CPU ticks / CPU count) over the same interval.
 */
export function cpuPercent(previous, current, cpus) {
  if (!previous || !current || !(cpus > 0)) return null;
  const processTicks = current.ticks - previous.ticks, totalTicks = current.total - previous.total;
  if (!(totalTicks > 0) || processTicks < 0) return null;
  return processTicks / (totalTicks / cpus) * 100;
}

/** `dumpsys meminfo <pid>` → total PSS in bytes (Android prints kilobytes). */
export function parseMeminfoPss(text) {
  const source = String(text || '');
  const match = /TOTAL PSS:\s+(\d+)/.exec(source) || /^\s*TOTAL\s+(\d+)/m.exec(source);
  return match ? Number(match[1]) * 1024 : null;
}

/** `dumpsys battery` → temperature (°C), level (%) and whether it is charging. */
export function parseBattery(text) {
  const source = String(text || '');
  const number = key => { const match = new RegExp(`^\\s*${key}: (-?\\d+)`, 'm').exec(source); return match ? Number(match[1]) : null; };
  const temperature = number('temperature'), level = number('level'), scale = number('scale') || 100, status = number('status');
  return {
    temperature: temperature === null ? null : temperature / 10,
    level: level === null ? null : level * 100 / scale,
    // BatteryManager.BATTERY_STATUS_CHARGING = 2
    charging: status === null ? undefined : status === 2
  };
}

/** `dumpsys thermalservice` → PowerManager thermal status 0 (none) .. 6 (shutdown), or null. */
export function parseThermalStatus(text) {
  const match = /^Thermal Status: (\d)/m.exec(String(text || ''));
  return match ? Number(match[1]) : null;
}

/** Qualcomm `/sys/class/kgsl/kgsl-3d0/gpubusy`: "busy total" over the driver's last window → percent. */
export function parseGpuBusy(text) {
  const match = /^\s*(\d+)\s+(\d+)\s*$/m.exec(String(text || ''));
  if (!match) return null;
  const busy = Number(match[1]), total = Number(match[2]);
  return total > 0 ? Math.min(100, busy / total * 100) : null;
}

const LAYER_NAME = /^[^'\r\n]{1,300}$/;
/**
 * Layers of the app from `dumpsys SurfaceFlinger --list`, most likely to carry frames first.
 * Unity and most games render into a SurfaceView (its BLAST layer on Android 12+); a full-screen
 * ad or a normal app screen draws into its window layer instead.
 */
export function layerCandidates(text, packageName) {
  const lines = [...new Set(String(text || '').split(/\r?\n/).map(line => line.trim()))]
    .filter(line => line.includes(`${packageName}/`) && LAYER_NAME.test(line) && !/^(ActivityRecord|Background for|Bounds for)|ActivityRecordInputSink|animation-leash/.test(line));
  const rank = line => line.startsWith('SurfaceView[') ? (line.includes('(BLAST)') ? 0 : 1) : line.startsWith(packageName) ? 2 : 3;
  return lines.sort((a, b) => rank(a) - rank(b));
}
export const pickLayer = (text, packageName) => layerCandidates(text, packageName)[0] || null;

/** Full activity class behind a layer name ("com.amanotes.pamadancingroad.DRUnityPlayerActivity"). */
export function layerClass(layer, packageName = '') {
  const match = /\/([\w.$]+?)(?:\]|\(|#|$)/.exec(String(layer || ''));
  if (!match) return '';
  return match[1].startsWith('.') ? packageName + match[1] : match[1];
}
/** Activity behind a layer name, shortened for an event label ("DRUnityPlayerActivity"). */
export const layerActivity = layer => layerClass(layer).split('.').pop();

// Full-screen activities of common ad SDKs (Unity Ads, AdMob, AppLovin, ironSource, Pangle, Mintegral, ...).
const AD_SDK = /\b(?:com\.unity3d\.(?:ads|services\.ads)|com\.google\.android\.gms\.ads|com\.applovin|com\.ironsource|com\.bytedance\.sdk\.openadsdk|com\.mbridge|com\.vungle|com\.facebook\.ads|com\.chartboost|com\.inmobi|com\.fyber|com\.adcolony|com\.yandex\.mobile\.ads|com\.moloco|com\.bigossp|io\.bidmachine)\./;
/** True when the layer belongs to an ad SDK's activity rather than the game itself. */
export const isAdLayer = (layer, packageName = '') => AD_SDK.test(layerClass(layer, packageName));

const PENDING = 9e18; // INT64_MAX marks a frame that is not presented yet
/**
 * `dumpsys SurfaceFlinger --latency <layer>`: first line is the refresh period (ns), then up to
 * 127 rows "desired present, actual present, frame ready" in ns. Returns the refresh period and
 * the actual present times (sorted), ignoring empty and pending rows.
 */
export function parseLatency(text) {
  const lines = String(text || '').trim().split(/\r?\n/);
  const refreshNs = Number(lines[0]);
  if (!Number.isFinite(refreshNs) || refreshNs <= 0) return null;
  const presents = [];
  for (const line of lines.slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 3) continue;
    const present = Number(parts[1]);
    if (present > 0 && present < PENDING) presents.push(present);
  }
  return { refreshNs, presents: presents.sort((a, b) => a - b) };
}

/**
 * Frames presented since the previous read. FPS = new frames / time they span; when nothing new
 * was presented the surface is idle (0 FPS). Returns { fps, last } where last is kept for the next call.
 */
export function framesSince(latency, previousLast, elapsedMs) {
  if (!latency) return null;
  const fresh = previousLast === null ? [] : latency.presents.filter(time => time > previousLast);
  const last = latency.presents.length ? latency.presents.at(-1) : previousLast;
  // Nothing drawn at all in the buffer: the surface is idle.
  if (!latency.presents.length) return { fps: 0, last };
  if (previousLast === null) return { fps: null, last };
  if (!fresh.length) return { fps: 0, last };
  // The buffer holds only ~127 frames (about 2 s at 60 Hz). If older frames already fell out,
  // measure over the frames still visible instead of the whole interval.
  if (latency.presents[0] > previousLast && fresh.length > 1) return { fps: (fresh.length - 1) / ((fresh.at(-1) - fresh[0]) / 1e9), last };
  // Span from the previous last frame to the newest one; fall back to wall time for a single frame.
  const spanMs = Math.max((fresh.at(-1) - previousLast) / 1e6, 1);
  const fps = fresh.length / (fresh.length > 1 ? spanMs : Math.max(spanMs, elapsedMs)) * 1000;
  return { fps: Math.min(fps, 1e9 / latency.refreshNs * 1.05), last };
}

/** Map adb stderr to a Devkit error code and a Vietnamese message. */
export function classifyAdbError(stderr) {
  const text = String(stderr || '');
  if (/unauthorized/i.test(text)) return { code: 'TRUST_REQUIRED', message: 'Điện thoại chưa cho phép gỡ lỗi USB từ máy tính này. Mở khóa điện thoại và bấm "Cho phép".' };
  if (/device offline/i.test(text)) return { code: 'DEVICE_DISCONNECTED', message: 'Điện thoại đang offline. Rút cáp, cắm lại rồi thử lại.' };
  if (/not found|no devices|device '.*' not found|closed/i.test(text)) return { code: 'DEVICE_DISCONNECTED', message: 'Không thấy điện thoại. Kiểm tra cáp USB rồi thử lại.' };
  const line = text.split(/\r?\n/).map(item => item.trim()).filter(Boolean).pop() || '';
  return { code: 'SERVICE_UNAVAILABLE', message: line.slice(0, 300) || 'Lệnh ADB thất bại.' };
}
