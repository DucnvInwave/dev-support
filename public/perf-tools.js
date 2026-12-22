// Pure helpers for the performance monitor. Shared by the Node backend (summary,
// export) and the browser UI (charts), so nothing here may touch the DOM or Node APIs.

export const PERF_SCHEMA_VERSION = 1;
export const MiB = 1048576;
export const MARKER_PRESETS = ['Start Gameplay', 'Load Scene', 'Show Ads', 'Return Home', 'Background'];
export const MAX_MARKER_LENGTH = 100;

// Metric keys stay platform specific: values with different definitions are never merged.
/** Android PowerManager thermal status 0..6. */
export const THERMAL_STATUS = ['Bình thường', 'Hơi ấm', 'Ấm', 'Nóng', 'Rất nóng', 'Khẩn cấp', 'Sắp tắt máy'];

export const METRIC_INFO = {
  'process.cpu': { label: 'CPU', short: 'CPU', scope: 'process', unit: 'percent', color: 'var(--perf-cpu)' },
  'process.memory.footprint': { label: 'Bộ nhớ (footprint)', short: 'RAM', scope: 'process', unit: 'bytes', color: 'var(--perf-memory)' },
  'process.memory.pss': { label: 'Bộ nhớ (PSS)', short: 'RAM', scope: 'process', unit: 'bytes', color: 'var(--perf-memory)' },
  'display.fps': { label: 'FPS màn hình (display)', short: 'FPS', scope: 'display', unit: 'frames/s', color: 'var(--perf-fps)' },
  'surface.fps': { label: 'FPS khung hình (surface)', short: 'FPS', scope: 'surface', unit: 'frames/s', color: 'var(--perf-fps)' },
  'gpu.utilization': { label: 'GPU (toàn máy)', short: 'GPU', scope: 'device', unit: 'percent', color: 'var(--perf-gpu)' },
  'device.battery.temperature': { label: 'Nhiệt độ pin', short: 'Nhiệt độ pin', scope: 'device', unit: '°C', color: 'var(--perf-temp)' },
  'device.battery.level': { label: 'Mức pin', short: 'Pin', scope: 'device', unit: 'percent', color: 'var(--perf-battery)' },
  'device.thermal.status': { label: 'Trạng thái nhiệt (Android)', short: 'Thermal', scope: 'device', unit: 'status', color: 'var(--perf-temp)' },
  'process.threads': { label: 'Số luồng (threads)', short: 'Threads', scope: 'process', unit: 'threads', color: 'var(--subtle)' }
};

const METRIC_KEY = /^[a-z][a-z0-9]*(?:\.[a-z0-9*]+)*$/;
const QUALITIES = new Set(['ok', 'degraded', 'estimated']);

/** Validate a sample coming from an adapter. Returns a clean copy or null; never fabricates values. */
export function normalizeSample(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { metric, scope, value, unit, source } = raw;
  if (typeof metric !== 'string' || !METRIC_KEY.test(metric) || metric.length > 64) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (typeof unit !== 'string' || !unit || unit.length > 32) return null;
  if (typeof scope !== 'string' || !/^[a-z]{1,16}$/.test(scope)) return null;
  if (typeof source !== 'string' || !source || source.length > 64) return null;
  const pid = raw.pid === undefined || raw.pid === null ? null : Number.isInteger(raw.pid) && raw.pid > 0 ? raw.pid : undefined;
  if (pid === undefined) return null;
  const quality = QUALITIES.has(raw.quality) ? raw.quality : 'ok';
  const sample = { metric, scope, pid, value, unit, quality, source };
  if (typeof raw.label === 'string' && raw.label) sample.label = raw.label.slice(0, 64);
  return sample;
}

export function displayValue(metric, value, unit = METRIC_INFO[metric]?.unit) {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A';
  if (unit === 'bytes') return `${(value / MiB).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`;
  if (unit === 'percent') return `${value.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`;
  if (unit === 'frames/s') return `${value.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} FPS`;
  if (unit === '°C') return `${value.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} °C`;
  if (unit === 'status') return THERMAL_STATUS[Math.round(value)] ? `${Math.round(value)} · ${THERMAL_STATUS[Math.round(value)]}` : String(value);
  if (unit === 'threads') return `${Math.round(value).toLocaleString('vi-VN')} luồng`;
  return `${value.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} ${unit}`;
}

