import { spawn } from 'node:child_process';
import { commandEnvironment } from '../tools.mjs';
import { checkIosTools } from './ios-tools.mjs';
import { perfError } from './errors.mjs';
import { validUdid, parseDevices, parseApps, parsePid, parseBool, parseSysmonLine, parseGraphicsLine, parseBatteryLine, classifyError } from './ios-parse.mjs';
import { parseSyslogLine, createResumeGuard, followLog } from './logs.mjs';

const RUN_TIMEOUT = 30000;
// iOS 17+ opens a userspace tunnel on every developer command (~6 s measured), so streams
// get a generous first-sample window before start fails.
const FIRST_SAMPLE_TIMEOUT = 45000;
const RESTART_DELAYS = [2000, 4000, 8000, 10000];
const TOOLS_TTL = 30000;

const USBMUX_HELP = process.platform === 'win32'
  ? 'Trên Windows cần cài app "Apple Devices" (Microsoft Store) hoặc iTunes để máy nhận thiết bị qua USB.'
  : 'Kiểm tra cáp USB, mở khóa thiết bị rồi thử lại.';

function pythonEnv() {
  // Unbuffered so streams arrive line by line; no colours or box drawing in errors.
  return { ...commandEnvironment(), PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', NO_COLOR: '1', TERM: 'dumb', COLUMNS: '200' };
}

/** Spawn with argv only (no shell), stdout and stderr kept apart. */
function launch(invocation, args) {
  return spawn(invocation.file, [...invocation.prefixArgs, ...args], { windowsHide: true, shell: false, env: pythonEnv() });
}

function run(invocation, args, timeout = RUN_TIMEOUT) {
  return new Promise((resolve, reject) => {
    const child = launch(invocation, args);
    let stdout = '', stderr = '', done = false;
    const timer = setTimeout(() => { child.kill(); finish(perfError('TIMEOUT', 'pymobiledevice3 không phản hồi. Rút cáp, cắm lại, mở khóa thiết bị rồi thử lại.', { retryable: true })); }, timeout);
    const finish = (error, value) => { if (done) return; done = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    child.stdout.setEncoding('utf8').on('data', text => { stdout = (stdout + text).slice(-2000000); });
    child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-20000); });
    child.on('error', error => finish(perfError('SERVICE_UNAVAILABLE', `Không chạy được pymobiledevice3: ${error.message}`)));
    child.on('close', code => finish(null, { code, stdout, stderr }));
  });
}

function fail(result, extraHelp = '') {
  const { code, message } = classifyError(result.stderr);
  return perfError(code, message, { retryable: true, help: extraHelp || undefined });
}

