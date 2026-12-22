import { spawn } from 'node:child_process';
import { commandEnvironment, resolveTools, validSerial } from '../tools.mjs';
import { perfError } from './errors.mjs';
import {
  parseAdbDevices, parseGetprop, parsePackages, parsePidof, parsePackageVersion, parseProcStat, parseCpuTotal, cpuPercent,
  parseMeminfoPss, parseBattery, parseThermalStatus, parseGpuBusy, layerCandidates, layerActivity, isAdLayer, parseLatency, framesSince, classifyAdbError
} from './android-parse.mjs';
import { parseLogcatLine, createLogcatFilter, createResumeGuard, followLog } from './logs.mjs';

const RUN_TIMEOUT = 20000;
const FIRST_SAMPLE_TIMEOUT = 20000;
const RESTART_DELAYS = [2000, 4000, 8000, 10000];
const PLATFORM_TOOLS_URL = 'https://developer.android.com/tools/releases/platform-tools';
const GPU_BUSY = '/sys/class/kgsl/kgsl-3d0/gpubusy';
const PROPS = ['ro.product.model', 'ro.product.marketname', 'ro.product.manufacturer', 'ro.build.version.release', 'ro.build.version.sdk'];

/** Spawn adb with argv only (no host shell); stdout and stderr kept apart. Tests swap in a fake adb. */
const defaultLaunch = (adb, args) => spawn(adb, args, { windowsHide: true, shell: false, env: commandEnvironment() });

function run(adb, args, timeout = RUN_TIMEOUT, launch = defaultLaunch) {
  return new Promise((resolve, reject) => {
    const child = launch(adb, args);
    let stdout = '', stderr = '', done = false;
    const timer = setTimeout(() => { child.kill(); finish(perfError('TIMEOUT', 'ADB không phản hồi. Rút cáp, cắm lại, mở khóa điện thoại rồi thử lại.', { retryable: true })); }, timeout);
    const finish = (error, value) => { if (done) return; done = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    child.stdout.setEncoding('utf8').on('data', text => { stdout = (stdout + text).slice(-4000000); });
    child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-20000); });
    child.on('error', error => finish(perfError('SERVICE_UNAVAILABLE', `Không chạy được ADB: ${error.message}`)));
    child.on('close', code => finish(null, { code, stdout: stdout.replace(/\r/g, ''), stderr }));
  });
}

/** Split shell output into "@@X" sections: returns [{ tag, body }] for one block ending in "@@E". */
function sections(block) {
  const result = [];
  let current = null;
  for (const line of block.split('\n')) {
    const marker = /^@@([A-Z]+)$/.exec(line.trim());
    if (marker) { current = { tag: marker[1], lines: [] }; result.push(current); }
    else if (current) current.lines.push(line);
  }
  return result.map(item => ({ tag: item.tag, body: item.lines.join('\n') }));
}

