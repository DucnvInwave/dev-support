// Combined performance timeline: one figure, one lane per metric, one shared time axis.
// Each lane keeps its own y-axis and unit (never two scales on one plot); a single
// crosshair spans every lane and one tooltip lists every metric at the hovered time.
import { splitSegments, downsampleMinMax, logTime } from './perf-tools.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const W = 1000, H = 100;
const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].map(s => s * 1000);
const number = (value, digits = 1) => value.toLocaleString('vi-VN', { maximumFractionDigits: digits });

export const clock = ms => {
  const total = Math.max(0, Math.round((ms || 0) / 1000)), h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = total % 60;
  return `${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

/**
 * Four even ticks from 0. The top is the floor when the data stays under it (FPS: 0–60),
 * otherwise the peak plus 10% headroom rounded up to 1/1.5/2/2.5/3/5 × 10^k.
 */
export function niceScale(max, floor = 0) {
  const target = floor > 0 && max <= floor ? floor : Math.max(max * 1.1, 1);
  const raw = target / 4, power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 1.5, 2, 2.5, 3, 5, 10].map(f => f * power).find(f => f >= raw - 1e-9 * power);
  return { top: step * 4, ticks: [0, 1, 2, 3, 4].map(i => i * step) };
}

export function timeTicks(from, to, maxTicks = 7) {
  const span = Math.max(1, to - from);
  const step = TIME_STEPS.find(s => span / s <= maxTicks - 1) || TIME_STEPS.at(-1);
  const ticks = [];
  for (let t = Math.ceil(from / step) * step; t <= to; t += step) ticks.push(t);
  return ticks;
}

/** Nearest point by time (points sorted by t). */
export function nearest(points, t) {
  let lo = 0, hi = points.length - 1;
  if (hi < 0) return null;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (points[mid].t < t) lo = mid + 1; else hi = mid; }
  const after = points[lo], before = points[lo - 1];
  return before && Math.abs(before.t - t) <= Math.abs(after.t - t) ? before : after;
}

function laneMarkup(series, { from, to, markers }) {
  const span = Math.max(1, to - from);
  const visible = series.points.filter(point => point.t >= from && point.t <= to);
  const peak = visible.reduce((max, point) => Math.max(max, point.v), 0);
  const scale = niceScale(peak, series.floor || 0);
  const x = t => ((t - from) / span * W).toFixed(1), y = v => (H - v / scale.top * H).toFixed(2);
  const segments = splitSegments(downsampleMinMax(visible, 600), 3 * series.cadenceMs);
  const lines = segments.map(segment => segment.length > 1
    ? `<polyline class="perf-line" points="${segment.map(point => `${x(point.t)},${y(point.v)}`).join(' ')}"/>`
    : `<path class="perf-line" stroke-linecap="round" d="M${x(segment[0].t)} ${y(segment[0].v)}h.1"/>`).join('');
  const bands = [];
  for (let index = 1; index < segments.length; index++) bands.push([segments[index - 1].at(-1).t, segments[index][0].t]);
  if (series.stale && visible.length) bands.push([visible.at(-1).t, to]);
  const bandMarkup = bands.map(([a, b]) => `<rect class="perf-gap-band" x="${x(a)}" y="0" width="${Math.max(0, x(b) - x(a))}" height="${H}"/>`).join('');
  const markerMarkup = markers.map(marker => `<line class="perf-marker-line" x1="${x(marker.t)}" x2="${x(marker.t)}" y1="0" y2="${H}"/>`).join('');
  const grid = scale.ticks.map(tick => `<line class="perf-grid${tick === 0 ? ' base' : ''}" x1="0" x2="${W}" y1="${y(tick)}" y2="${y(tick)}"/>`).join('');
  const yLabels = scale.ticks.map(tick => `<span style="top:${(100 - tick / scale.top * 100).toFixed(2)}%">${esc(number(tick, 2))}</span>`).join('');
  const latest = visible.at(-1);
  series.view = { visible, top: scale.top };
  return `<div class="perf-lane ${series.className}">
    <div class="perf-lane-head"><span class="perf-key" aria-hidden="true"></span><strong>${esc(series.label)}</strong><span class="perf-lane-unit">(${esc(series.unit)})</span>${series.note ? `<span class="perf-lane-note">${esc(series.note)}</span>` : ''}<span class="perf-lane-latest">${latest ? `Mới nhất: <b>${esc(number(latest.v))} ${esc(series.unit)}</b>` : 'Chưa có dữ liệu'}</span></div>
    <div class="perf-lane-body"><div class="perf-yaxis" aria-hidden="true">${yLabels}</div><div class="perf-plot"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${grid}${bandMarkup}${markerMarkup}${lines}</svg><span class="perf-dot" hidden></span></div></div>
  </div>`;
}

/**
 * Render (or re-render) the timeline into `container`. Safe to call every second for live
 * data: the hover position survives re-renders.
 * model: { series: [{ metric, label, unit, className, points: [{t, v}], cadenceMs, stale, floor, note }], markers: [{t, label}], from, to, startedAt }
 */
export function renderTimeline(container, model) {
  const markers = (model.markers || []).filter(marker => marker.t >= model.from && marker.t <= model.to);
  const series = model.series.map(item => ({ ...item }));
  const span = Math.max(1, model.to - model.from);
  const ticks = timeTicks(model.from, model.to).map(t => `<span style="left:${((t - model.from) / span * 100).toFixed(2)}%">${clock(t)}</span>`).join('');
  container.__perfChart = { model: { ...model, markers }, series };
  container.innerHTML = `<figure class="perf-timeline" tabindex="0" role="group" aria-label="Biểu đồ CPU, bộ nhớ và FPS theo thời gian. Rê chuột hoặc dùng phím mũi tên để xem giá trị tại từng thời điểm.">
    ${series.map(item => laneMarkup(item, { from: model.from, to: model.to, markers })).join('')}
    <div class="perf-xaxis" aria-hidden="true"><div class="perf-xticks">${ticks}</div></div>
    <figcaption><span>Thời gian từ lúc bắt đầu đo (phút:giây)</span><span class="perf-legend"><span class="marker">Marker</span><span class="gap">Mất dữ liệu</span></span></figcaption>
    <div class="perf-crosshair" hidden></div><div class="perf-tooltip" role="status" hidden></div>
  </figure>`;
  bind(container);
  if (container.__perfHover != null) show(container, container.__perfHover);
}

function bind(container) {
  if (container.__perfBound) return;
  container.__perfBound = true;
  const fraction = clientX => {
    const plot = container.querySelector('.perf-plot');
    if (!plot) return null;
    const rect = plot.getBoundingClientRect();
    return clientX < rect.left || clientX > rect.right ? null : (clientX - rect.left) / rect.width;
  };
  container.addEventListener('pointermove', event => {
    const value = fraction(event.clientX);
    if (value === null) return hide(container);
    container.__perfHover = value; show(container, value);
  });
  container.addEventListener('pointerleave', () => hide(container));
  // Clicking a moment lets the page show what happened then (the device log).
  container.addEventListener('click', event => {
    const value = fraction(event.clientX), model = container.__perfChart?.model;
    if (value !== null && model) container.dispatchEvent(new CustomEvent('timeline-select', { detail: { t: model.from + value * (model.to - model.from) } }));
  });
  container.addEventListener('keydown', event => {
    const state = container.__perfChart;
    if (!state || !['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') return hide(container);
    const step = Math.max(...state.series.map(item => item.cadenceMs || 1000)) / Math.max(1, state.model.to - state.model.from);
    const current = container.__perfHover ?? 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : current + (event.key === 'ArrowLeft' ? -step : step);
    container.__perfHover = Math.min(1, Math.max(0, next)); show(container, container.__perfHover);
  });
  container.addEventListener('focusout', () => hide(container));
  // Pixel positions go stale when the layout changes; drop the hover instead of drawing it in the wrong place.
  window.addEventListener('resize', () => hide(container));
}

function hide(container) {
  container.__perfHover = null;
  container.querySelector('.perf-crosshair')?.setAttribute('hidden', '');
  container.querySelector('.perf-tooltip')?.setAttribute('hidden', '');
  container.querySelectorAll('.perf-dot').forEach(dot => dot.setAttribute('hidden', ''));
}

function show(container, value) {
  const state = container.__perfChart;
  const figure = container.querySelector('.perf-timeline');
  if (!state || !figure) return;
  const { model, series } = state;
  const span = Math.max(1, model.to - model.from);
  let t = model.from + value * span;
  // Snap to the nearest real sample so the crosshair sits on data, not between points.
  const anchor = series.map(item => nearest(item.view.visible, t)).filter(Boolean).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
  if (anchor && Math.abs(anchor.t - t) <= 2 * Math.max(...series.map(item => item.cadenceMs || 1000))) t = anchor.t;

  const figureRect = figure.getBoundingClientRect();
  const plots = [...figure.querySelectorAll('.perf-plot')];
  const first = plots[0].getBoundingClientRect(), last = plots.at(-1).getBoundingClientRect();
  const left = first.left - figureRect.left + (t - model.from) / span * first.width;
  const crosshair = figure.querySelector('.perf-crosshair');
  Object.assign(crosshair.style, { left: `${left}px`, top: `${first.top - figureRect.top}px`, height: `${last.bottom - first.top}px` });
  crosshair.removeAttribute('hidden');

  const tooltip = figure.querySelector('.perf-tooltip');
  tooltip.replaceChildren();
  const head = document.createElement('div'); head.className = 'perf-tooltip-time'; head.textContent = model.startedAt ? `${clock(t)} · ${logTime(Date.parse(model.startedAt) + t).slice(0, 8)}` : clock(t); tooltip.append(head);
  series.forEach((item, index) => {
    const point = nearest(item.view.visible, t);
    const ok = point && Math.abs(point.t - t) <= 1.5 * (item.cadenceMs || 1000);
    const dot = plots[index].querySelector('.perf-dot');
    if (ok) { Object.assign(dot.style, { left: `${(point.t - model.from) / span * 100}%`, top: `${100 - point.v / item.view.top * 100}%` }); dot.removeAttribute('hidden'); } else dot.setAttribute('hidden', '');
    const row = document.createElement('div'); row.className = `perf-tooltip-row ${item.className}`;
    const key = document.createElement('span'); key.className = 'perf-key';
    const strong = document.createElement('strong'); strong.textContent = ok ? `${number(point.v)} ${item.unit}` : 'Mất dữ liệu';
    const label = document.createElement('span'); label.textContent = item.label;
    row.append(key, strong, label); tooltip.append(row);
  });
  const tolerance = Math.max(1000, span / 200);
  for (const marker of model.markers.filter(marker => Math.abs(marker.t - t) <= tolerance)) {
    const row = document.createElement('div'); row.className = 'perf-tooltip-marker'; row.textContent = `Marker: ${marker.label}`; tooltip.append(row);
  }
  tooltip.removeAttribute('hidden');
  // Keep the tooltip beside the crosshair and inside the figure.
  const width = tooltip.offsetWidth;
  const x = left + 14 + width > figureRect.width ? left - 14 - width : left + 14;
  Object.assign(tooltip.style, { left: `${Math.max(0, x)}px`, top: `${first.top - figureRect.top + 4}px` });
}