/** Nearest-rank percentile over sample values (not frame times). */
export function samplePercentile(sortedValues, p) {
  if (!sortedValues.length) return null;
  const rank = Math.max(1, Math.ceil(p / 100 * sortedValues.length));
  return sortedValues[Math.min(rank, sortedValues.length) - 1];
}

/**
 * Summary for one metric. Each sample covers the interval until the next sample,
 * held for at most 2x cadence, so gaps are never counted as data or as zero.
 */
export function summarizeMetric(samples, { durationMs, cadenceMs }) {
  const points = samples.filter(sample => Number.isFinite(sample.value)).sort((a, b) => a.elapsedMs - b.elapsedMs);
  if (!points.length) return { validCount: 0, coverage: 0, first: null, last: null, min: null, max: null, mean: null, median: null, p95: null, durationMs: 0, percentileKind: 'sample' };
  const hold = Math.max(1, cadenceMs) * 2;
  let covered = 0;
  for (let index = 0; index < points.length; index++) {
    const end = index + 1 < points.length ? points[index + 1].elapsedMs : durationMs;
    covered += Math.max(0, Math.min(end - points[index].elapsedMs, hold));
  }
  const values = points.map(point => point.value).sort((a, b) => a - b);
  const sum = values.reduce((total, value) => total + value, 0);
  const middle = values.length >> 1;
  return {
    validCount: values.length,
    coverage: durationMs > 0 ? Math.min(1, covered / durationMs) : 0,
    min: values[0], max: values.at(-1), mean: sum / values.length,
    first: points[0].value, last: points.at(-1).value,
    median: values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2,
    p95: samplePercentile(values, 95),
    durationMs: points.at(-1).elapsedMs - points[0].elapsedMs,
    percentileKind: 'sample'
  };
}

export function summarizeSession({ samples, durationMs, cadenceMs, capabilities = {} }) {
  const byMetric = new Map();
  for (const sample of samples) { if (!byMetric.has(sample.metric)) byMetric.set(sample.metric, []); byMetric.get(sample.metric).push(sample); }
  const summary = {};
  for (const [metric, list] of byMetric) summary[metric] = { unit: list[0].unit, scope: list[0].scope, source: list[0].source, ...summarizeMetric(list, { durationMs, cadenceMs: metricCadence(metric, cadenceMs) }) };
  for (const [metric, capability] of Object.entries(capabilities)) {
    if (!summary[metric] && capability) summary[metric] = { unit: capability.unit, scope: capability.scope, source: capability.source, validCount: 0, coverage: 0, min: null, max: null, mean: null, median: null, p95: null, durationMs: 0, percentileKind: 'sample', unavailable: capability.status !== 'supported' ? capability.reason || 'Không có dữ liệu' : 'Không có mẫu hợp lệ' };
  }
  return summary;
}
/**
 * Plain-language findings for a finished session: heating, battery drain, low FPS.
 * Only uses recorded samples; returns [] when there is nothing to say.
 */
