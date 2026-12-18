import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSample, displayValue, summarizeMetric, summarizeSession, sessionToCSV, sessionToJSON, safeFileName, csvCell, splitSegments, downsampleMinMax, samplePercentile, sessionInsights, PERF_SCHEMA_VERSION } from '../public/perf-tools.js';

const base = { metric: 'process.cpu', scope: 'process', pid: 123, value: 12.5, unit: 'percent', quality: 'ok', source: 'mock' };

test('normalizeSample keeps raw values and rejects invalid input instead of using zero', () => {
  assert.deepEqual(normalizeSample(base), base);
  assert.equal(normalizeSample({ ...base, metric: 'process.memory.footprint', value: 509607936, unit: 'bytes' }).value, 509607936);
  for (const value of [NaN, Infinity, -Infinity, null, undefined, '12']) assert.equal(normalizeSample({ ...base, value }), null, String(value));
  for (const broken of [{ ...base, metric: undefined }, { ...base, metric: 'Bad Metric' }, { ...base, unit: '' }, { ...base, pid: -1 }, { ...base, pid: 1.5 }, { ...base, source: '' }, null, 'x']) assert.equal(normalizeSample(broken), null);
  assert.equal(normalizeSample({ ...base, quality: 'weird' }).quality, 'ok');
});

test('displayValue converts bytes to MB (1,048,576 bytes) only for display', () => {
  assert.match(displayValue('process.memory.footprint', 486 * 1048576), /^486 MB$/);
  assert.equal(displayValue('display.fps', null), 'N/A');
  assert.equal(displayValue('display.fps', NaN), 'N/A');
});

test('sample percentile uses nearest rank', () => {
  const values = Array.from({ length: 100 }, (_, index) => index + 1);
  assert.equal(samplePercentile(values, 95), 95);
  assert.equal(samplePercentile([7], 95), 7);
  assert.equal(samplePercentile([], 95), null);
});

test('summary over a 100 s session with a 20 s gap reports ~80% coverage and ignores the gap', () => {
  const samples = [];
  for (let second = 1; second <= 100; second++) if (second <= 40 || second > 60) samples.push({ elapsedMs: second * 1000, value: second <= 40 ? 10 : 30 });
  const summary = summarizeMetric(samples, { durationMs: 100000, cadenceMs: 1000 });
  assert.equal(summary.validCount, 80);
  assert.ok(Math.abs(summary.coverage - 0.8) < 0.02, String(summary.coverage));
  assert.equal(summary.min, 10); assert.equal(summary.max, 30);
  assert.equal(summary.mean, 20); assert.equal(summary.median, 20);
  assert.equal(summary.p95, 30);
  assert.equal(summary.percentileKind, 'sample');
});

test('coverage is capped at 100% and empty metrics have no numbers', () => {
  const dense = Array.from({ length: 50 }, (_, index) => ({ elapsedMs: index * 100, value: 1 }));
  assert.equal(summarizeMetric(dense, { durationMs: 1000, cadenceMs: 1000 }).coverage, 1);
  const empty = summarizeMetric([], { durationMs: 1000, cadenceMs: 1000 });
  assert.equal(empty.validCount, 0); assert.equal(empty.mean, null); assert.equal(empty.p95, null);
});

test('unsupported metrics appear as unavailable with a reason, never as zero', () => {
  const summary = summarizeSession({ samples: [{ ...base, elapsedMs: 1000 }], durationMs: 2000, cadenceMs: 1000, capabilities: { 'display.fps': { status: 'unsupported', reason: 'Thiết bị không trả FPS', unit: 'frames/s', scope: 'display', source: 'mock' } } });
  assert.equal(summary['display.fps'].mean, null);
  assert.equal(summary['display.fps'].unavailable, 'Thiết bị không trả FPS');
  assert.equal(summary['process.cpu'].validCount, 1);
});

test('CSV neutralizes formulas in user text and escapes per RFC 4180', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=1+1', true), "'=1+1");
  assert.equal(csvCell('-5', false), '-5');
  const csv = sessionToCSV({
    samples: [{ seq: 1, elapsedMs: 1000, timestamp: '2026-12-17T09:00:01.000Z', metric: 'process.memory.footprint', scope: 'process', pid: 123, value: 509607936, unit: 'bytes', quality: 'ok', source: 'mock' }],
    events: [{ elapsedMs: 1500, timestamp: '2026-12-17T09:00:01.500Z', type: 'marker', label: '=HYPERLINK("http://x","y")' }]
  });
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /,486,MB \(RAM\),/);
  assert.ok(lines[2].endsWith(`marker,"'=HYPERLINK(""http://x"",""y"")"`), lines[2]);
});

