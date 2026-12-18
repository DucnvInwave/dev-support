import path from 'node:path';
import { stat } from 'node:fs/promises';
import { validSerial, validAppId, validateZip } from '../tools.mjs';
import { readConfigFile } from '../config-files.mjs';
import { validSessionId } from '../perf/storage.mjs';
import { publicMeta } from '../perf/session.mjs';
import { perfError } from '../perf/errors.mjs';
import { validBundleId } from '../perf/index.mjs';
import { sessionInsights } from '../../public/perf-tools.js';
import { parseTOML } from '../../public/toml-tools.js';

const MAX_ZIP = 1024 ** 3;
const LIVE_WINDOW_MS = 10000;
const MAX_CONFIG_OUTPUT = 100000;
const round = value => typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) / 100 : value;
const fail = message => { throw new Error(message); };

/** Picks the device: the given one, or the only connected one. Lists the choices otherwise. */
export function pickDevice(device, connected, { label = 'thiết bị' } = {}) {
  if (device !== undefined && device !== null && device !== '') {
    if (!validSerial(device)) fail('Thiết bị không hợp lệ.');
    return device;
  }
  const ready = connected.filter(item => item.ready);
  if (ready.length === 1) return ready[0].id;
  const list = connected.map(item => `- ${item.id}${item.model ? ` (${item.model})` : ''}${item.ready ? '' : ` [${item.state}]`}`).join('\n');
  if (!ready.length) fail(`Không có ${label} nào sẵn sàng.${list ? `\nĐang thấy:\n${list}` : ' Cắm thiết bị và bật USB debugging, rồi gọi devkit_status.'}`);
  fail(`Có ${ready.length} ${label} đang kết nối. Truyền tham số "device" là một trong:\n${list}`);
}

/** Masks values that look secret before config content reaches the agent. */
const SECRET_KEY = /token|key|secret|passw|auth|credential|cookie|session/i;
const SECRET_VALUE = /^(sk-|ghp_|gho_|ghu_|ghs_|github_pat_|xox[abpr]-|AIza|Bearer\s)/;
export const HIDDEN = '«đã ẩn»';
export function maskSecrets(value, { all = false, key = '' } = {}) {
  const hideHere = all || SECRET_KEY.test(key);
  if (Array.isArray(value)) return value.map(item => maskSecrets(item, { all: hideHere }));
  if (value && typeof value === 'object' && typeof value.toJSON !== 'function') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, maskSecrets(item, { all: hideHere, key: name })]));
  if (hideHere && value !== null && value !== '' && typeof value !== 'boolean') return HIDDEN;
  if (typeof value === 'string' && SECRET_VALUE.test(value)) return HIDDEN;
  return value;
}
/** Keeps large config files readable: big branches are replaced by their size. */
function shrink(value) {
  if (JSON.stringify(value).length <= MAX_CONFIG_OUTPUT || !value || typeof value !== 'object') return { content: value, truncated: false };
  const content = {};
  for (const [name, item] of Object.entries(value)) {
    const size = JSON.stringify(item)?.length ?? 0;
    content[name] = size > 2000 ? `«${size.toLocaleString('vi-VN')} ký tự, đã lược bớt»` : item;
  }
  return { content, truncated: true };
}

function summarizeMeta(meta) {
  const { summary, capabilities, config, source, ...rest } = publicMeta(meta);
  return { ...rest, intervalMs: config?.intervalMs };
}
function compactSummary(summary = {}) {
  return Object.fromEntries(Object.entries(summary).map(([metric, item]) => [metric, item.unavailable
    ? { unit: item.unit, unavailable: item.unavailable }
    : { unit: item.unit, min: round(item.min), mean: round(item.mean), median: round(item.median), p95: round(item.p95), max: round(item.max), validCount: item.validCount, coverage: round(item.coverage) }]));
}