export function createIosAdapter({ getSettings, check = checkIosTools }) {
  let cached = null;
  const apps = new Map();
  async function tools() {
    const result = await check(getSettings());
    cached = { result, at: Date.now() };
    return result;
  }
  async function invocation() {
    const result = cached && Date.now() - cached.at < TOOLS_TTL ? cached.result : await tools();
    if (!result.ready) throw perfError('TOOLS_MISSING', 'Chưa đủ Python và pymobiledevice3 trên máy tính. Xem mục Công cụ ở bước 1.');
    return result.invocation;
  }
  const udid = id => { if (!validUdid(id)) throw perfError('INVALID_INPUT', 'Mã thiết bị không hợp lệ.'); return id; };

  async function processId(id, bundleId) {
    const result = await run(await invocation(), ['developer', 'dvt', 'process-id-for-bundle-id', '--udid', udid(id), bundleId]);
    const pid = result.code === 0 ? parsePid(result.stdout) : null;
    if (pid === null) throw fail(result);
    return pid;
  }

  return {
    id: 'ios', platform: 'ios', label: 'iOS',
    tools,

    async listDevices() {
      const result = await run(await invocation(), ['usbmux', 'list']);
      if (result.code !== 0) throw fail(result, USBMUX_HELP);
      return parseDevices(result.stdout);
    },

    async checkDevice(id) {
      const tool = await invocation();
      const info = await run(tool, ['lockdown', 'info', '--udid', udid(id)]);
      if (info.code !== 0) {
        const error = classifyError(info.stderr);
        if (error.code === 'DEVICE_DISCONNECTED') throw perfError('DEVICE_NOT_FOUND', error.message, { retryable: true, help: USBMUX_HELP });
        return { ready: false, code: error.code, message: error.message, device: {}, conditions: [{ key: 'trust', label: 'Tin cậy máy tính', status: 'fail', code: error.code, message: error.message }], capabilities: {}, toolVersion: cached?.result.pmd3 || '' };
      }
      let lockdown = {};
      try { lockdown = JSON.parse(info.stdout.slice(info.stdout.indexOf('{'))); } catch {}
      const os = lockdown.DeviceClass === 'iPad' ? 'iPadOS' : 'iOS';
      const major = Number.parseInt(lockdown.ProductVersion, 10) || 0;
      const device = { name: lockdown.DeviceName || '', model: lockdown.ProductType || '', osVersion: lockdown.ProductVersion ? `${os} ${lockdown.ProductVersion}` : '' };
      const conditions = [{ key: 'trust', label: 'Tin cậy máy tính', status: 'pass', message: `${device.name || 'Thiết bị'} đã tin cậy máy tính này.` }];

      const amfi = await run(tool, ['amfi', 'developer-mode-status', '--udid', id]);
      const developerMode = amfi.code === 0 ? parseBool(amfi.stdout) : null;
      if (developerMode === true) conditions.push({ key: 'developer-mode', label: 'Chế độ nhà phát triển', status: 'pass', message: 'Đã bật.' });
      else if (developerMode === false) conditions.push({ key: 'developer-mode', label: 'Chế độ nhà phát triển', status: 'fail', code: 'DEVELOPER_MODE_REQUIRED', message: 'Đang tắt. Đo hiệu năng cần bật chế độ này.', help: { summary: `Trên thiết bị: Cài đặt → Quyền riêng tư & Bảo mật → Chế độ nhà phát triển → Bật, khởi động lại rồi xác nhận "Bật". Nếu không thấy mục này, cắm thiết bị vào máy có Xcode một lần hoặc chạy lệnh dưới.`, commands: ['pymobiledevice3 amfi reveal-developer-mode'], links: [], restart: 'Xong bấm Kiểm tra lại.' } });
      else conditions.push({ key: 'developer-mode', label: 'Chế độ nhà phát triển', status: 'blocked', message: `Không đọc được trạng thái: ${classifyError(amfi.stderr).message}` });

      if (major && major < 17) conditions.push({ key: 'ddi', label: 'Developer Disk Image', status: 'blocked', message: `${device.osVersion} chưa được kiểm chứng với Devkit. Nếu không đo được, chạy lệnh dưới rồi thử lại.`, help: { commands: ['pymobiledevice3 mounter auto-mount'], links: [] } });

      const capabilities = {
        'process.cpu': { status: 'supported', reason: '100% = 1 nhân, có thể vượt 100%', source: 'sysmon', scope: 'process', unit: 'percent' },
        'process.memory.footprint': { status: 'supported', reason: 'physFootprint, gần với Memory trong Xcode', source: 'sysmon', scope: 'process', unit: 'bytes' },
        'display.fps': { status: 'supported', reason: 'FPS toàn màn hình (Core Animation), không riêng app; màn hình đứng yên thì FPS = 0', source: 'graphics', scope: 'display', unit: 'frames/s' },
        'gpu.utilization': { status: 'supported', reason: 'Device Utilization của cả GPU, không riêng app', source: 'graphics', scope: 'device', unit: 'percent' },
        'device.battery.temperature': { status: 'supported', reason: 'Cảm biến pin, gần nhiệt độ thân máy, cập nhật chậm (vài chục giây). iOS không cho đọc nhiệt độ CPU/GPU', source: 'battery', scope: 'device', unit: '°C' },
        'device.battery.level': { status: 'supported', reason: 'Đang cắm cáp thì máy thường đang sạc, không đo được mức hao pin thật', source: 'battery', scope: 'device', unit: 'percent' },
        'process.threads': { status: 'supported', reason: 'threadCount của process game', source: 'sysmon', scope: 'process', unit: 'threads' }
      };
      const ready = conditions.every(item => item.status !== 'fail');
      return { ready, code: ready ? undefined : 'DEVELOPER_MODE_REQUIRED', message: ready ? undefined : 'Thiết bị chưa đủ điều kiện để đo.', device, conditions, capabilities, toolVersion: cached?.result.pmd3 ? `pymobiledevice3 ${cached.result.pmd3}` : '' };
    },

    async listApps(id) {
      const result = await run(await invocation(), ['apps', 'list', '-t', 'User', '--udid', udid(id)]);
      if (result.code !== 0) throw fail(result);
      const list = parseApps(result.stdout);
      for (const app of list) apps.set(app.bundleId, app);
      return list;
    },

    async resolveProcess(id, bundleId) {
      const pid = await processId(id, bundleId);
      if (!pid) throw perfError('APP_NOT_RUNNING', 'Ứng dụng chưa chạy trên thiết bị. Mở ứng dụng rồi bấm Kiểm tra lại.', { retryable: true });
      const app = apps.get(bundleId);
      return { pid, name: app?.name || '', version: app?.version || '', build: app?.build || '' };
    },

    /**
     * Follow the app's os_log entries. Only this PID is requested: the whole-device log is far too busy.
     * Returns at once; problems go to onError and are retried.
     */
    startLogs({ deviceId, pid }, { onLog, onError, onResume }) {
      const id = udid(deviceId), guard = createResumeGuard();
      let offset = null;
      return followLog({
        async open() {
          const tool = await invocation();
          if (offset === null) {
            const info = await run(tool, ['lockdown', 'info', '--udid', id]);
            if (info.code !== 0) throw fail(info);
            const seconds = Number(/"TimeIntervalSince1970":\s*([\d.]+)/.exec(info.stdout)?.[1]);
            const difference = seconds ? Date.now() - seconds * 1000 : 0;
            // Starting Python takes a second or two, so a small difference is noise, not clock skew.
            offset = Math.abs(difference) < 3000 ? 0 : difference;
          }
          guard.resume();
          return launch(tool, ['syslog', 'live', '--udid', id, '--pid', String(pid), '--format', 'json']);
        },
        onLine(line) {
          const entry = parseSyslogLine(line, pid);
          if (!entry) return false;
          if (!guard.accept(entry.epochMs, line)) return true;
          const { epochMs, ...log } = entry;
          onLog({ ...log, at: epochMs + offset });
          return true;
        },
        classify: stderr => /No such option|No such command/i.test(stderr)
          ? { code: 'TOOLS_OUTDATED', fatal: true, message: 'pymobiledevice3 trên máy này quá cũ để đọc log. Cập nhật bằng lệnh: python -m pip install -U pymobiledevice3' }
          : classifyError(stderr),
        onError, onResume
      });
    },

    async startStreams({ deviceId, pid, intervalMs }, { onSample, onEvent }) {
      const tool = await invocation();
      const id = udid(deviceId);
      const children = new Set();
      let stopped = false;
      const minGap = Math.max(250, intervalMs - 150);

      function stream({ args, parse, metrics, endsWithProcess }) {
        let attempt = 0, child = null, readyResolve, readyReject, disconnected = false;
        const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
        const last = new Map();
        const open = () => {
          if (stopped) return;
          child = launch(tool, args);
          children.add(child);
          let buffer = '', stderr = '', gotLine = false;
          child.stdout.setEncoding('utf8').on('data', text => {
            buffer += text;
            let index;
            while ((index = buffer.indexOf('\n')) >= 0) {
              const samples = parse(buffer.slice(0, index)); buffer = buffer.slice(index + 1);
              if (!samples || stopped) continue;
              if (!gotLine) { gotLine = true; attempt = 0; readyResolve(); if (disconnected) { disconnected = false; onEvent({ type: 'device.connected' }); } }
              const now = Date.now();
              for (const sample of samples) {
                // sysmon emits ~2 Hz; keep the configured cadence.
                if (now - (last.get(sample.metric) ?? 0) < minGap) continue;
                last.set(sample.metric, now); onSample(sample);
              }
            }
            if (buffer.length > 100000) buffer = '';
          });
          child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-20000); });
          child.on('error', error => { stderr += `\n${error.message}`; });
          child.on('close', () => {
            children.delete(child);
            if (stopped) return;
            const error = classifyError(stderr);
            if (!gotLine && attempt === 0) readyReject(perfError(error.code, error.message, { retryable: true }));
            if (endsWithProcess && error.code === 'APP_NOT_RUNNING') { onEvent({ type: 'process.exited' }); return; }
            if (error.code === 'DEVICE_DISCONNECTED' && !disconnected) { disconnected = true; onEvent({ type: 'device.disconnected' }); }
            for (const metric of metrics) onEvent({ type: 'stream.error', metric, code: error.code, message: error.message });
            const delay = RESTART_DELAYS[Math.min(attempt, RESTART_DELAYS.length - 1)]; attempt += 1;
            setTimeout(open, delay).unref?.();
          });
        };
        open();
        return ready;
      }

      const stop = async () => {
        stopped = true;
        const closing = [...children].map(child => new Promise(resolve => { child.once('close', resolve); child.kill(); }));
        await Promise.race([Promise.all(closing), new Promise(resolve => setTimeout(resolve, 3000).unref?.())]);
      };
      const timeout = ms => new Promise((_, reject) => setTimeout(() => reject(perfError('TUNNEL_FAILED', `Thiết bị không gửi dữ liệu sau ${Math.round(ms / 1000)} giây. Rút cáp, cắm lại, mở khóa thiết bị rồi thử lại.`, { retryable: true })), ms).unref?.());

      // Lock onto this PID: if the app restarts, the session ends with PID_CHANGED instead of mixing processes.
      const sysmon = stream({ name: 'sysmon', metrics: ['process.cpu', 'process.memory.footprint', 'process.threads'], endsWithProcess: true, parse: line => parseSysmonLine(line, pid),
        args: ['developer', 'dvt', 'sysmon', 'process', 'monitor', 'process', '--udid', id, '-f', `pid=${pid}`, '-k', 'pid', '-k', 'cpuUsage', '-k', 'physFootprint', '-k', 'threadCount', '--choose', 'first'] });
      const graphics = stream({ name: 'graphics', metrics: ['display.fps', 'gpu.utilization'], parse: parseGraphicsLine, args: ['developer', 'dvt', 'graphics', '--udid', id] });
      // The battery gauge goes through lockdown (no tunnel). Report charging changes as events.
      let charging;
      const battery = stream({ name: 'battery', metrics: ['device.battery.temperature', 'device.battery.level'], args: ['diagnostics', 'battery', 'monitor', '--udid', id], parse: line => {
        const result = parseBatteryLine(line);
        if (!result) return null;
        if (result.charging !== undefined && result.charging !== charging) { charging = result.charging; onEvent({ type: 'battery.charging', charging }); }
        return result.samples;
      } });
      graphics.catch(() => {}); battery.catch(() => {});
      // Thread count is a side metric: not expected, so a pymobiledevice3 without threadCount never marks the session degraded.
      const metrics = ['process.cpu', 'process.memory.footprint'];
      try {
        await Promise.race([sysmon, timeout(FIRST_SAMPLE_TIMEOUT)]);
        // FPS/GPU and battery are optional: give each a window, but record CPU/RAM regardless.
        // A stream that never started is left out of the expected list so it does not mark the session degraded.
        const optional = async (ready, names) => { try { await Promise.race([ready, timeout(10000)]); metrics.push(...names); } catch {} };
        await Promise.all([optional(graphics, ['display.fps', 'gpu.utilization']), optional(battery, ['device.battery.temperature', 'device.battery.level'])]);
      } catch (error) { await stop(); throw error; }
      return { metrics, stop };
    }
  };
}