test('JSON export round-trips with schemaVersion and raw byte values', () => {
  const samples = [{ seq: 1, elapsedMs: 1000, metric: 'process.memory.footprint', value: 509607936, unit: 'bytes' }];
  const events = [{ elapsedMs: 10, type: 'marker', label: 'Show Ads' }];
  const parsed = JSON.parse(sessionToJSON({ meta: { id: 'x' }, summary: {}, samples, events }));
  assert.equal(parsed.schemaVersion, PERF_SCHEMA_VERSION);
  assert.deepEqual(parsed.samples, samples); assert.deepEqual(parsed.events, events);
});

test('safeFileName strips paths and control characters', () => {
  assert.equal(safeFileName('../../etc/passwd'), 'etc-passwd');
  assert.equal(safeFileName('com.amanotes.game\r\n'), 'com.amanotes.game');
  assert.equal(safeFileName('Đo hiệu năng'), 'Do-hieu-nang');
  assert.equal(safeFileName('///'), 'perf-session');
});

test('chart helpers split on gaps and keep spikes when downsampling', () => {
  const points = [0, 1, 2, 10, 11].map(t => ({ t: t * 1000, v: t }));
  assert.deepEqual(splitSegments(points, 3000).map(segment => segment.length), [3, 2]);
  const series = Array.from({ length: 1000 }, (_, index) => ({ t: index, v: index === 500 ? 999 : 1 }));
  const reduced = downsampleMinMax(series, 100);
  assert.ok(reduced.length <= 100);
  assert.ok(reduced.some(point => point.v === 999));
});

const series = (metric, unit, values, stepMs = 1000) => values.map((value, index) => ({ metric, unit, scope: 'device', value, elapsedMs: index * stepMs }));

test('new device metrics display with their own units and name the metric in CSV', () => {
  assert.equal(displayValue('device.battery.temperature', 29.39), '29,4 °C');
  assert.equal(displayValue('process.threads', 48), '48 luồng');
  assert.equal(displayValue('gpu.utilization', 57), '57%');
  const csv = sessionToCSV({ samples: [
    { seq: 1, elapsedMs: 0, timestamp: 't', metric: 'gpu.utilization', scope: 'device', pid: null, value: 57, unit: 'percent', quality: 'ok', source: 'graphics' },
    { seq: 2, elapsedMs: 0, timestamp: 't', metric: 'device.battery.temperature', scope: 'device', pid: null, value: 29.39, unit: '°C', quality: 'ok', source: 'battery' },
    { seq: 3, elapsedMs: 0, timestamp: 't', metric: 'device.battery.level', scope: 'device', pid: null, value: 91, unit: 'percent', quality: 'ok', source: 'battery' },
    { seq: 4, elapsedMs: 0, timestamp: 't', metric: 'process.threads', scope: 'process', pid: 7, value: 48, unit: 'threads', quality: 'ok', source: 'sysmon' },
    { seq: 5, elapsedMs: 0, timestamp: 't', metric: 'process.cpu', scope: 'process', pid: 7, value: 40, unit: 'percent', quality: 'ok', source: 'sysmon' }
  ] });
  for (const unit of ['percent (GPU)', '°C (Nhiệt độ pin)', 'percent (Pin)', 'count (Threads)', 'percent (CPU)']) assert.ok(csv.includes(`,${unit},`), unit);
});

test('insights report heating, battery drain and low FPS from recorded samples only', () => {
  const samples = [
    ...series('device.battery.temperature', '°C', [31, 33, 36, 41]),
    ...series('device.battery.level', 'percent', [90, 89, 88, 87], 60000),
    ...series('display.fps', 'frames/s', [60, 60, 25, 24, 60, 60, 60, 0, 60, 60, 60, 60])
  ];
  const insights = sessionInsights({ samples, durationMs: 180000, events: [] });
  const by = Object.fromEntries(insights.map(item => [item.metric, item]));
  assert.equal(by['device.battery.temperature'].kind, 'warning');
  assert.match(by['device.battery.temperature'].text, /31 → 41 °C \(\+10 °C\), cao nhất 41 °C/);
  assert.match(by['device.battery.level'].text, /90% → 87% \(−3% trong 3 phút, khoảng 60%\/giờ\)/);
  assert.match(by['display.fps'].text, /18,2% số mẫu/, 'idle 0 FPS samples are excluded');
  assert.deepEqual(sessionInsights({ samples: [], durationMs: 0 }), []);
});

test('battery insight warns that a charging device does not show real drain', () => {
  const samples = series('device.battery.level', 'percent', [80, 81], 60000);
  const [item] = sessionInsights({ samples, durationMs: 60000, events: [{ type: 'battery.charging', charging: true }] });
  assert.equal(item.kind, 'notice');
  assert.match(item.text, /đang sạc/);
});
