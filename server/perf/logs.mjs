// Device logs for a recording: Android logcat and iOS os_trace (pymobiledevice3 syslog).
// Log streams are optional and separate from the metric streams: when they fail, the recording goes on.

const RESTART_DELAYS = [2000, 4000, 8000, 10000];

// ---- Android logcat ---------------------------------------------------------

const LOGCAT_LINE = /^\s*(\d+\.\d+)\s+(\d+)\s+(\d+)\s+([VDIWEF])\s+(.*?)\s*:(?: (.*))?$/;

/** One line of `logcat -v threadtime -v epoch`; null for banners and anything else. */
export function parseLogcatLine(line) {
  const match = LOGCAT_LINE.exec(String(line).replace(/\r$/, ''));
  if (!match) return null;
  return { epochMs: Math.round(Number(match[1]) * 1000), pid: Number(match[2]), tid: Number(match[3]), level: match[4], tag: match[5], message: match[6] || '' };
}

// System processes that report on the app from outside: ANR, low-memory kills, process death.
const SYSTEM_TAGS = new Set(['ActivityManager', 'ActivityTaskManager', 'WindowManager', 'lowmemorykiller', 'lmkd', 'Zygote', 'InputDispatcher']);
const PID_TAGS = new Set(['Zygote', 'lowmemorykiller', 'lmkd']);
const ANR_FOLLOW_MS = 1000, ANR_FOLLOW_LINES = 60, TOMBSTONE_HEAD_LINES = 40;

/**
 * Keep the app's own lines plus system lines about it. A native crash is written by another process
 * (tag DEBUG), whose first lines do not name the app: hold them until the "pid: N" line decides.
 */
export function createLogcatFilter({ bundleId, pid }) {
  const name = new RegExp(`(?<![\\w.])${bundleId.replace(/[.\\]/g, '\\$&')}(?!\\.?\\w)`);
  const pidPattern = new RegExp(`\\b${pid}\\b`);
  const dumps = new Map();
  let anr = null;
  return entry => {
    if (entry.pid === pid) return [entry];
    const system = { ...entry, system: true };
    if (entry.tag === 'DEBUG') {
      if (entry.message.startsWith('*** ***')) dumps.delete(entry.pid);
      const dump = dumps.get(entry.pid) || { held: [], keep: null };
      dumps.set(entry.pid, dump);
      if (dumps.size > 20) dumps.delete(dumps.keys().next().value);
      if (dump.keep !== null) return dump.keep ? [system] : [];
      dump.held.push(system);
      const head = /\bpid: (\d+), tid: /.exec(entry.message);
      if (head) { dump.keep = Number(head[1]) === pid; const held = dump.held; dump.held = []; return dump.keep ? held : []; }
      if (dump.held.length > TOMBSTONE_HEAD_LINES) dump.held.shift();
      return [];
    }
    if (!SYSTEM_TAGS.has(entry.tag)) return [];
    if (name.test(entry.message) || (PID_TAGS.has(entry.tag) && pidPattern.test(entry.message))) {
      if (/^ANR in /.test(entry.message)) anr = { pid: entry.pid, tid: entry.tid, tag: entry.tag, until: entry.epochMs + ANR_FOLLOW_MS, left: ANR_FOLLOW_LINES };
      return [system];
    }
    if (anr && entry.pid === anr.pid && entry.tid === anr.tid && entry.tag === anr.tag && entry.epochMs <= anr.until && anr.left-- > 0) return [system];
    return [];
  };
}

/** After a reconnect logcat replays from the last timestamp: drop lines already delivered. */
export function createResumeGuard() {
  let last = 0, seen = new Map(), replay = null;
  return {
    get last() { return last; },
    /** Call before reopening the stream. */
    resume() { replay = new Map(seen); },
    accept(epochMs, line) {
      if (replay && epochMs <= last) {
        if (epochMs < last) return false;
        const count = replay.get(line) || 0;
        if (count) { replay.set(line, count - 1); return false; }
      }
      if (epochMs > last) { last = epochMs; seen = new Map(); replay = null; }
      if (epochMs === last) seen.set(line, (seen.get(line) || 0) + 1);
      return true;
    }
  };
}

// ---- iOS --------------------------------------------------------------------

const IOS_LEVELS = { NOTICE: 'I', INFO: 'I', USER_ACTION: 'I', DEBUG: 'D', ERROR: 'E', FAULT: 'F' };
const baseName = value => String(value || '').split('/').pop();

/** One NDJSON line of `pymobiledevice3 syslog live --format json`; null when it is not a log entry. */
export function parseSyslogLine(line, pid) {
  let raw;
  try { raw = JSON.parse(line); } catch { return null; }
  if (!raw || raw.pid !== pid || typeof raw.message !== 'string') return null;
  // The timestamp has no zone: pymobiledevice3 prints it in this computer's local time.
  const epochMs = Date.parse(raw.timestamp);
  if (!Number.isFinite(epochMs)) return null;
  return { epochMs, pid, tid: Number.isInteger(raw.thread_id) ? raw.thread_id : null, level: IOS_LEVELS[raw.level] || 'I', tag: raw.label?.category || raw.label?.subsystem || baseName(raw.image_name) || baseName(raw.filename), message: raw.message };
}

// ---- Stream runner ------------------------------------------------------------

/**
 * Run a line-based log command until stopped, reopening it when it ends.
 * open(): spawns the child. classify(stderr): { code, message, fatal }; fatal errors are not retried.
 */
export function followLog({ open, onLine, classify, onError, onResume, delays = RESTART_DELAYS }) {
  let stopped = false, child = null, timer = null, attempt = 0, failing = false;
  const report = error => { if (!failing) { failing = true; onError(error); } };
  const retry = () => { timer = setTimeout(() => void start(), delays[Math.min(attempt++, delays.length - 1)]); timer.unref?.(); };
  async function start() {
    let current;
    try { current = await open(); }
    catch (error) { if (!stopped) { report({ code: error.code || 'SERVICE_UNAVAILABLE', message: error.message }); retry(); } return; }
    if (stopped) { current.kill(); return; }
    child = current;
    let buffer = '', stderr = '';
    current.stdout.setEncoding('utf8').on('data', text => {
      if (stopped) return;
      buffer += text;
      const lines = buffer.split('\n'); buffer = lines.pop();
      if (buffer.length > 1000000) buffer = '';
      for (const line of lines) {
        if (onLine(line) === false) continue;
        attempt = 0;
        if (failing) { failing = false; onResume(); }
      }
    });
    current.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-20000); });
    current.on('error', error => { stderr += `\n${error.message}`; });
    current.on('close', () => {
      if (child === current) child = null;
      if (stopped) return;
      const error = classify(stderr);
      report(error);
      if (!error.fatal) retry();
    });
  }
  void start();
  return {
    async stop() {
      stopped = true; clearTimeout(timer);
      const current = child;
      if (!current) return;
      const closed = new Promise(resolve => current.once('close', resolve));
      current.kill();
      await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 3000).unref?.())]);
    }
  };
}
