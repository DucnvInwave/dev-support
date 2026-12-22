// Clearly labelled simulation for UI work and automated tests without a phone.
// Registered only when DEVKIT_PERF_MOCK is set; never used in live mode.
import { perfError } from './errors.mjs';

export function createMockAdapter({ gaps = false } = {}) {
  let pid = 4242, running = true;
  const capabilities = {
    'process.cpu': { status: 'supported', reason: '', source: 'mock', scope: 'process', unit: 'percent' },
    'process.memory.footprint': { status: 'supported', reason: '', source: 'mock', scope: 'process', unit: 'bytes' },
    'display.fps': { status: 'supported', reason: '', source: 'mock', scope: 'display', unit: 'frames/s' },
    'gpu.utilization': { status: 'supported', reason: '', source: 'mock', scope: 'device', unit: 'percent' },
    'device.battery.temperature': { status: 'supported', reason: '', source: 'mock', scope: 'device', unit: '°C' },
    'device.battery.level': { status: 'supported', reason: '', source: 'mock', scope: 'device', unit: 'percent' },
    'process.threads': { status: 'supported', reason: '', source: 'mock', scope: 'process', unit: 'threads' }
  };
  return {
    id: 'mock', platform: 'mock', label: 'Mô phỏng (mock)',
    async tools() { return { ready: true, checks: [{ key: 'mock', label: 'Chế độ mô phỏng', status: 'pass', message: 'Dữ liệu giả lập, không phải số đo thật.' }] }; },
    async listDevices() { return [{ id: 'mock-device-0001', platform: 'mock', name: 'Thiết bị mô phỏng (mock)', model: 'Mock Phone', osVersion: 'mock 1.0', state: 'ready' }]; },
    async checkDevice(id) {
      if (id !== 'mock-device-0001') throw perfError('DEVICE_NOT_FOUND', 'Không tìm thấy thiết bị.');
      return { ready: true, device: { name: 'Thiết bị mô phỏng (mock)', model: 'Mock Phone', osVersion: 'mock 1.0' }, conditions: [{ key: 'mock', label: 'Chế độ mô phỏng', status: 'pass', message: 'Dữ liệu giả lập, không phải số đo thật.' }], capabilities, toolVersion: 'mock' };
    },
    async listApps() { return [{ bundleId: 'com.amanotes.pamadancingroad', name: 'Dancing Road (mock)', version: '1.0.0', build: '100' }, { bundleId: 'com.example.other', name: 'Other app (mock)', version: '2.3', build: '7' }]; },
    async resolveProcess(id, bundleId) {
      if (!running || bundleId !== 'com.amanotes.pamadancingroad') throw perfError('APP_NOT_RUNNING', 'Ứng dụng chưa chạy trên thiết bị. Mở ứng dụng rồi bấm Kiểm tra lại.', { retryable: true });
      return { pid, name: 'Dancing Road (mock)', version: '1.0.0', build: '100' };
    },
    startLogs({ pid: target, bundleId }, { onLog }) {
      let count = 0;
      const timer = setInterval(() => {
        count++;
        const line = (level, tag, message, extra = {}) => onLog({ at: Date.now(), pid: target, tid: target, level, tag, message, ...extra });
        line('I', 'Unity', `[mock] Frame tick ${count}`);
        if (count % 5 === 0) line('W', 'Unity', '[mock] Texture memory over budget');
        if (count % 12 === 0) line('E', 'Unity', '[mock] NullReferenceException: Object reference not set\n  at Mock.Player.Update ()');
        if (count % 20 === 0) line('I', 'ActivityManager', `[mock] Displayed ${bundleId}`, { system: true, pid: 1000 });
      }, 500);
      return { async stop() { clearInterval(timer); } };
    },
    async startStreams({ pid: target, intervalMs }, { onSample, onEvent = () => {} }) {
      const started = Date.now();
      onEvent({ type: 'battery.charging', charging: false });
      const timer = setInterval(() => {
        const second = (Date.now() - started) / 1000;
        // Optional periodic 8 s outage to exercise gap/stale handling in the UI.
        if (gaps && second % 60 > 40 && second % 60 < 48) return;
        const wave = Math.sin(second / 7);
        onSample({ metric: 'process.cpu', scope: 'process', pid: target, value: 35 + 15 * wave + Math.random() * 5, unit: 'percent', quality: 'ok', source: 'mock', label: 'mock' });
        onSample({ metric: 'process.memory.footprint', scope: 'process', pid: target, value: Math.round((420 + second * 0.05 + 10 * wave) * 1048576), unit: 'bytes', quality: 'ok', source: 'mock' });
        onSample({ metric: 'display.fps', scope: 'display', pid: null, value: Math.max(0, 58 + 2 * Math.random() - (wave > 0.9 ? 15 : 0)), unit: 'frames/s', quality: 'ok', source: 'mock' });
        onSample({ metric: 'gpu.utilization', scope: 'device', pid: null, value: Math.min(100, 55 + 20 * wave + Math.random() * 5), unit: 'percent', quality: 'ok', source: 'mock' });
        // Warms up slowly like a real battery gauge: +0.01 °C per second, capped at 41 °C.
        onSample({ metric: 'device.battery.temperature', scope: 'device', pid: null, value: Math.min(41, 30 + second * 0.01), unit: '°C', quality: 'ok', source: 'mock' });
        onSample({ metric: 'device.battery.level', scope: 'device', pid: null, value: Math.max(1, 90 - Math.floor(second / 90)), unit: 'percent', quality: 'ok', source: 'mock' });
        onSample({ metric: 'process.threads', scope: 'process', pid: target, value: 48 + Math.round(2 * wave), unit: 'threads', quality: 'ok', source: 'mock' });
      }, intervalMs);
      return { metrics: Object.keys(capabilities), async stop() { clearInterval(timer); } };
    },
    // Test controls
    _restartApp() { pid += 1; },
    _setRunning(value) { running = value; }
  };
}