export function compareSummaries(a, b) {
  const metrics = {}, onlyA = [], onlyB = [];
  const usable = item => item && !item.unavailable && Number.isFinite(item.mean);
  for (const metric of new Set([...Object.keys(a.summary || {}), ...Object.keys(b.summary || {})])) {
    const left = a.summary?.[metric], right = b.summary?.[metric];
    if (!usable(left) || !usable(right)) { if (usable(left)) onlyA.push(metric); else if (usable(right)) onlyB.push(metric); continue; }
    const diff = key => {
      const from = left[key], to = right[key];
      if (!Number.isFinite(from) || !Number.isFinite(to)) return { a: round(from), b: round(to) };
      return { a: round(from), b: round(to), delta: round(to - from), deltaPercent: from === 0 ? null : round((to - from) / Math.abs(from) * 100) };
    };
    metrics[metric] = { unit: left.unit, mean: diff('mean'), p95: diff('p95'), max: diff('max') };
  }
  const warnings = [];
  if (a.platform !== b.platform) warnings.push('Hai phiên khác nền tảng: chỉ so các metric cùng key, định nghĩa metric có thể khác nhau.');
  if (a.bundleId !== b.bundleId) warnings.push('Hai phiên đo hai app khác nhau.');
  return { sessionA: summarizeMeta(a), sessionB: summarizeMeta(b), metrics, onlyInA: onlyA, onlyInB: onlyB, warnings };
}

