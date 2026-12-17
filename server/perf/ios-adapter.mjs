import { checkIosTools } from './ios-tools.mjs';
import { perfError } from './errors.mjs';

// Device access through pymobiledevice3 is implemented only after its CLI output has been
// captured on a real iPhone (tasks 1.x / 4.2–4.4). Until then, no output format is guessed.
const pending = () => perfError('IOS_PENDING_POC', 'Kết nối iPhone đang chờ kiểm chứng trên thiết bị thật. Hiện Devkit mới kiểm tra được Python và pymobiledevice3 trên máy tính.', { help: 'Xem docs/perf-monitor-poc.md.' });

export function createIosAdapter({ getSettings }) {
  return {
    id: 'ios', platform: 'ios', label: 'iOS',
    tools: () => checkIosTools(getSettings()),
    async listDevices() { const tools = await checkIosTools(getSettings()); if (!tools.ready) return []; throw pending(); },
    async checkDevice() { throw pending(); },
    async listApps() { throw pending(); },
    async resolveProcess() { throw pending(); },
    async startStreams() { throw pending(); }
  };
}
