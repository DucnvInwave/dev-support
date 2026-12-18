// Pure parsers for pymobiledevice3 CLI output. Formats verified on pymobiledevice3 11.78.1,
// iPadOS 17.4.1 over USB from Windows (docs/perf-monitor-poc.md); fixtures in test/fixtures/perf/ios/.

export const validUdid = value => typeof value === 'string' && /^[0-9A-Fa-f-]{20,64}$/.test(value);

/** First top-level JSON value in stdout; pymobiledevice3 prints logs to stderr only. */
export function parseJson(text) {
  const source = String(text || '');
  const start = source.search(/[[{]/);
  if (start < 0) return null;
  try { return JSON.parse(source.slice(start)); } catch { return null; }
}

/** `usbmux list` → devices. A device without ProductVersion has not been trusted yet. */
export function parseDevices(text) {
  const list = parseJson(text);
  if (!Array.isArray(list)) return [];
  return list.filter(item => validUdid(item?.UniqueDeviceID || item?.Identifier)).map(item => {
    const trusted = !!item.ProductVersion;
    const os = item.DeviceClass === 'iPad' ? 'iPadOS' : 'iOS';
    return {
      id: item.UniqueDeviceID || item.Identifier, platform: 'ios',
      name: item.DeviceName || item.DeviceClass || 'Thiết bị iOS',
      model: item.ProductType || '', osVersion: trusted ? `${os} ${item.ProductVersion}` : '',
      connection: item.ConnectionType === 'Network' ? 'wifi' : 'usb',
      state: trusted ? 'ready' : 'untrusted'
    };
  });
}

/** `apps list -t User` → object keyed by bundle id. */
export function parseApps(text) {
  const data = parseJson(text);
  if (!data || typeof data !== 'object') return [];
  return Object.values(data).filter(app => typeof app?.CFBundleIdentifier === 'string')
    .map(app => ({ bundleId: app.CFBundleIdentifier, name: app.CFBundleDisplayName || app.CFBundleName || app.CFBundleIdentifier, version: app.CFBundleShortVersionString || '', build: app.CFBundleVersion || '' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

/** `developer dvt process-id-for-bundle-id` prints a bare PID, 0 when the app is not running. */
export function parsePid(text) {
  const match = /^\s*(\d+)\s*$/m.exec(String(text || ''));
  return match ? Number(match[1]) : null;
}

export function parseBool(text) {
  const match = /^\s*(true|false)\s*$/im.exec(String(text || ''));
  return match ? match[1].toLowerCase() === 'true' : null;
}

function parseLine(line) {
  const text = String(line || '').trim();
  if (!text.startsWith('{')) return null;
  try { return JSON.parse(text); } catch { return undefined; }
}

/**
 * One line of `sysmon process monitor process -k pid -k cpuUsage -k physFootprint -k threadCount`.
 * cpuUsage is the sysmon convention: percent of one core, may exceed 100 on multi-core load.
 * Returns samples (possibly invalid, which the session records as sample.invalid), or null to ignore.
 */
export function parseSysmonLine(line, pid) {
  const row = parseLine(line);
  if (row === null) return null;
  if (row === undefined) return [{ metric: 'process.cpu' }];
  const samplePid = Number.isInteger(row.pid) ? row.pid : pid;
  return [
    { metric: 'process.cpu', scope: 'process', pid: samplePid, value: row.cpuUsage, unit: 'percent', quality: 'ok', source: 'sysmon', label: '100% = 1 nhân' },
    { metric: 'process.memory.footprint', scope: 'process', pid: samplePid, value: row.physFootprint, unit: 'bytes', quality: 'ok', source: 'sysmon' },
    // Older pymobiledevice3 may not send threadCount; skip it rather than flag every line invalid.
    ...('threadCount' in row ? [{ metric: 'process.threads', scope: 'process', pid: samplePid, value: row.threadCount, unit: 'threads', quality: 'ok', source: 'sysmon' }] : [])
  ];
}

/** One line of `developer dvt graphics`: display-wide Core Animation FPS and whole-GPU utilization, not per app. */
export function parseGraphicsLine(line) {
  const row = parseLine(line);
  if (row === null) return null;
  const samples = [{ metric: 'display.fps', scope: 'display', pid: null, value: row?.CoreAnimationFramesPerSecond, unit: 'frames/s', quality: 'ok', source: 'graphics', label: 'toàn màn hình' }];
  if (row && 'Device Utilization %' in row) samples.push({ metric: 'gpu.utilization', scope: 'device', pid: null, value: row['Device Utilization %'], unit: 'percent', quality: 'ok', source: 'graphics', label: 'toàn GPU' });
  return samples;
}

/**
 * One line of `diagnostics battery monitor` (lockdown, no tunnel, ~1 Hz):
 * {"InstantAmperage": 389, "Temperature": 2939, "Voltage": 4214, "IsCharging": false, "CurrentCapacity": 91}
 * Temperature is in hundredths of °C from the battery gauge. Returns { samples, charging } or null.
 */
export function parseBatteryLine(line) {
  const row = parseLine(line);
  if (row === null) return null;
  if (row === undefined) return { samples: [{ metric: 'device.battery.temperature' }], charging: undefined };
  const temperature = Number.isFinite(row.Temperature) ? row.Temperature / 100 : undefined;
  return {
    samples: [
      { metric: 'device.battery.temperature', scope: 'device', pid: null, value: temperature, unit: '°C', quality: 'ok', source: 'battery', label: 'cảm biến pin' },
      { metric: 'device.battery.level', scope: 'device', pid: null, value: row.CurrentCapacity, unit: 'percent', quality: 'ok', source: 'battery' }
    ],
    charging: typeof row.IsCharging === 'boolean' ? row.IsCharging : undefined
  };
}

const lastMessage = text => String(text || '').split(/\r?\n/).map(line => line.replace(/^[\s│┌└─]+|[\s│┐┘─]+$/g, '')).filter(line => line && !/^Traceback|^Usage:|^Try '/.test(line) && !/\bINFO\b/.test(line)).pop() || '';

/** Map stderr of a failed command to a Devkit error code and a Vietnamese message. */
export function classifyError(stderr) {
  const text = String(stderr || '');
  if (/Selected process exited|Failed to find a process matching/i.test(text)) return { code: 'APP_NOT_RUNNING', message: 'Ứng dụng đã thoát trên thiết bị.' };
  if (/Device not found|no device matching|NoDeviceConnected|ConnectionFailedToUsbmuxd/i.test(text)) return { code: 'DEVICE_DISCONNECTED', message: 'Không thấy thiết bị. Kiểm tra cáp USB rồi thử lại.' };
  if (/PairingDialogResponsePending|NotPaired|InvalidHostID|PasswordProtected|UserDeniedPairing|PairingError/i.test(text)) return { code: 'TRUST_REQUIRED', message: 'Thiết bị chưa tin cậy máy tính này. Mở khóa thiết bị, bấm "Tin cậy" rồi thử lại.' };
  if (/DeveloperMode|developer mode/i.test(text)) return { code: 'DEVELOPER_MODE_REQUIRED', message: 'Developer Mode đang tắt. Bật trong Cài đặt → Quyền riêng tư & Bảo mật → Chế độ nhà phát triển.' };
  if (/tunnel|RemoteXPC|InvalidServiceError|StartServiceError/i.test(text)) return { code: 'TUNNEL_FAILED', message: 'Không mở được kênh đo tới thiết bị (tunnel iOS 17+). Rút cáp, cắm lại, mở khóa thiết bị rồi thử lại.' };
  return { code: 'SERVICE_UNAVAILABLE', message: lastMessage(text).slice(0, 300) || 'Lệnh pymobiledevice3 thất bại.' };
}