/** Tool handlers and resources, built on the same services the HTTP API uses. */
export function createTools({ actions, jobs, perf, getSettings, appVersion = '' } = {}) {
  const androidDevices = async () => {
    const status = await actions.status();
    if (!status.tools.adb) fail('Chưa tìm thấy ADB. Cấu hình Android SDK trong Cài đặt.');
    return status.devices.map(item => ({ id: item.serial, model: item.model, state: item.state, ready: item.state === 'device' }));
  };
  const adapterFor = platform => {
    if (typeof platform !== 'string' || !Object.hasOwn(perf.adapters, platform)) throw perfError('INVALID_INPUT', `Nền tảng không hợp lệ. Dùng một trong: ${Object.keys(perf.adapters).join(', ')}.`);
    return perf.adapters[platform];
  };
  const perfDevice = async (platform, device) => {
    const adapter = adapterFor(platform);
    if (device) return pickDevice(device, []);
    const list = (await adapter.listDevices()).map(item => ({ id: item.id, model: item.model || item.name, state: item.state, ready: item.state === 'ready' }));
    return pickDevice(undefined, list, { label: `thiết bị ${adapter.label || platform}` });
  };
  const finishedSession = async id => {
    if (!validSessionId(id)) throw perfError('INVALID_SESSION', 'Mã phiên đo không hợp lệ.');
    if (perf.sessions.isRecording(id)) throw perfError('SESSION_RUNNING', 'Phiên này đang ghi. Dùng perf_live để xem số liệu trực tiếp, hoặc perf_stop rồi gọi lại.');
    return perf.storage.read(id);
  };
  const sessionReport = ({ meta, samples, events }) => ({
    session: summarizeMeta(meta),
    summary: compactSummary(meta.summary),
    insights: sessionInsights({ samples, durationMs: meta.durationMs || 0, events }).map(item => ({ metric: item.metric, kind: item.kind, text: item.text })),
    markers: events.filter(event => event.type === 'marker').map(event => ({ elapsedMs: event.elapsedMs, label: event.label }))
  });
  const setDebug = async ({ device, packageName, enabled }) => {
    const serial = pickDevice(device, device ? [] : await androidDevices(), { label: 'thiết bị Android' });
    const job = await actions.setDebug({ serial, packageName, enabled, origin: 'mcp' });
    const done = await jobs.completion(job.id);
    if (done.status !== 'success') fail(`${done.output.trim().split(/\r?\n/).slice(-5).join('\n') || 'DebugView chưa được cập nhật.'}\njob_id: ${job.id}`);
    return { job_id: job.id, device: serial, package: enabled ? packageName : '.none.', confirmed: true };
  };
  const tail = (text, lines) => { const all = text.split(/\r?\n/); if (all.at(-1) === '') all.pop(); return { log: all.slice(-lines).join('\n'), truncated: all.length > lines, totalLines: all.length }; };
  const jobSummary = job => ({ id: job.id, type: job.type, title: job.title, status: job.status, origin: job.origin || 'ui', createdAt: job.createdAt, finishedAt: job.finishedAt || null });

  const handlers = {
    async devkit_status() {
      const status = await actions.status();
      const running = jobs.running();
      const live = perf.sessions.snapshot();
      return {
        devkit: appVersion, platform: status.platform,
        tools: { adb: status.tools.adb || null, firebase: status.tools.firebase || null, sdkRoot: status.tools.sdkRoot || null },
        androidDevices: status.devices.map(item => ({ serial: item.serial, state: item.state, model: item.model })),
        adbError: status.adbError || undefined,
        runningJob: running ? jobSummary(running) : null,
        perfRecording: live.active ? { id: live.session.id, platform: live.session.platform, bundleId: live.session.bundleId, origin: live.session.origin || 'ui', elapsedMs: live.session.elapsedMs } : null,
        defaultAppId: getSettings().appId
      };
    },
    async debugview_get({ device }) {
      const serial = pickDevice(device, device ? [] : await androidDevices(), { label: 'thiết bị Android' });
      const { packageName } = await actions.debugState(serial);
      return { device: serial, package: packageName || '.none.', enabled: !!packageName && packageName !== '.none.' };
    },
    debugview_set: ({ package: packageName, device }) => setDebug({ device, packageName, enabled: true }),
    debugview_clear: ({ device }) => setDebug({ device, enabled: false }),
    async symbols_upload({ zip_path: file, app_id: appId = getSettings().appId }) {
      if (!path.isAbsolute(file)) fail('zip_path phải là đường dẫn tuyệt đối.');
      if (!/\.zip$/i.test(file)) fail('Chỉ nhận file .zip.');
      let info;
      try { info = await stat(file); } catch { fail(`Không tìm thấy file: ${file}`); }
      if (!info.isFile()) fail('zip_path phải là file, không phải thư mục.');
      if (info.size > MAX_ZIP) fail('File vượt quá giới hạn 1 GB.');
      if (!validAppId(appId)) fail('Firebase App ID Android không hợp lệ.');
      await validateZip(file);
      const job = await actions.uploadSymbols({ appId, file, ownsFile: false, origin: 'mcp' });
      return { job_id: job.id, status: job.status, appId, file: path.basename(file), next: 'Gọi job_get với job_id này sau vài giây để xem kết quả.' };
    },
    async jobs_list({ limit = 20 }) { return { jobs: jobs.list.slice(0, limit).map(jobSummary), total: jobs.list.length }; },
    async job_get({ job_id: id, tail_lines: lines = 100 }) {
      const job = jobs.get(id); if (!job) fail('Không tìm thấy job.');
      return { ...jobSummary(job), command: job.command, ...tail(job.output || '', lines) };
    },
    async perf_list_apps({ platform, device }) {
      const serial = await perfDevice(platform, device);
      const apps = await adapterFor(platform).listApps(serial);
      return { device: serial, apps: apps.map(app => ({ bundleId: app.bundleId, name: app.name, version: app.version })) };
    },
    async perf_start({ platform, bundle, device, note = '' }) {
      const adapter = adapterFor(platform);
      if (!validBundleId(bundle)) throw perfError('INVALID_INPUT', 'Bundle ID / package không hợp lệ. Ví dụ: com.company.game');
      if (perf.sessions.busy) throw perfError('SESSION_RUNNING', 'Một phiên đo đang chạy. Dừng phiên hiện tại trước khi bắt đầu phiên mới.');
      const serial = await perfDevice(platform, device);
      // Same order as the UI: check the device first so failures come with their how-to.
      const check = await adapter.checkDevice(serial);
      if (!check.ready) {
        const failing = (check.conditions || []).filter(item => item.status === 'fail');
        const first = failing[0] || {};
        throw perfError(check.code || first.code || 'SERVICE_UNAVAILABLE', check.message || first.message || 'Thiết bị chưa sẵn sàng để đo.', { help: failing.map(item => [`${item.label}: ${item.message}`, item.help?.summary, ...(item.help?.commands || []).map(command => `  ${command}`)].filter(Boolean).join('\n')).join('\n') });
      }
      const started = await perf.sessions.start({ platform, deviceId: serial, bundleId: bundle, note, origin: 'mcp' });
      return { session: summarizeMeta(started.session), metrics: Object.keys(started.metrics || {}), next: 'Dùng perf_live để xem số liệu, perf_marker để đánh dấu, perf_stop để kết thúc.' };
    },
    async perf_marker({ label }) {
      const event = perf.sessions.marker(label);
      return { elapsedMs: event.elapsedMs, label: event.label };
    },
    async perf_stop() {
      if (!perf.sessions.busy) throw perfError('NO_SESSION', 'Không có phiên đo đang ghi.');
      const ended = await perf.sessions.stop();
      return { session: summarizeMeta(ended), summary: compactSummary(ended.summary) };
    },
    async perf_live() {
      const live = perf.sessions.snapshot();
      if (!live.active) return { active: false, lastEnded: live.lastEnded ? summarizeMeta(live.lastEnded) : null };
      const since = live.session.elapsedMs - LIVE_WINDOW_MS;
      const metrics = {};
      for (const [metric, state] of Object.entries(live.metrics)) {
        const recent = live.samples.filter(sample => sample.metric === metric && sample.elapsedMs >= since && Number.isFinite(sample.value));
        metrics[metric] = { unit: state.unit, latest: round(state.last), avg10s: recent.length ? round(recent.reduce((sum, sample) => sum + sample.value, 0) / recent.length) : null, max: round(state.max), stale: state.stale };
      }
      return {
        active: true, session: { id: live.session.id, platform: live.session.platform, bundleId: live.session.bundleId, origin: live.session.origin || 'ui', state: live.session.state, elapsedMs: live.session.elapsedMs },
        metrics,
        markers: live.events.filter(event => event.type === 'marker').map(event => ({ elapsedMs: event.elapsedMs, label: event.label })),
        error: live.error
      };
    },
    async perf_sessions({ limit = 20 }) {
      const list = await perf.storage.list();
      return { sessions: list.slice(0, limit).map(summarizeMeta), total: list.length };
    },
    async perf_summary({ session_id: id }) { return sessionReport(await finishedSession(id)); },
    async perf_compare({ session_a: a, session_b: b }) {
      const [left, right] = [await finishedSession(a), await finishedSession(b)];
      return compareSummaries(left.meta, right.meta);
    },
    async config_read({ id }) {
      const file = await readConfigFile(id);
      if (!file.exists) return { id, path: file.path, exists: false };
      let parsed;
      try { parsed = file.format === 'toml' ? parseTOML(file.content).value : JSON.parse(file.content); }
      catch { return { id, path: file.path, exists: true, error: 'File không đúng định dạng, không hiển thị để tránh lộ bí mật.' }; }
      const masked = JSON.parse(JSON.stringify(maskSecrets(parsed, { all: id === 'codex-auth' })));
      return { id, path: file.path, format: file.format, ...shrink(masked) };
    }
  };

  const resources = {
    async list() {
      const sessions = (await perf.storage.list()).filter(meta => !perf.sessions.isRecording(meta.id)).slice(0, 20);
      return [
        ...sessions.map(meta => ({ uri: `devkit://perf/session/${meta.id}`, name: `perf-${meta.id}`, title: `Phiên đo ${meta.bundleId} · ${meta.startedAt}`, mimeType: 'application/json' })),
        ...jobs.list.slice(0, 20).map(job => ({ uri: `devkit://jobs/${job.id}/log`, name: `job-${job.id}`, title: `Log: ${job.title} · ${job.createdAt}`, mimeType: 'text/plain' }))
      ];
    },
    async read(uri) {
      let match = /^devkit:\/\/perf\/session\/([0-9a-f-]{36})$/.exec(uri);
      if (match) return { mimeType: 'application/json', text: JSON.stringify(sessionReport(await finishedSession(match[1])), null, 2) };
      match = /^devkit:\/\/jobs\/([^/]{1,64})\/log$/.exec(uri);
      if (match) { const job = jobs.get(match[1]); if (!job) fail('Không tìm thấy job.'); return { mimeType: 'text/plain', text: job.output || '' }; }
      fail('Resource không tồn tại.');
    }
  };
  return { handlers, resources };
}
