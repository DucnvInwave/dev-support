import { randomUUID, createHash } from 'node:crypto';
import { normalizeSample, summarizeSession, metricCadence, PERF_SCHEMA_VERSION, MARKER_PRESETS, MAX_MARKER_LENGTH, LOG_LEVELS } from '../../public/perf-tools.js';
import { perfError } from './errors.mjs';

const LIVE_WINDOW_MS = 300000;
const STALE_CYCLES = 3;
const LOG_LIVE = 2000, LOG_TAIL = 2000, LOG_PAGE = 500, LOG_MESSAGE = 4000;
export const PERF_DEFAULTS = { intervalMs: 1000, reconnectTimeoutMs: 30000 };
export const deviceKey = (platform, id) => createHash('sha256').update(`${platform}:${id}`).digest('hex').slice(0, 16);

/**
 * One recording at a time. Adapters only produce raw samples/events; this module owns
 * sequence numbers, timing, gaps, PID identity, persistence and the summary.
 */
export function createPerfSessions({ storage, adapters, getConfig = () => PERF_DEFAULTS, clock = { mono: () => performance.now(), now: () => Date.now() }, timers = { setInterval, clearInterval }, flushMs = 1000, watchMs = 500, pidCheckMs = 5000, stopTimeoutMs = 4000, logDrainMs = 2500, maxLogs = 100000, appVersion = '' }) {
  let active = null, starting = false, lastEnded = null;

  const iso = () => new Date(clock.now()).toISOString();
  const elapsed = () => Math.max(0, Math.round(clock.mono() - active.startMono));

  function addEvent(type, data = {}) {
    if (!active) return null;
    const event = { id: ++active.eventSeq, elapsedMs: elapsed(), timestamp: iso(), type, ...data };
    active.events.push(event); active.pendingEvents.push(event);
    return event;
  }

  function onSample(raw) {
    if (!active || active.ending) return;
    const sample = normalizeSample(raw);
    const metric = typeof raw?.metric === 'string' ? raw.metric.slice(0, 64) : 'unknown';
    if (!sample) {
      // Never replace a broken reading with zero; record it (rate limited) and move on.
      const at = clock.mono();
      if (!(at - (active.invalidAt.get(metric) ?? -Infinity) < 10000)) { active.invalidAt.set(metric, at); addEvent('sample.invalid', { metric, reason: 'PROTOCOL_ERROR' }); }
      return;
    }
    if (sample.pid !== null && sample.pid !== active.meta.pid) { void checkProcess(); return; }
    const entry = { seq: ++active.seq, elapsedMs: elapsed(), timestamp: iso(), ...sample };
    const state = active.metrics.get(sample.metric) || { count: 0, sum: 0, max: -Infinity, stale: false };
    if (state.stale) { state.stale = false; addEvent('stream.resume', { metric: sample.metric }); }
    Object.assign(state, { count: state.count + 1, sum: state.sum + sample.value, max: Math.max(state.max, sample.value), last: entry, lastMono: clock.mono(), unit: sample.unit, scope: sample.scope, source: sample.source, label: sample.label });
    active.metrics.set(sample.metric, state);
    active.buffer.push(entry); active.pendingSamples.push(entry);
    while (active.buffer.length && entry.elapsedMs - active.buffer[0].elapsedMs > LIVE_WINDOW_MS) active.buffer.shift();
    if (![...active.metrics.values()].some(item => item.stale)) { active.state = 'recording'; active.degradedSince = null; }
  }

  function onEvent(event = {}) {
    if (!active || active.ending) return;
    if (event.type === 'device.disconnected') { active.disconnected = true; addEvent('device.disconnected', { reason: 'DEVICE_DISCONNECTED' }); }
    else if (event.type === 'device.connected') { active.disconnected = false; addEvent('device.connected'); }
    else if (event.type === 'process.exited') void checkProcess();
    else if (event.type === 'surface.layer' && typeof event.label === 'string') addEvent('surface.layer', { label: event.label.slice(0, 80), ad: event.ad === true });
    else if (event.type === 'battery.charging' && typeof event.charging === 'boolean') addEvent('battery.charging', { charging: event.charging });
    else if (event.type === 'stream.error') addEvent('stream.error', { metric: event.metric, reason: event.code || 'SERVICE_UNAVAILABLE', message: String(event.message || '').slice(0, 300) });
  }

  // ---- Device logs (optional; a failing log stream never ends the recording) ----
  function onLog(session, raw) {
    const logs = session.logs;
    if (logs.closed || typeof raw?.message !== 'string' || !Number.isFinite(raw.at)) return;
    // Place the entry by when it was written, not when it arrived over the cable.
    // One fixed origin per session, so lines keep the order the phone gave them.
    const at = raw.at - session.startWall;
    if (at < -1000) return; // written before this recording
    const entry = { id: ++logs.seq, elapsedMs: Math.max(0, Math.round(at)), timestamp: new Date(raw.at).toISOString(), level: LOG_LEVELS.includes(raw.level) ? raw.level : 'I', tag: String(raw.tag || '').slice(0, 100), pid: raw.pid ?? null, tid: raw.tid ?? null, message: raw.message.slice(0, LOG_MESSAGE) };
    if (raw.system) entry.system = true;
    if (entry.level === 'E' || entry.level === 'F') logs.errors++;
    logs.live.push(entry);
    if (logs.live.length > LOG_LIVE + 500) logs.live.splice(0, logs.live.length - LOG_LIVE);
    if (logs.saved < maxLogs) { logs.pending.push(entry); logs.saved++; return; }
    // Over the limit: keep only the newest lines, because a crash is at the end.
    if (!logs.limited) { logs.limited = true; if (active === session) addEvent('log.limit', { count: maxLogs }); }
    logs.tail.push(entry);
    if (logs.tail.length > LOG_TAIL * 2) logs.dropped += logs.tail.splice(0, logs.tail.length - LOG_TAIL).length;
  }

  function startLogs(session) {
    const { deviceId, bundleId, pid } = session.meta;
    const failed = error => { if (active === session && !session.ending) addEvent('log.error', { reason: error.code || 'SERVICE_UNAVAILABLE', message: String(error.message || '').slice(0, 300) }); };
    try {
      session.logs.handle = session.adapter.startLogs({ deviceId, bundleId, pid }, {
        onLog: raw => onLog(session, raw), onError: failed,
        onResume: () => { if (active === session && !session.ending) addEvent('log.resume'); }
      });
    } catch (error) { failed(error); }
  }

  const within = (work, ms) => Promise.race([Promise.resolve().then(work).catch(() => {}), new Promise(resolve => setTimeout(resolve, ms).unref?.())]);

  /** The crash report is written after the process is gone: wait a moment for it. */
  function drainLogs(session) {
    return new Promise(resolve => { const timer = setTimeout(resolve, logDrainMs); session.skipDrain = () => { clearTimeout(timer); resolve(); }; if (session.stopNow) session.skipDrain(); });
  }

  async function closeLogs(session) {
    const logs = session.logs;
    if (!logs) return;
    await within(() => logs.handle?.stop(), stopTimeoutMs);
    logs.closed = true;
    if (logs.tail.length > LOG_TAIL) logs.dropped += logs.tail.splice(0, logs.tail.length - LOG_TAIL).length;
    logs.pending.push(...logs.tail.splice(0));
  }

  function watch() {
    if (!active || active.ending) return;
    const now = clock.mono();
    for (const metric of active.expected) {
      const state = active.metrics.get(metric) || { count: 0, sum: 0, max: -Infinity, stale: false };
      const since = state.lastMono ?? active.startMono;
      if (!state.stale && now - since > STALE_CYCLES * metricCadence(metric, active.meta.config.intervalMs)) {
        state.stale = true; active.metrics.set(metric, state);
        addEvent('stream.gap', { metric, reason: active.disconnected ? 'DEVICE_DISCONNECTED' : 'STREAM_STALLED' });
      }
    }
    const staleCount = active.expected.filter(metric => active.metrics.get(metric)?.stale).length;
    if (staleCount) { active.state = 'degraded'; active.degradedSince ??= now; } else { active.state = 'recording'; active.degradedSince = null; }
    // Every stream silent for longer than the reconnect window: the device is gone.
    if (active.expected.length && staleCount === active.expected.length && now - active.degradedSince > active.meta.config.reconnectTimeoutMs) void end('interrupted', 'RECONNECT_TIMEOUT');
  }

  async function checkProcess() {
    if (!active || active.ending || active.checking) return;
    const session = active; session.checking = true;
    try {
      const proc = await session.adapter.resolveProcess(session.meta.deviceId, session.meta.bundleId);
      if (active !== session || session.ending) return;
      if (proc.pid !== session.meta.pid) { addEvent('process.changed', { reason: 'PID_CHANGED', pid: session.meta.pid, newPid: proc.pid }); await end('completed', 'PID_CHANGED'); }
    } catch (error) {
      if (active !== session || session.ending) return;
      if (error.code === 'APP_NOT_RUNNING') { addEvent('process.exited', { reason: 'APP_EXITED', pid: session.meta.pid }); await end('completed', 'APP_EXITED'); }
      // Other failures (device gone, tunnel lost) are handled by the gap watchdog.
    } finally { session.checking = false; }
  }

  async function flush(session = active) {
    if (!session || session.storageFailed) return;
    const samples = session.pendingSamples.splice(0), events = session.pendingEvents.splice(0);
    const logs = session.logs?.pending.splice(0) || [];
    if (!samples.length && !events.length && !logs.length) return;
    try {
      await storage.append(session.meta.id, samples, events);
      if (logs.length) await storage.appendLogs(session.meta.id, logs);
      session.meta.lastFlushAt = iso(); session.meta.sampleCount = session.seq;
    } catch (error) {
      session.storageFailed = true;
      session.meta.error = { code: 'STORAGE_FAILED', message: `Không ghi được dữ liệu phiên xuống đĩa (${error.code || error.message}). ${samples.length} mẫu và ${events.length} sự kiện gần nhất chưa được lưu.` };
      if (session === active) void end('failed', 'STORAGE_FAILED');
    }
  }

  async function end(status, reason) {
    if (!active) return lastEnded;
    const session = active;
    if (session.ending) return session.ending;
    session.ending = (async () => {
      for (const timer of session.timers) timers.clearInterval(timer);
      addEvent('session.end', { reason });
      const endedAt = iso(), durationMs = elapsed();
      const drained = session.logs && ['APP_EXITED', 'PID_CHANGED'].includes(reason) ? drainLogs(session) : null;
      await within(() => session.handle?.stop(), stopTimeoutMs);
      await drained;
      await closeLogs(session);
      await flush(session);
      const meta = session.meta;
      Object.assign(meta, { status: session.storageFailed ? 'failed' : status, endReason: session.storageFailed ? 'STORAGE_FAILED' : reason, endedAt, durationMs, sampleCount: session.seq, eventCount: session.eventSeq });
      if (session.logs) meta.logs = { count: session.logs.seq - session.logs.dropped, errors: session.logs.errors, dropped: session.logs.dropped };
      try {
        const { samples } = session.storageFailed ? { samples: session.buffer } : await storage.read(meta.id);
        meta.summary = summarizeSession({ samples, durationMs: meta.durationMs, cadenceMs: meta.config.intervalMs, capabilities: meta.capabilities });
        if (!session.storageFailed) await storage.writeMeta(meta);
      } catch (error) { meta.error ||= { code: 'STORAGE_FAILED', message: `Không lưu được kết quả phiên: ${error.message}` }; }
      lastEnded = { ...meta };
      if (active === session) active = null;
      return lastEnded;
    })();
    return session.ending;
  }

  return {
    get busy() { return !!active || starting; },
    async start({ platform, deviceId, bundleId, note = '', origin = 'ui', logs = false }) {
      if (active || starting) throw perfError('SESSION_RUNNING', 'Một phiên đo đang chạy. Dừng phiên hiện tại trước khi bắt đầu phiên mới.');
      const adapter = adapters[platform];
      if (!adapter) throw perfError('INVALID_INPUT', 'Nền tảng không được hỗ trợ.');
      if (typeof note !== 'string' || note.length > 500) throw perfError('INVALID_INPUT', 'Ghi chú kịch bản tối đa 500 ký tự.');
      starting = true;
      try {
        const config = { ...PERF_DEFAULTS, ...getConfig() };
        const check = await adapter.checkDevice(deviceId);
        if (!check.ready) throw perfError(check.code || 'SERVICE_UNAVAILABLE', check.message || 'Thiết bị chưa sẵn sàng để đo.');
        const proc = await adapter.resolveProcess(deviceId, bundleId);
        const id = randomUUID();
        const meta = {
          id, schemaVersion: PERF_SCHEMA_VERSION, platform, deviceId, deviceKey: deviceKey(platform, deviceId),
          deviceModel: check.device?.model || '', deviceName: check.device?.name || '', osVersion: check.device?.osVersion || '',
          bundleId, appName: proc.name || '', appVersion: proc.version || '', buildNumber: proc.build || '', pid: proc.pid,
          startedAt: iso(), endedAt: null, status: 'recording', endReason: null, note: note.trim(), origin: origin === 'mcp' ? 'mcp' : 'ui',
          config: { intervalMs: config.intervalMs, reconnectTimeoutMs: config.reconnectTimeoutMs },
          capabilities: check.capabilities || {}, source: { adapter: adapter.id, tool: check.toolVersion || '', devkit: appVersion }, sampleCount: 0
        };
        // Device identifiers stay on this machine's session folder only; exports strip them.
        await storage.create(meta);
        const session = active = { meta, adapter, startMono: clock.mono(), startWall: clock.now(), seq: 0, eventSeq: 0, buffer: [], events: [], pendingSamples: [], pendingEvents: [], metrics: new Map(), invalidAt: new Map(), state: 'recording', degradedSince: null, timers: [], expected: [] };
        if (logs === true && adapter.startLogs) {
          session.logs = { seq: 0, saved: 0, errors: 0, dropped: 0, live: [], pending: [], tail: [], limited: false, closed: false, handle: null };
          startLogs(session);
        }
        try {
          session.handle = await adapter.startStreams({ deviceId, bundleId, pid: proc.pid, intervalMs: config.intervalMs, capabilities: meta.capabilities }, { onSample, onEvent });
        } catch (error) {
          await closeLogs(session);
          active = null; meta.status = 'failed'; meta.endReason = error.code || 'SERVICE_UNAVAILABLE'; meta.endedAt = iso();
          await storage.writeMeta(meta).catch(() => {});
          throw error;
        }
        session.expected = (session.handle.metrics || []).slice();
        session.timers.push(timers.setInterval(() => void flush(), flushMs), timers.setInterval(watch, watchMs), timers.setInterval(() => void checkProcess(), pidCheckMs));
        addEvent('session.start', { pid: proc.pid });
        return this.snapshot();
      } finally { starting = false; }
    },
    stop(reason = 'USER_STOP') { if (active) { active.stopNow = true; active.skipDrain?.(); } return active ? end('completed', reason) : Promise.resolve(lastEnded); },
    marker(label) {
      if (!active || active.ending) throw perfError('NO_SESSION', 'Không có phiên đo đang ghi để thêm marker.');
      if (typeof label !== 'string' || !label.trim() || label.trim().length > MAX_MARKER_LENGTH || /[\u0000-\u001f\u007f]/.test(label)) throw perfError('INVALID_INPUT', `Marker cần 1–${MAX_MARKER_LENGTH} ký tự, không chứa ký tự điều khiển.`);
      const text = label.trim();
      return addEvent('marker', { label: text, preset: MARKER_PRESETS.includes(text) });
    },
    isRecording(id) { return active?.meta.id === id; },
    /** Logs are included only when the caller asks with afterLog (the UI does; MCP does not). */
    snapshot(afterSeq = 0, afterEvent = 0, afterLog = null) {
      if (!active) return { active: false, lastEnded: lastEnded && publicMeta(lastEnded) };
      const metrics = {};
      for (const metric of new Set([...active.expected, ...active.metrics.keys()])) {
        const state = active.metrics.get(metric);
        metrics[metric] = state?.count ? { stale: !!state.stale, last: state.last.value, lastElapsedMs: state.last.elapsedMs, mean: state.sum / state.count, max: state.max, count: state.count, unit: state.unit, scope: state.scope, source: state.source, label: state.label, quality: state.last.quality } : { stale: !!state?.stale, count: 0, last: null };
      }
      return {
        active: true,
        session: { ...publicMeta(active.meta), state: active.ending ? 'finalizing' : active.state, elapsedMs: elapsed() },
        metrics,
        samples: active.buffer.filter(sample => sample.seq > afterSeq),
        events: active.events.filter(event => event.id > afterEvent).slice(-500),
        ...(active.logs && afterLog !== null ? { logs: { count: active.logs.seq, errors: active.logs.errors, items: active.logs.live.filter(item => item.id > afterLog).slice(-LOG_PAGE) } } : {}),
        error: active.meta.error || null
      };
    },
    // Test hooks
    _tick: () => watch(), _flush: () => flush(), _checkProcess: () => checkProcess()
  };
}

/** Metadata safe to send to the UI and to exports: no raw UDID/serial. */
export function publicMeta(meta) {
  const { deviceId, ...rest } = meta;
  return rest;
}
