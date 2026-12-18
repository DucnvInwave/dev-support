// Pure helpers for the performance monitor. Shared by the Node backend (summary,
// export) and the browser UI (charts), so nothing here may touch the DOM or Node APIs.

export const PERF_SCHEMA_VERSION = 1;
export const MiB = 1048576;
export const MARKER_PRESETS = ['Start Gameplay', 'Load Scene', 'Show Ads', 'Return Home', 'Background'];
export const MAX_MARKER_LENGTH = 100;

// Metric keys stay platform specific: values with different definitions are never merged.
export const METRIC_INFO = {
  'process.cpu': { label: 'CPU', scope: 'process', unit: 'percent', color: 'var(--perf-cpu)' },
  'process.memory.footprint': { label: 'Bộ nhớ (footprint)', scope: 'process', unit: 'bytes', color: 'var(--perf-memory)' },
  'process.memory.pss': { label: 'Bộ nhớ (PSS)', scope: 'process', unit: 'bytes', color: 'var(--perf-memory)' },
  'display.fps': { label: 'FPS màn hình (display)', scope: 'display', unit: 'frames/s', color: 'var(--perf-fps)' },
  'surface.fps': { label: 'FPS khung hình (surface)', scope: 'surface', unit: 'frames/s', color: 'var(--perf-fps)' }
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
  if (!points.length) return { validCount: 0, coverage: 0, min: null, max: null, mean: null, median: null, p95: null, durationMs: 0, percentileKind: 'sample' };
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
export const metricCadence = (metric, cadenceMs) => metric === 'process.memory.pss' ? Math.max(cadenceMs, 2000) : cadenceMs;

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
const CSV_UNITS = { percent: 'percent (CPU)', bytes: 'MB (RAM)', 'frames/s': 'frame/s (FPS)' };
const csvValue = (value, unit) => unit === 'bytes' && Number.isFinite(value) ? Math.round(value / MiB * 100) / 100 : value;

/** Long-format CSV: one row per sample, plus one row per event. */
export function sessionToCSV({ samples = [], events = [] }) {
  const rows = [CSV_COLUMNS.join(',')];
  const merged = [...samples.map(sample => ({ kind: 'sample', ...sample })), ...events.map(event => ({ kind: 'event', ...event }))]
    .sort((a, b) => a.elapsedMs - b.elapsedMs || (a.kind === b.kind ? (a.seq ?? 0) - (b.seq ?? 0) : a.kind === 'sample' ? -1 : 1));
  for (const row of merged) {
    rows.push(row.kind === 'sample'
      ? ['sample', row.seq, row.elapsedMs, row.timestamp, row.metric, row.scope, row.pid, csvValue(row.value, row.unit), CSV_UNITS[row.unit] || row.unit, row.quality, row.source, '', ''].map(value => csvCell(value)).join(',')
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