export function sessionInsights({ samples = [], durationMs = 0, events = [] }) {
  const series = metric => samples.filter(sample => sample.metric === metric && Number.isFinite(sample.value)).sort((a, b) => a.elapsedMs - b.elapsedMs);
  const number = (value, digits = 1) => value.toLocaleString('vi-VN', { maximumFractionDigits: digits });
  const signed = (value, digits = 1) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${number(Math.abs(value), digits)}`;
  const minutes = ms => `${number(ms / 60000, 1)} phút`;
  const result = [];
  const temperature = series('device.battery.temperature');
  if (temperature.length >= 2) {
    const first = temperature[0].value, last = temperature.at(-1).value, max = Math.max(...temperature.map(item => item.value));
    const kind = max >= 40 ? 'warning' : last - first >= 5 ? 'notice' : 'ok';
    const advice = max >= 40 ? ' Từ khoảng 40 °C iOS thường bắt đầu hạ xung, FPS dễ tụt.' : last - first >= 5 ? ' Máy nóng lên rõ, nên đo phiên dài hơn để xem FPS có tụt không.' : '';
    result.push({ metric: 'device.battery.temperature', kind, text: `Nhiệt độ pin ${number(first)} → ${number(last)} °C (${signed(last - first)} °C), cao nhất ${number(max)} °C.${advice}` });
  }
  const battery = series('device.battery.level');
  const charging = events.some(event => event.type === 'battery.charging' && event.charging);
  if (battery.length >= 2) {
    const first = battery[0].value, last = battery.at(-1).value, span = battery.at(-1).elapsedMs - battery[0].elapsedMs;
    const rate = span >= 120000 && last < first ? `, khoảng ${number((first - last) / span * 3600000, 0)}%/giờ` : '';
    result.push({ metric: 'device.battery.level', kind: charging ? 'notice' : 'ok', text: `Pin ${number(first, 0)}% → ${number(last, 0)}% (${signed(last - first, 0)}% trong ${minutes(span)}${rate}).${charging ? ' Máy đang sạc qua cáp nên con số này không phản ánh mức hao pin thật.' : ''}` });
  }
  for (const metric of ['display.fps', 'surface.fps']) {
    const fps = series(metric).filter(item => item.value > 0);
    if (fps.length < 10) continue;
    const low = fps.filter(item => item.value < 30).length / fps.length;
    if (low >= 0.01) result.push({ metric, kind: low >= 0.1 ? 'warning' : 'notice', text: `FPS dưới 30 trong ${number(low * 100)}% số mẫu (không tính lúc màn hình đứng yên).` });
  }
  const thermal = series('device.thermal.status');
  if (thermal.length) {
    const max = Math.max(...thermal.map(item => item.value));
    if (max >= 1) result.push({ metric: 'device.thermal.status', kind: max >= 3 ? 'warning' : 'notice', text: `Trạng thái nhiệt cao nhất: ${max} · ${THERMAL_STATUS[max] || ''}.${max >= 3 ? ' Từ mức 3 Android bắt đầu hạ hiệu năng, FPS dễ tụt.' : ''}` });
  }
  const gpu = series('gpu.utilization');
  if (gpu.length >= 10) {
    const high = gpu.filter(item => item.value >= 90).length / gpu.length;
    if (high >= 0.2) result.push({ metric: 'gpu.utilization', kind: 'warning', text: `GPU ≥ 90% trong ${number(high * 100)}% số mẫu: game có thể đang nghẽn ở GPU (đồ họa, shader, độ phân giải).` });
  }
  return result;
}
// PSS (Android) is expensive to read; battery and thermal state change slowly. All are read every ≥ 2 s.
const SLOW_METRICS = new Set(['process.memory.pss', 'device.battery.temperature', 'device.battery.level', 'device.thermal.status']);
export const metricCadence = (metric, cadenceMs) => SLOW_METRICS.has(metric) ? Math.max(cadenceMs, 2000) : cadenceMs;

// ---- Device logs ----------------------------------------------------------

/** Lowest to highest: verbose, debug, info, warning, error, fatal. */
export const LOG_LEVELS = ['V', 'D', 'I', 'W', 'E', 'F'];
/** Entries at or above `level` whose tag or message contains `text` (case-insensitive). */
export function filterLogs(entries, { level = 'V', text = '' } = {}) {
  const minimum = LOG_LEVELS.indexOf(level), needle = text.trim().toLocaleLowerCase('vi');
  return entries.filter(entry => LOG_LEVELS.indexOf(entry.level) >= minimum && (!needle || `${entry.tag}: ${entry.message}`.toLocaleLowerCase('vi').includes(needle)));
}
/** Local wall-clock time of a log line: "14:03:22.123", with the date in front when asked. */
export function logTime(timestamp, withDate = false) {
  const date = new Date(timestamp), pad = (value, width = 2) => String(value).padStart(width, '0');
  if (Number.isNaN(date.getTime())) return '';
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
  return withDate ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}` : time;
}
export const logsToText = entries => entries.map(entry => `${logTime(entry.timestamp, true)} ${entry.pid ?? '-'} ${entry.level} ${entry.tag}: ${entry.message}\n`).join('');