export function createAndroidAdapter({ getSettings, tools: findTools = resolveTools, spawnAdb = defaultLaunch }) {
  const launch = spawnAdb;
  const exec = (adb, args, timeout) => run(adb, args, timeout, launch);
  const apps = new Map();
  async function adbPath() {
    const { adb } = await findTools(getSettings());
    if (!adb) throw perfError('TOOLS_MISSING', 'Chưa tìm thấy ADB. Cài Android SDK Platform-Tools hoặc chỉ đường dẫn ADB trong Cài đặt.');
    return adb;
  }
  const serial = id => { if (!validSerial(id)) throw perfError('INVALID_INPUT', 'Mã thiết bị không hợp lệ.'); return id; };
  const fail = result => { const { code, message } = classifyAdbError(result.stderr || result.stdout); return perfError(code, message, { retryable: true }); };
  const shell = async (id, script, timeout) => exec(await adbPath(), ['-s', serial(id), 'shell', script], timeout);

  async function pidsOf(id, packageName) {
    const result = await shell(id, `pidof ${packageName}`);
    if (result.code !== 0 && result.stderr.trim()) throw fail(result);
    return parsePidof(result.stdout);
  }

  return {
    id: 'android', platform: 'android', label: 'Android',

    async tools() {
      const { adb } = await findTools(getSettings());
      if (!adb) return { ready: false, checks: [{ key: 'adb', label: 'ADB (Android Platform-Tools)', status: 'fail', code: 'ADB_MISSING', message: 'Chưa tìm thấy ADB trên máy tính này.', help: { summary: 'Cài Android SDK Platform-Tools (hoặc Android Studio / Unity có Android Build Support). Nếu ADB nằm ở chỗ khác, điền đường dẫn trong Cài đặt → Vị trí công cụ kết nối thiết bị.', commands: [], links: [{ label: 'Tải Android SDK Platform-Tools', url: PLATFORM_TOOLS_URL }], restart: 'Cài xong bấm Kiểm tra lại.' } }] };
      const version = await exec(adb, ['version'], 10000).catch(() => null);
      const text = /Android Debug Bridge version ([\d.]+)/.exec(version?.stdout || '')?.[1];
      return { ready: true, checks: [{ key: 'adb', label: 'ADB (Android Platform-Tools)', status: 'pass', message: text ? `ADB ${text}` : 'Đã tìm thấy ADB.' }] };
    },

    async listDevices() {
      const adb = await adbPath();
      const result = await exec(adb, ['devices', '-l']);
      if (result.code !== 0) throw fail(result);
      const devices = parseAdbDevices(result.stdout);
      return Promise.all(devices.map(async device => {
        const base = { id: device.serial, platform: 'android', name: device.model || device.serial, model: device.model, osVersion: '', connection: device.usb ? 'usb' : 'wifi', state: device.state === 'device' ? 'ready' : device.state === 'unauthorized' ? 'untrusted' : 'offline' };
        if (device.state !== 'device' || !validSerial(device.serial)) return base;
        const props = parseGetprop((await exec(adb, ['-s', device.serial, 'shell', 'getprop'], 10000).catch(() => ({ stdout: '' }))).stdout);
        return { ...base, name: props['ro.product.marketname'] || props['ro.product.model'] || base.name, model: props['ro.product.model'] || base.model, osVersion: props['ro.build.version.release'] ? `Android ${props['ro.build.version.release']}` : '' };
      }));
    },

    async checkDevice(id) {
      const adb = await adbPath();
      const list = parseAdbDevices((await exec(adb, ['devices', '-l'])).stdout);
      const entry = list.find(device => device.serial === serial(id));
      if (!entry) throw perfError('DEVICE_NOT_FOUND', 'Không thấy điện thoại. Kiểm tra cáp USB rồi bấm Kiểm tra lại.', { retryable: true });
      if (entry.state !== 'device') {
        const unauthorized = entry.state === 'unauthorized';
        const condition = unauthorized
          ? { key: 'usb-debugging', label: 'Cho phép gỡ lỗi USB', status: 'fail', code: 'TRUST_REQUIRED', message: 'Điện thoại chưa cho phép máy tính này.', help: { summary: 'Mở khóa điện thoại, bấm "Cho phép" ở hộp thoại "Cho phép gỡ lỗi USB?" (nên tick "Luôn cho phép từ máy tính này"). Không thấy hộp thoại thì rút cáp, cắm lại.', commands: [], links: [], restart: 'Xong bấm Kiểm tra lại.' } }
          : { key: 'usb-debugging', label: 'Kết nối ADB', status: 'fail', code: 'DEVICE_DISCONNECTED', message: `Điện thoại đang ở trạng thái "${entry.state}". Rút cáp, cắm lại rồi thử lại.` };
        return { ready: false, code: condition.code, message: condition.message, device: { name: entry.model, model: entry.model, osVersion: '' }, conditions: [condition], capabilities: {}, toolVersion: 'adb' };
      }
      // One round trip for everything the capability table needs.
      const probe = await shell(id, `echo @@P; getprop; echo @@N; nproc; echo @@G; cat ${GPU_BUSY} 2>/dev/null; echo @@T; dumpsys thermalservice 2>/dev/null | grep 'Thermal Status'; echo @@B; dumpsys battery; echo @@E`);
      if (probe.code !== 0) throw fail(probe);
      const part = Object.fromEntries(sections(probe.stdout).map(item => [item.tag, item.body]));
      const props = parseGetprop(part.P);
      const sdk = Number(props['ro.build.version.sdk']) || 0;
      const device = { name: props['ro.product.marketname'] || props['ro.product.model'] || entry.model, model: props['ro.product.model'] || entry.model, osVersion: props['ro.build.version.release'] ? `Android ${props['ro.build.version.release']}` : '' };
      const conditions = [{ key: 'usb-debugging', label: 'Cho phép gỡ lỗi USB', status: 'pass', message: `${device.name} đã cho phép máy tính này.` }];
      if (sdk && sdk < 26) conditions.push({ key: 'android-version', label: 'Phiên bản Android', status: 'blocked', message: `${device.osVersion} chưa được kiểm chứng với Devkit (đã thử trên Android 13). Có thể thiếu một số chỉ số.` });
      const gpu = parseGpuBusy(part.G) !== null, thermal = parseThermalStatus(part.T) !== null, battery = parseBattery(part.B);
      const capabilities = {
        'process.cpu': { status: 'supported', reason: '100% = 1 nhân, có thể vượt 100% (từ /proc, cùng quy ước với iOS)', source: 'proc', scope: 'process', unit: 'percent' },
        'process.memory.pss': { status: 'supported', reason: 'TOTAL PSS (dumpsys meminfo --local, không làm game khựng), khác footprint của iOS; đọc mỗi ≥ 2 giây', source: 'meminfo', scope: 'process', unit: 'bytes' },
        'surface.fps': { status: 'supported', reason: 'Khung hình của layer game (SurfaceFlinger). Game ở nền hoặc bị quảng cáo che thì FPS = 0', source: 'surfaceflinger', scope: 'surface', unit: 'frames/s' },
        'gpu.utilization': gpu ? { status: 'supported', reason: 'gpubusy của GPU Adreno (Qualcomm), cả GPU, không riêng app', source: 'kgsl', scope: 'device', unit: 'percent' } : { status: 'unsupported', reason: 'Máy không cho đọc mức dùng GPU (chỉ đọc được trên chip Qualcomm)', source: 'kgsl', scope: 'device', unit: 'percent' },
        'device.battery.temperature': battery.temperature !== null ? { status: 'supported', reason: 'Cảm biến pin (dumpsys battery), gần nhiệt độ thân máy', source: 'battery', scope: 'device', unit: '°C' } : { status: 'unsupported', reason: 'dumpsys battery không có nhiệt độ', source: 'battery', scope: 'device', unit: '°C' },
        'device.battery.level': { status: battery.level !== null ? 'supported' : 'unsupported', reason: 'Đang cắm cáp thì máy thường đang sạc, không đo được mức hao pin thật', source: 'battery', scope: 'device', unit: 'percent' },
        'device.thermal.status': thermal ? { status: 'supported', reason: 'Trạng thái nhiệt của Android (0 bình thường … 6 sắp tắt máy); từ mức 3 hệ thống bắt đầu hạ hiệu năng', source: 'thermalservice', scope: 'device', unit: 'status' } : { status: 'unsupported', reason: 'Cần Android 10 trở lên', source: 'thermalservice', scope: 'device', unit: 'status' },
        'process.threads': { status: 'supported', reason: 'num_threads trong /proc', source: 'proc', scope: 'process', unit: 'threads' }
      };
      return { ready: true, device, conditions, capabilities, toolVersion: 'adb', cpus: Number.parseInt(part.N, 10) || null };
    },

    async listApps(id) {
      const result = await shell(id, 'pm list packages -3');
      if (result.code !== 0) throw fail(result);
      return parsePackages(result.stdout).map(bundleId => ({ bundleId, name: bundleId, version: '', build: '' }));
    },

    async resolveProcess(id, bundleId) {
      const pids = await pidsOf(id, bundleId);
      if (!pids.length) throw perfError('APP_NOT_RUNNING', 'Ứng dụng chưa chạy trên điện thoại. Mở ứng dụng rồi bấm Kiểm tra lại.', { retryable: true });
      if (pids.length > 1) throw perfError('AMBIGUOUS_PROCESS', `Ứng dụng có ${pids.length} process cùng tên (${pids.join(', ')}). Đóng hẳn ứng dụng, mở lại rồi thử lại.`, { retryable: true });
      if (!apps.has(bundleId)) apps.set(bundleId, parsePackageVersion((await shell(id, `dumpsys package ${bundleId} | grep -m2 -e versionName -e versionCode`).catch(() => ({ stdout: '' }))).stdout));
      const info = apps.get(bundleId);
      return { pid: pids[0], name: bundleId, version: info.version, build: info.build };
    },

    /**
     * Follow logcat for this app from now on. Returns at once; problems go to onError and are retried.
     * Phone and computer clocks differ, so entries are moved to computer time before they are reported.
     */
    startLogs({ deviceId, bundleId, pid }, { onLog, onError, onResume }) {
      const id = serial(deviceId), keep = createLogcatFilter({ bundleId, pid }), guard = createResumeGuard();
      let offset = null, since = 0;
      return followLog({
        async open() {
          const adb = await adbPath();
          if (offset === null) {
            const before = Date.now();
            const result = await exec(adb, ['-s', id, 'shell', 'echo ${EPOCHREALTIME:-$(date +%s)}'], 10000);
            const seconds = /^\d+(?:[.,]\d+)?/.exec(result.stdout.trim())?.[0];
            if (result.code !== 0 || !seconds) throw fail(result);
            // `date +%s` drops the fraction: assume the middle of that second.
            since = Math.round(Number(seconds.replace(',', '.')) * 1000) + (/[.,]/.test(seconds) ? 0 : 500);
            offset = (before + Date.now()) / 2 - since;
          }
          guard.resume();
          return launch(adb, ['-s', id, 'logcat', '-v', 'threadtime', '-v', 'epoch', '-T', ((guard.last || since) / 1000).toFixed(3)]);
        },
        onLine(line) {
          const entry = parseLogcatLine(line);
          if (!entry) return false;
          if (!guard.accept(entry.epochMs, line)) return true;
          for (const { epochMs, ...log } of keep(entry)) onLog({ ...log, at: epochMs + offset });
          return true;
        },
        classify: classifyAdbError, onError, onResume
      });
    },

    async startStreams({ deviceId, bundleId, pid, intervalMs }, { onSample, onEvent }) {
      const adb = await adbPath();
      const id = serial(deviceId);
      if (!Number.isInteger(pid) || pid <= 0) throw perfError('INVALID_INPUT', 'PID không hợp lệ.');
      const cpus = Number.parseInt((await exec(adb, ['-s', id, 'shell', 'nproc'])).stdout, 10) || 1;
      const children = new Set();
      let stopped = false, disconnected = false, charging;
      const seconds = ms => (ms / 1000).toFixed(2);

      // Choose the app layer that is drawing right now: the game's SurfaceView, or a full-screen ad
      // window while an ad covers the game. Announce the switch so the timeline shows ad periods.
      let currentActivity = '';
      async function layerScript() {
        if (!bundleId) return '';
        const list = await exec(adb, ['-s', id, 'shell', 'dumpsys SurfaceFlinger --list'], 10000).catch(() => ({ stdout: '' }));
        const candidates = layerCandidates(list.stdout, bundleId).slice(0, 4);
        if (!candidates.length) return '';
        let layer = candidates[0];
        if (candidates.length > 1) {
          const probe = await exec(adb, ['-s', id, 'shell', candidates.map(name => `echo @@C; dumpsys SurfaceFlinger --latency '${name}';`).join(' ') + ' echo @@E'], 10000).catch(() => ({ stdout: '' }));
          const drawing = sections(probe.stdout).findIndex(part => (parseLatency(part.body)?.presents.length || 0) > 0);
          if (drawing >= 0) layer = candidates[drawing];
        }
        const activity = layerActivity(layer);
        if (activity && activity !== currentActivity) { currentActivity = activity; onEvent({ type: 'surface.layer', label: activity, ad: isAdLayer(layer, bundleId) }); }
        return `echo @@L; dumpsys SurfaceFlinger --latency '${layer}';`;
      }

      function stream({ name, metrics, script, parse, endsWithProcess }) {
        let attempt = 0, readyResolve, readyReject, repick = false;
        const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
        const open = async () => {
          if (stopped) return;
          const child = launch(adb, ['-s', id, 'shell', await script()]);
          if (stopped) { child.kill(); return; }
          children.add(child);
          let buffer = '', stderr = '', gotBlock = false, gone = false;
          const state = { repick: () => { repick = true; child.kill(); } };
          child.stdout.setEncoding('utf8').on('data', text => {
            buffer += text.replace(/\r/g, '');
            let index;
            while ((index = buffer.indexOf('@@E\n')) >= 0) {
              const block = buffer.slice(0, index); buffer = buffer.slice(index + 4);
              if (stopped) continue;
              const parts = sections(block);
              if (!gotBlock) { gotBlock = true; attempt = 0; readyResolve(); if (disconnected) { disconnected = false; onEvent({ type: 'device.connected' }); } }
              for (const sample of parse(parts, state) || []) onSample(sample);
            }
            if (buffer.includes('@@GONE')) gone = true;
            if (buffer.length > 2000000) buffer = '';
          });
          child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-20000); });
          child.on('error', error => { stderr += `\n${error.message}`; });
          child.on('close', () => {
            children.delete(child);
            if (stopped) return;
            if (repick) { repick = false; void open(); return; }
            if (gone) { if (endsWithProcess) onEvent({ type: 'process.exited' }); return; }
            const error = classifyAdbError(stderr);
            if (!gotBlock && attempt === 0) readyReject(perfError(error.code, error.message, { retryable: true }));
            if (error.code === 'DEVICE_DISCONNECTED' && !disconnected) { disconnected = true; onEvent({ type: 'device.disconnected' }); }
            for (const metric of metrics) onEvent({ type: 'stream.error', metric, code: error.code, message: error.message });
            const delay = RESTART_DELAYS[Math.min(attempt, RESTART_DELAYS.length - 1)]; attempt += 1;
            setTimeout(() => void open(), delay).unref?.();
          });
        };
        void open();
        return ready;
      }

      // Fast loop at the sampling interval: CPU and threads from /proc, GPU busy, frames of the game layer.
      let previous = null, lastFrame = null, lastFrameAt = 0, idleReads = 0, lastRepick = Date.now();
      const fast = stream({
        name: 'fast', endsWithProcess: true, metrics: ['process.cpu', 'process.threads', 'gpu.utilization', 'surface.fps'],
        script: async () => `p=${pid}; while [ -e /proc/$p ]; do echo @@S; cat /proc/$p/stat; head -n 1 /proc/stat; echo @@G; cat ${GPU_BUSY} 2>/dev/null; ${await layerScript()} echo @@E; sleep ${seconds(Math.max(200, intervalMs - 250))}; done; echo @@GONE`,
        parse: (parts, state) => {
          const samples = [];
          const now = Date.now();
          for (const { tag, body } of parts) {
            if (tag === 'S') {
              const stat = parseProcStat(body.split('\n')[0]), total = parseCpuTotal(body);
              if (!stat || total === null) { samples.push({ metric: 'process.cpu' }); continue; }
              const current = { ticks: stat.ticks, total };
              const value = cpuPercent(previous, current, cpus);
              previous = current;
              if (value !== null) samples.push({ metric: 'process.cpu', scope: 'process', pid: stat.pid, value, unit: 'percent', quality: 'ok', source: 'proc', label: '100% = 1 nhân' });
              samples.push({ metric: 'process.threads', scope: 'process', pid: stat.pid, value: stat.threads, unit: 'threads', quality: 'ok', source: 'proc' });
            } else if (tag === 'G') {
              const value = parseGpuBusy(body);
              if (value !== null) samples.push({ metric: 'gpu.utilization', scope: 'device', pid: null, value, unit: 'percent', quality: 'ok', source: 'kgsl', label: 'toàn GPU' });
            } else if (tag === 'L') {
              const latency = parseLatency(body);
              const frames = latency ? framesSince(latency, lastFrame, lastFrameAt ? now - lastFrameAt : intervalMs) : null;
              if (frames) { lastFrame = frames.last; lastFrameAt = now; }
              if (frames?.fps !== null && frames?.fps !== undefined) samples.push({ metric: 'surface.fps', scope: 'surface', pid: null, value: frames.fps, unit: 'frames/s', quality: 'ok', source: 'surfaceflinger', label: currentActivity || 'layer của app' });
              // No new frames for a few reads: the layer may be gone (ad on top, activity recreated).
              // Look for the layer that is drawing, at most every 10 s so a paused game is not churned.
              idleReads = frames?.fps ? 0 : idleReads + 1;
              if (idleReads >= 3 && now - lastRepick > 10000) { idleReads = 0; lastRepick = now; lastFrame = null; state.repick(); }
            }
          }
          return samples;
        }
      });

      // Slow loop (≥ 2 s): PSS, battery and thermal change slowly.
      // `--local` makes system_server read the memory maps itself. Without it the game process is asked
      // to dump its own memory and freezes for ~170-200 ms each time (measured: FPS 60 → ~40 every read).
      const slowMs = Math.max(2000, intervalMs);
      const slow = stream({
        name: 'slow', metrics: ['process.memory.pss', 'device.battery.temperature', 'device.battery.level', 'device.thermal.status'],
        script: async () => `p=${pid}; while [ -e /proc/$p ]; do echo @@M; dumpsys meminfo --local $p | grep -E 'TOTAL PSS:|^ *TOTAL '; echo @@B; dumpsys battery; echo @@T; dumpsys thermalservice 2>/dev/null | grep 'Thermal Status'; echo @@E; sleep ${seconds(Math.max(500, slowMs - 600))}; done; echo @@GONE`,
        parse: parts => {
          const samples = [];
          for (const { tag, body } of parts) {
            if (tag === 'M') samples.push({ metric: 'process.memory.pss', scope: 'process', pid, value: parseMeminfoPss(body) ?? undefined, unit: 'bytes', quality: 'ok', source: 'meminfo' });
            else if (tag === 'B') {
              const battery = parseBattery(body);
              if (battery.temperature !== null) samples.push({ metric: 'device.battery.temperature', scope: 'device', pid: null, value: battery.temperature, unit: '°C', quality: 'ok', source: 'battery', label: 'cảm biến pin' });
              if (battery.level !== null) samples.push({ metric: 'device.battery.level', scope: 'device', pid: null, value: battery.level, unit: 'percent', quality: 'ok', source: 'battery' });
              if (battery.charging !== undefined && battery.charging !== charging) { charging = battery.charging; onEvent({ type: 'battery.charging', charging }); }
            } else if (tag === 'T') {
              const status = parseThermalStatus(body);
              if (status !== null) samples.push({ metric: 'device.thermal.status', scope: 'device', pid: null, value: status, unit: 'status', quality: 'ok', source: 'thermalservice' });
            }
          }
          return samples;
        }
      });

      const stop = async () => {
        stopped = true;
        const closing = [...children].map(child => new Promise(resolve => { child.once('close', resolve); child.kill(); }));
        await Promise.race([Promise.all(closing), new Promise(resolve => setTimeout(resolve, 3000).unref?.())]);
      };
      const timeout = ms => new Promise((_, reject) => setTimeout(() => reject(perfError('SERVICE_UNAVAILABLE', `Điện thoại không gửi dữ liệu sau ${Math.round(ms / 1000)} giây. Rút cáp, cắm lại, mở khóa điện thoại rồi thử lại.`, { retryable: true })), ms).unref?.());
      try { await Promise.race([Promise.all([fast, slow]), timeout(FIRST_SAMPLE_TIMEOUT)]); }
      catch (error) { await stop(); throw error; }
      // CPU and memory are required; FPS, GPU, battery and thermal are side metrics that never mark the session degraded.
      return { metrics: ['process.cpu', 'process.memory.pss'], stop };
    }
  };
}
