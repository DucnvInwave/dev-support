import test from 'node:test';
import assert from 'node:assert/strict';
import { niceScale, timeTicks, nearest, clock } from '../public/perf-chart.js';

test('y scale: FPS stays 0–60, other metrics round the peak up with headroom', () => {
  assert.deepEqual(niceScale(59.6, 60), { top: 60, ticks: [0, 15, 30, 45, 60] });
  assert.equal(niceScale(120, 60).top, 200);
  assert.deepEqual(niceScale(48.2, 10).ticks, [0, 15, 30, 45, 60]);
  assert.equal(niceScale(624.07, 10).top, 800);
  assert.equal(niceScale(3, 10).top, 10);
  assert.ok(niceScale(0).top > 0);
});

test('time ticks use round steps and stay inside the window', () => {
  assert.deepEqual(timeTicks(0, 60000), [0, 10000, 20000, 30000, 40000, 50000, 60000]);
  const ticks = timeTicks(95000, 155000);
  assert.ok(ticks.every(t => t >= 95000 && t <= 155000 && t % 10000 === 0));
  assert.ok(timeTicks(0, 3600000).length <= 7);
});

test('nearest picks the closest sample in time', () => {
  const points = [{ t: 0 }, { t: 1000 }, { t: 2000 }, { t: 9000 }];
  assert.equal(nearest(points, 1400).t, 1000);
  assert.equal(nearest(points, 1600).t, 2000);
  assert.equal(nearest(points, 99999).t, 9000);
  assert.equal(nearest([], 10), null);
  assert.equal(clock(83000), '01:23');
  assert.equal(clock(3723000), '1:02:03');
});
