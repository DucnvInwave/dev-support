import path from 'node:path';
import { createPerfStorage, validSessionId } from './storage.mjs';
import { createPerfSessions, publicMeta, PERF_DEFAULTS } from './session.mjs';
import { createIosAdapter } from './ios-adapter.mjs';
import { createAndroidAdapter } from './android-adapter.mjs';
import { createMockAdapter } from './mock-adapter.mjs';
import { perfError, errorBody } from './errors.mjs';
import { validSerial } from '../tools.mjs';
import { sessionToCSV, sessionToJSON, safeFileName } from '../../public/perf-tools.js';

export const validBundleId = value => typeof value === 'string' && value.length <= 255 && /^[A-Za-z0-9_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+$/.test(value);
export const PERF_LIMITS = { intervalMs: [500, 10000], reconnectTimeoutMs: [5000, 120000] };

/** Merge user perf settings over defaults; out-of-range or missing values fall back to defaults. */
export function perfConfig(settings = {}) {
  const config = { ...PERF_DEFAULTS };
  for (const [key, [min, max]] of Object.entries(PERF_LIMITS)) {
    const value = settings.perf?.[key];
    if (Number.isInteger(value) && value >= min && value <= max) config[key] = value;
  }
  return config;
}

/** Adapters available in this process. The mock exists only when DEVKIT_PERF_MOCK is set. */
export function createAdapters({ getSettings, env = process.env }) {
  const adapters = { ios: createIosAdapter({ getSettings }), android: createAndroidAdapter({ getSettings }) };
  if (env.DEVKIT_PERF_MOCK) adapters.mock = createMockAdapter({ gaps: /gaps/.test(env.DEVKIT_PERF_MOCK) });
  return adapters;
}

export async function createPerfService({ dataDir, getSettings, env = process.env, appVersion = '' }) {
  const storage = createPerfStorage(path.join(dataDir, 'perf-sessions'));
  await storage.init();
  const adapters = createAdapters({ getSettings, env });
  const sessions = createPerfSessions({ storage, adapters, getConfig: () => perfConfig(getSettings()), appVersion });

  const adapterFor = platform => {
    if (typeof platform !== 'string' || !Object.hasOwn(adapters, platform)) throw perfError('INVALID_INPUT', 'Nền tảng không hợp lệ.');
    return adapters[platform];
  };
  const deviceParam = value => { if (!validSerial(value)) throw perfError('INVALID_INPUT', 'Thiết bị không hợp lệ.'); return value; };
  const bundleParam = value => { if (!validBundleId(value)) throw perfError('INVALID_INPUT', 'Bundle ID / package không hợp lệ. Ví dụ: com.company.game'); return value; };
  const sessionParam = value => { if (!validSessionId(value)) throw perfError('INVALID_SESSION', 'Mã phiên đo không hợp lệ.'); return value; };
  const shortId = id => id.length > 10 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id;

  async function devices() {
    const result = [];
    for (const adapter of Object.values(adapters)) {
      const entry = { platform: adapter.id, label: adapter.label, tools: null, devices: [], error: null };
      try {
        entry.tools = await adapter.tools();
        if (entry.tools.ready) entry.devices = (await adapter.listDevices()).map(device => ({ ...device, shortId: shortId(device.id) }));
      } catch (error) { entry.error = errorBody(error); }
      result.push(entry);
    }
    return result;
  }

  async function exportSession(id, format) {
    const data = await storage.read(sessionParam(id));
    const meta = publicMeta(data.meta);
    const name = `${safeFileName(meta.bundleId)}-${safeFileName(meta.startedAt?.replace(/[:.]/g, '-'))}`;
    if (format === 'csv') return { type: 'text/csv; charset=utf-8', name: `${name}.csv`, body: '\uFEFF' + sessionToCSV(data) };
    if (format === 'json') return { type: 'application/json; charset=utf-8', name: `${name}.json`, body: sessionToJSON({ meta, summary: meta.summary || {}, samples: data.samples, events: data.events }) };
    throw perfError('INVALID_INPUT', 'Định dạng xuất không hợp lệ.');
  }

  /** Handles /api/perf/*. Returns false when the route is not a perf route. */
  async function handle(req, res, url, { json, body }) {
    if (!url.pathname.startsWith('/api/perf/')) return false;
    const route = url.pathname.slice('/api/perf'.length), query = name => url.searchParams.get(name);
    const send = (code, data) => { json(res, code, data); return true; };
    try {
      if (req.method === 'GET' && route === '/devices') return send(200, { platforms: await devices(), recording: sessions.busy });
      if (req.method === 'GET' && route === '/check') return send(200, await adapterFor(query('platform')).checkDevice(deviceParam(query('device'))));
      if (req.method === 'GET' && route === '/apps') return send(200, { apps: await adapterFor(query('platform')).listApps(deviceParam(query('device'))) });
      if (req.method === 'GET' && route === '/resolve') return send(200, await adapterFor(query('platform')).resolveProcess(deviceParam(query('device')), bundleParam(query('bundle'))));
      if (req.method === 'POST' && route === '/start') {
        const input = await body(req);
        adapterFor(input.platform);
        return send(200, await sessions.start({ platform: input.platform, deviceId: deviceParam(input.device), bundleId: bundleParam(input.bundle), note: input.note ?? '' }));
      }
      if (req.method === 'POST' && route === '/stop') { const ended = await sessions.stop(); return send(200, { session: ended && publicMeta(ended) }); }
      if (req.method === 'POST' && route === '/marker') { const input = await body(req); return send(200, sessions.marker(input.label)); }
      if (req.method === 'GET' && route === '/live') {
        const after = Number(query('after')) || 0, afterEvent = Number(query('afterEvent')) || 0;
        return send(200, sessions.snapshot(Math.max(0, after), Math.max(0, afterEvent)));
      }
      if (req.method === 'GET' && route === '/sessions') return send(200, { sessions: (await storage.list()).map(meta => publicMeta(meta)) });
      if (req.method === 'GET' && route === '/session') {
        const data = await storage.read(sessionParam(query('id')));
        return send(200, { meta: publicMeta(data.meta), samples: data.samples, events: data.events });
      }
      if (req.method === 'DELETE' && route === '/session') {
        const id = sessionParam(query('id'));
        if (sessions.isRecording(id)) throw perfError('SESSION_RUNNING', 'Không thể xóa phiên đang ghi. Dừng phiên trước.');
        await storage.remove(id); return send(200, { ok: true });
      }
      if (req.method === 'GET' && route === '/export') {
        const file = await exportSession(query('id'), query('format'));
        res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${file.name}"` });
        res.end(file.body); return true;
      }
      return send(404, { error: 'API không tồn tại.' });
    } catch (error) {
      if (!error.code && !(error instanceof SyntaxError)) throw error;
      const status = ['SESSION_NOT_FOUND'].includes(error.code) ? 404 : ['SESSION_RUNNING'].includes(error.code) ? 409 : 400;
      return send(status, errorBody(error));
    }
  }

  return { handle, sessions, storage, adapters, stop: reason => sessions.stop(reason) };
}