// ---- Export -------------------------------------------------------------

const FORMULA_START = /^[=+\-@\t\r]/;
export function csvCell(value, userText = false) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Neutralize spreadsheet formulas in free text the user typed (markers, notes).
  if (userText && FORMULA_START.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const CSV_COLUMNS = ['kind', 'seq', 'elapsed_ms', 'timestamp_utc', 'metric', 'scope', 'pid', 'value', 'unit', 'quality', 'source', 'event', 'label'];
// CSV is read by people in a spreadsheet: memory goes out in MB (1 MB = 1,048,576 bytes, same as the
// MB shown in the UI) and each unit names its metric. The JSON export keeps raw bytes.
const CSV_UNITS = { percent: 'percent', bytes: 'MB', 'frames/s': 'frame/s', '°C': '°C', threads: 'count', status: 'level 0-6' };
const csvUnit = (metric, unit) => CSV_UNITS[unit] ? `${CSV_UNITS[unit]} (${METRIC_INFO[metric]?.short || metric})` : unit;
const csvValue = (value, unit) => unit === 'bytes' && Number.isFinite(value) ? Math.round(value / MiB * 100) / 100 : value;

/** Long-format CSV: one row per sample, plus one row per event. */
export function sessionToCSV({ samples = [], events = [] }) {
  const rows = [CSV_COLUMNS.join(',')];
  const merged = [...samples.map(sample => ({ kind: 'sample', ...sample })), ...events.map(event => ({ kind: 'event', ...event }))]
    .sort((a, b) => a.elapsedMs - b.elapsedMs || (a.kind === b.kind ? (a.seq ?? 0) - (b.seq ?? 0) : a.kind === 'sample' ? -1 : 1));
  for (const row of merged) {
    rows.push(row.kind === 'sample'
      ? ['sample', row.seq, row.elapsedMs, row.timestamp, row.metric, row.scope, row.pid, csvValue(row.value, row.unit), csvUnit(row.metric, row.unit), row.quality, row.source, '', ''].map(value => csvCell(value)).join(',')
      : ['event', '', row.elapsedMs, row.timestamp, '', '', row.pid ?? '', '', '', '', '', csvCell(row.type), csvCell(row.label ?? row.reason ?? '', true)].map((value, index) => index >= 11 ? value : csvCell(value)).join(','));
  }
  return rows.join('\r\n') + '\r\n';
}

export function sessionToJSON({ meta, summary, samples = [], events = [] }, exportedAt = new Date().toISOString()) {
  return JSON.stringify({ schemaVersion: PERF_SCHEMA_VERSION, exportedAt, session: meta, summary, events, samples }, null, 2);
}

export function safeFileName(value, fallback = 'perf-session') {
  const cleaned = String(value ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replaceAll('đ', 'd').replaceAll('Đ', 'D').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').replace(/-{2,}/g, '-').slice(0, 80);
  return cleaned || fallback;
}

// ---- Charts ---------------------------------------------------------------

/** Split points into continuous segments; a jump longer than maxGapMs starts a new one (no line across gaps). */
export function splitSegments(points, maxGapMs) {
  const segments = [];
  let current = [];
  for (const point of points) {
    if (current.length && point.t - current.at(-1).t > maxGapMs) { segments.push(current); current = []; }
    current.push(point);
  }
  if (current.length) segments.push(current);
  return segments;
}

/** Keep min and max of each bucket so spikes survive downsampling. */
export function downsampleMinMax(points, maxPoints) {
  if (points.length <= maxPoints || maxPoints < 4) return points.slice();
  const buckets = Math.floor(maxPoints / 2), size = points.length / buckets, result = [];
  for (let bucket = 0; bucket < buckets; bucket++) {
    const slice = points.slice(Math.floor(bucket * size), Math.floor((bucket + 1) * size));
    if (!slice.length) continue;
    let min = slice[0], max = slice[0];
    for (const point of slice) { if (point.v < min.v) min = point; if (point.v > max.v) max = point; }
    result.push(...(min === max ? [min] : min.t <= max.t ? [min, max] : [max, min]));
  }
  return result;
}
