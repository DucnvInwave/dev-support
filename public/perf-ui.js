import { METRIC_INFO, MiB, displayValue, metricCadence, summarizeSession, sessionInsights } from './perf-tools.js';
import { renderTimeline } from './perf-chart.js';
import { createLiveLogs, createSavedLogs } from './perf-logs.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const metricLabel = metric => METRIC_INFO[metric]?.label || metric;
const metricClass = metric => /cpu/.test(metric) ? 'perf-metric-cpu' : /memory/.test(metric) ? 'perf-metric-memory' : /fps/.test(metric) ? 'perf-metric-fps' : /^gpu\./.test(metric) ? 'perf-metric-gpu' : /temperature|thermal/.test(metric) ? 'perf-metric-temp' : /battery\.level/.test(metric) ? 'perf-metric-battery' : 'perf-metric-other';
const metricOrder = metric => { const index = Object.keys(METRIC_INFO).indexOf(metric); return index < 0 ? 99 : index; };
const clock = ms => { const total = Math.max(0, Math.floor((ms || 0) / 1000)), h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = total % 60; return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 2, '0')}:${String(s).padStart(2, '0')}`; };
const dateTime = value => value ? new Date(value).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
const CAPABILITY = { supported: 'Hỗ trợ', unsupported: 'Không hỗ trợ', unknown: 'Chưa xác định' };
const SESSION_STATUS = { completed: 'Hoàn tất', interrupted: 'Gián đoạn', failed: 'Lỗi', recording: 'Đang ghi' };
const END_REASON = { USER_STOP: 'Người dùng dừng', SHUTDOWN: 'Devkit được đóng', PID_CHANGED: 'Process thay đổi (PID mới)', APP_EXITED: 'Ứng dụng đã thoát', RECONNECT_TIMEOUT: 'Mất kết nối quá thời gian chờ', STORAGE_FAILED: 'Lỗi ghi dữ liệu xuống đĩa', DEVKIT_STOPPED: 'Devkit dừng đột ngột' };
const LIVE_STATE = { recording: ['recording', 'Đang ghi'], degraded: ['degraded', 'Mất dữ liệu'], finalizing: ['finalizing', 'Đang lưu'] };
const MIN_METRICS = ['process.cpu', 'process.memory.footprint', 'process.memory.pss'];

function eventText(event) {
  const metric = event.metric ? metricLabel(event.metric) : '';
  switch (event.type) {
    case 'marker': return [`Marker: ${event.label}`, 'marker'];
    case 'stream.gap': return [`Mất dữ liệu ${metric}${event.reason === 'DEVICE_DISCONNECTED' ? ' (thiết bị mất kết nối)' : ''}`, 'gap'];
    case 'stream.resume': return [`Có dữ liệu lại: ${metric}`, ''];
    case 'device.disconnected': return ['Thiết bị mất kết nối', 'gap'];
    case 'device.connected': return ['Thiết bị kết nối lại', ''];
    case 'process.changed': return [`PID thay đổi ${event.pid} → ${event.newPid}. Phiên kết thúc, hãy bắt đầu phiên mới.`, 'gap'];
    case 'process.exited': return ['Ứng dụng đã thoát', 'gap'];
    case 'sample.invalid': return [`Bỏ qua dữ liệu lỗi từ ${metric}`, 'gap'];
    case 'stream.error': return [`Lỗi luồng ${metric}: ${event.message || event.reason}`, 'gap'];
    case 'surface.layer': return [event.ad ? `Quảng cáo đang che game: FPS lúc này là của quảng cáo (${event.label})` : `Đang đo khung hình của ${event.label}`, event.ad ? 'gap' : ''];
    case 'battery.charging': return [event.charging ? 'Thiết bị đang sạc pin' : 'Thiết bị không sạc (chạy bằng pin)', ''];
    case 'log.error': return [`Không đọc được log ứng dụng: ${event.message || event.reason}`, 'gap'];
    case 'log.resume': return ['Đọc được log ứng dụng trở lại', ''];
    case 'log.limit': return [`Log vượt ${Number(event.count).toLocaleString('vi-VN')} dòng: từ đây chỉ giữ phần cuối phiên`, 'gap'];
    case 'session.start': return [`Bắt đầu đo (PID ${event.pid})`, ''];
    case 'session.end': return [`Kết thúc: ${END_REASON[event.reason] || event.reason}`, ''];
    default: return [event.type, ''];
  }
}
const eventItems = events => events.slice().reverse().slice(0, 200).map(event => { const [text, kind] = eventText(event); return `<li><time>${clock(event.elapsedMs)}</time><span class="${kind}">${esc(text)}</span></li>`; }).join('') || '<li><span class="perf-empty">Chưa có sự kiện.</span></li>';

// Lane order, unit shown on the axis, and a floor so an idle game does not look like a spike.
const LANES = {
  'process.cpu': { label: 'CPU', unit: '%', floor: 10 },
  'process.memory.footprint': { label: 'Bộ nhớ (footprint)', unit: 'MB', floor: 10 },
  'process.memory.pss': { label: 'Bộ nhớ (PSS)', unit: 'MB', floor: 10 },
  'display.fps': { label: 'FPS màn hình', unit: 'FPS', floor: 60, note: 'toàn màn hình, không riêng app' },
  'surface.fps': { label: 'FPS khung hình', unit: 'FPS', floor: 60, note: 'layer app đang vẽ' },
  'gpu.utilization': { label: 'GPU', unit: '%', floor: 10, note: 'cả GPU, không riêng app' },
  'device.battery.temperature': { label: 'Nhiệt độ pin', unit: '°C', floor: 40, note: 'cập nhật chậm' },
  'device.battery.level': { label: 'Mức pin', unit: '%', floor: 100 },
  'device.thermal.status': { label: 'Trạng thái nhiệt', unit: 'mức 0–6', floor: 6, note: 'từ mức 3 Android hạ hiệu năng' },
  'process.threads': { label: 'Số luồng', unit: 'luồng', floor: 10 }
};
/** Build timeline lanes from metric → raw points; bytes become MB (1 MB = 1,048,576 bytes). */
function timelineSeries(entries, { cadence, stale = () => false }) {
  return entries.sort(([a], [b]) => metricOrder(a) - metricOrder(b)).map(([metric, points]) => {
    const lane = LANES[metric] || { label: metricLabel(metric), unit: points[0]?.unit || '', floor: 0 };
    return { metric, ...lane, className: metricClass(metric), cadenceMs: cadence(metric), stale: stale(metric), points: points.map(point => ({ t: point.t, v: point.unit === 'bytes' ? point.v / MiB : point.v })) };
  });
}

export function initPerfMonitor({ api, toast, copy, ensureLocalSession, store }) {
  const $ = selector => document.querySelector(selector);
  const state = { installing: null, tab: 'record', visible: false, platforms: [], selected: null, check: null, apps: [], process: null, live: null, pollTimer: null, polling: false, sessions: [], detail: null, devicesLoading: false, starting: false };

  function status(message, kind = '') { $('#perf-status').textContent = message; $('#perf-status').className = 'json-status' + (kind ? ' ' + kind : ''); $('#perf-status').hidden = !message; }
  const liveLogs = createLiveLogs($('#perf-live-logs'));
  const savedLogs = createSavedLogs($('#perf-detail-logs'), { api, onError: error => toast(errorMessage(error), true) });
  const errorMessage = error => [error.message, error.data?.help].filter(Boolean).join(' ');

  // ---- Step 1: tools and devices ------------------------------------------------
  function checkMarkup(check) {
    const mark = { pass: '✓', fail: '!', blocked: '…', unknown: '?' }[check.status] || '?';
    const install = check.help?.install ? `<div class="perf-install"><button type="button" class="button button-lime" data-perf-install="${esc(check.help.install.target)}"${state.installing ? ' disabled' : ''}>${icon('download')}<span>${esc(state.installing === check.help.install.target ? 'Đang cài…' : check.help.install.label)}</span></button><span>Devkit chạy lệnh bên dưới giúp bạn, log xem ở Lịch sử thao tác.</span></div>` : '';
    const unavailable = check.help?.unavailable ? `<p class="perf-help-warning"><strong>Không tự cài được.</strong> ${esc(check.help.unavailable)}</p>` : '';
    // Without winget / Homebrew their command would not work either, so only the download link is shown.
    const commands = check.help?.unavailable ? [] : check.help?.commands || [];
    const help = check.help ? `<div class="perf-help">${unavailable}${check.help.summary && !unavailable ? `<p>${esc(check.help.summary)}</p>` : ''}${install}${commands.map(command => `<div class="perf-command"><code>${esc(command)}</code><button type="button" class="icon-button" data-copy-text="${esc(command)}" aria-label="Sao chép lệnh">${icon('copy')}</button></div>`).join('')}${(check.help.links || []).map(link => `<p><a href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${esc(link.label)} ${icon('external')}</a></p>`).join('')}${check.help.restart ? `<p>${esc(check.help.restart)}</p>` : ''}</div>` : '';
    return `<div class="perf-check"><span class="perf-check-icon ${esc(check.status)}" aria-hidden="true">${mark}</span><div><strong>${esc(check.label)}</strong><p>${esc(check.message || '')}</p></div>${help}</div>`;
  }
  function renderPlatforms() {
    const html = state.platforms.map(entry => {
      const devices = entry.devices.map(device => `<button type="button" class="perf-device${state.selected?.platform === entry.platform && state.selected?.id === device.id ? ' selected' : ''}" data-device-platform="${esc(entry.platform)}" data-device-id="${esc(device.id)}"><span class="tool-icon icon-lime">${icon('phone')}</span><span><strong>${esc(device.name || device.model)}</strong><small>${esc([device.model, device.osVersion, device.shortId].filter(Boolean).join(' · '))}</small></span></button>`).join('');
      const empty = entry.error ? `<div class="perf-check"><span class="perf-check-icon fail" aria-hidden="true">!</span><div><strong>Chưa kết nối được thiết bị</strong><p>${esc(entry.error.error)}${entry.error.help ? ' ' + esc(entry.error.help) : ''}</p></div></div>` : entry.tools?.ready ? '<p class="perf-empty">Chưa thấy thiết bị. Cắm cáp USB, mở khóa máy rồi bấm Kiểm tra lại.</p>' : '';
      return `<div class="perf-platform"><h3>${esc(entry.label)}<span class="perf-tag${entry.platform === 'mock' ? ' mock' : ''}">${esc(entry.platform)}</span></h3><div class="perf-checklist">${(entry.tools?.checks || []).map(checkMarkup).join('')}</div><div class="perf-devices">${devices || empty}</div></div>`;
    }).join('');
    $('#perf-platforms').innerHTML = html || '<p class="perf-empty">Chưa có nền tảng nào khả dụng.</p>';
  }
  async function loadDevices() {
    if (state.devicesLoading) return;
    state.devicesLoading = true; $('#perf-refresh').disabled = true;
    status('Đang kiểm tra công cụ và thiết bị…');
    try {
      const result = await api('/perf/devices');
      state.platforms = result.platforms;
      renderPlatforms();
      const count = state.platforms.reduce((total, entry) => total + entry.devices.length, 0);
      status(count ? `Đã tìm thấy ${count} thiết bị. Chọn một thiết bị để tiếp tục.` : 'Chưa có thiết bị sẵn sàng. Làm theo hướng dẫn bên dưới rồi bấm Kiểm tra lại.', count ? 'success' : 'warning');
      if (state.selected && !state.platforms.some(entry => entry.platform === state.selected.platform && entry.devices.some(device => device.id === state.selected.id))) resetSelection();
    } catch (error) { status(errorMessage(error), 'error'); }
    finally { state.devicesLoading = false; $('#perf-refresh').disabled = false; }
  }
  const lastLines = text => String(text || '').split(/\r?\n|\r/).map(line => line.trim()).filter(Boolean).slice(-3).join(' · ');
  async function installTool(target) {
    if (state.installing) return;
    state.installing = target; renderPlatforms();
    const name = target === 'python' ? 'Python' : 'pymobiledevice3';
    status(`Đang cài ${name}… Có thể mất vài phút, đừng đóng Devkit. Log chi tiết ở Lịch sử thao tác.`);
    let message = '', kind = 'success';
    try {
      let job = await api('/perf/tools/install', { method: 'POST', body: JSON.stringify({ target }) });
      while (job.status === 'running') {
        await new Promise(resolve => setTimeout(resolve, 1500));
        job = (await api('/jobs')).find(item => item.id === job.id) || { status: 'error', output: 'Không tìm thấy tác vụ cài đặt.' };
      }
      if (job.status === 'success') message = target === 'python' ? 'Đã cài Python. Bấm Cài pymobiledevice3 để làm bước tiếp theo.' : 'Đã cài pymobiledevice3. Cắm iPhone/iPad và bấm Kiểm tra lại nếu chưa thấy thiết bị.';
      else { message = `Cài ${name} chưa thành công: ${lastLines(job.output) || 'không rõ lý do'}. Xem log ở Lịch sử thao tác.`; kind = 'error'; }
    } catch (error) { message = errorMessage(error); kind = 'error'; }
    state.installing = null;
    await loadDevices();
    if (kind === 'success' && target === 'pmd3' && state.platforms.some(entry => entry.devices.length)) return;
    status(message, kind);
  }
  function resetSelection() {
    Object.assign(state, { selected: null, check: null, apps: [], process: null });
    $('#perf-device-panel').hidden = true; $('#perf-app-panel').hidden = true; updateStart();
  }

  // ---- Step 2: device conditions and capabilities --------------------------------
  async function selectDevice(platform, id) {
    const entry = state.platforms.find(item => item.platform === platform), device = entry?.devices.find(item => item.id === id);
    if (!device) return;
    Object.assign(state, { selected: { platform, id, device }, check: null, apps: [], process: null });
    renderPlatforms();
    $('#perf-device-panel').hidden = false; $('#perf-app-panel').hidden = true;
    $('#perf-device-title').textContent = [device.name || device.model, device.osVersion?.startsWith(entry.label) ? device.osVersion : `${entry.label} ${device.osVersion || ''}`.trim(), device.shortId].filter(Boolean).join(' · ');
    $('#perf-conditions').innerHTML = '<p class="perf-empty">Đang kiểm tra thiết bị…</p>';
    $('#perf-capabilities tbody').innerHTML = '';
    updateStart();
    try {
      const check = await api(`/perf/check?platform=${encodeURIComponent(platform)}&device=${encodeURIComponent(id)}`);
      if (state.selected?.id !== id) return;
      state.check = check;
      $('#perf-conditions').innerHTML = (check.conditions || []).map(checkMarkup).join('') || '<p class="perf-empty">Không có điều kiện cần kiểm tra.</p>';
      $('#perf-capabilities tbody').innerHTML = Object.entries(check.capabilities || {}).sort(([a], [b]) => metricOrder(a) - metricOrder(b)).map(([metric, capability]) => `<tr><td><strong>${esc(metricLabel(metric))}</strong><br><code>${esc(metric)}</code></td><td><span class="perf-status ${esc(capability.status)}">${esc(CAPABILITY[capability.status] || capability.status)}</span></td><td>${esc(capability.scope)}</td><td>${esc(capability.unit)}</td><td>${esc([capability.source, capability.reason].filter(Boolean).join(' · '))}</td></tr>`).join('');
      if (!check.ready) { status(check.message || 'Thiết bị chưa đủ điều kiện. Làm theo hướng dẫn rồi bấm Thử lại.', 'warning'); return; }
      if (!hasMinimumMetric()) status('Thiết bị không hỗ trợ CPU hoặc bộ nhớ nên chưa thể đo.', 'warning');
      if (check.capabilities?.['display.fps']?.status === 'unsupported') status('FPS không khả dụng trên thiết bị này. Phiên đo sẽ chạy ở chế độ thiếu FPS (chỉ CPU và bộ nhớ).', 'warning');
      $('#perf-app-panel').hidden = false;
      await loadApps();
    } catch (error) {
      if (state.selected?.id !== id) return;
      $('#perf-conditions').innerHTML = checkMarkup({ status: 'fail', label: 'Không kiểm tra được thiết bị', message: errorMessage(error) });
    }
  }
  const hasMinimumMetric = () => MIN_METRICS.some(metric => ['supported', 'unknown'].includes(state.check?.capabilities?.[metric]?.status));

  // ---- Step 3: app and process -------------------------------------------------
  async function loadApps() {
    const { platform, id } = state.selected;
    $('#perf-app-select').replaceChildren(new Option('Đang tải danh sách ứng dụng…', ''));
    try {
      const { apps } = await api(`/perf/apps?platform=${encodeURIComponent(platform)}&device=${encodeURIComponent(id)}`);
      if (state.selected?.id !== id) return;
      state.apps = apps.sort((a, b) => String(a.name || a.bundleId).localeCompare(String(b.name || b.bundleId), 'vi'));
      renderApps(store.get('perfBundle', 'com.amanotes.pamadancingroad'));
    } catch (error) { $('#perf-app-select').replaceChildren(new Option('Không tải được danh sách ứng dụng', '')); status(errorMessage(error), 'error'); }
  }
  function renderApps(preferred = $('#perf-app-select').value) {
    const query = $('#perf-app-search').value.trim().toLocaleLowerCase('vi');
    const matches = state.apps.filter(app => !query || `${app.name} ${app.bundleId}`.toLocaleLowerCase('vi').includes(query));
    const select = $('#perf-app-select');
    select.replaceChildren(new Option(matches.length ? 'Chọn ứng dụng' : 'Không có ứng dụng phù hợp', ''));
    for (const app of matches) select.add(new Option(`${app.name || app.bundleId} — ${app.bundleId}${app.version ? ` · ${app.version}${app.build ? ` (${app.build})` : ''}` : ''}`, app.bundleId));
    if (matches.some(app => app.bundleId === preferred)) select.value = preferred;
    if (select.value) resolveProcess(); else { state.process = null; $('#perf-process').innerHTML = ''; updateStart(); }
  }
  async function resolveProcess() {
    const bundle = $('#perf-app-select').value, selected = state.selected;
    state.process = null; updateStart();
    if (!bundle || !selected) { $('#perf-process').innerHTML = ''; return; }
    store.set('perfBundle', bundle);
    $('#perf-process').innerHTML = '<p class="json-status">Đang tìm process của ứng dụng…</p>';
    try {
      const process = await api(`/perf/resolve?platform=${encodeURIComponent(selected.platform)}&device=${encodeURIComponent(selected.id)}&bundle=${encodeURIComponent(bundle)}`);
      if (state.selected !== selected || $('#perf-app-select').value !== bundle) return;
      state.process = { ...process, bundleId: bundle };
      $('#perf-process').innerHTML = `<p class="json-status success">Đang chạy · PID <strong>${esc(process.pid)}</strong>${process.version ? ` · phiên bản ${esc(process.version)}${process.build ? ` (${esc(process.build)})` : ''}` : ''}</p>`;
    } catch (error) {
      if (state.selected !== selected) return;
      const notRunning = error.data?.code === 'APP_NOT_RUNNING';
      $('#perf-process').innerHTML = `<p class="json-status ${notRunning ? 'warning' : 'error'}">${esc(notRunning ? 'Ứng dụng chưa chạy trên thiết bị. Mở ứng dụng trên điện thoại rồi bấm "Kiểm tra lại ứng dụng".' : errorMessage(error))}</p>`;
    } finally { updateStart(); }
  }
  function updateStart() {
    const ready = !!(state.selected && state.check?.ready && hasMinimumMetric() && state.process && !state.live && !state.starting);
    $('#perf-start').disabled = !ready;
    $('#perf-resolve').disabled = !$('#perf-app-select').value;
  }
  async function start() {
    if ($('#perf-start').disabled) return;
    state.starting = true; updateStart();
    try {
      await ensureLocalSession();
      const snapshot = await api('/perf/start', { method: 'POST', body: JSON.stringify({ platform: state.selected.platform, device: state.selected.id, bundle: state.process.bundleId, note: $('#perf-note').value, logs: $('#perf-logs-enabled').checked }) });
      toast('Đã bắt đầu đo. Giữ điện thoại kết nối trong suốt phiên.');
      applySnapshot(snapshot); schedulePoll();
    } catch (error) { toast(errorMessage(error), true); }
    finally { state.starting = false; updateStart(); }
  }

  // ---- Live session --------------------------------------------------------
  function applySnapshot(snapshot) {
    if (!snapshot.active) {
      if (state.live) {
        const ended = snapshot.lastEnded;
        state.live = null; liveLogs.reset();
        showMode();
        if (ended) {
          toast(`Phiên đo đã kết thúc: ${END_REASON[ended.endReason] || ended.endReason}.${ended.error ? ' ' + ended.error.message : ''}`, ended.status !== 'completed');
          setTab('history'); openDetail(ended.id);
        }
      }
      showMode(); return;
    }
    const session = snapshot.session;
    if (!state.live || state.live.id !== session.id) { state.live = { id: session.id, series: new Map(), events: [], afterSeq: 0, afterEvent: 0 }; liveLogs.reset(); }
    const live = state.live;
    live.session = session; live.metrics = snapshot.metrics; live.error = snapshot.error;
    for (const sample of snapshot.samples) {
      if (sample.seq <= live.afterSeq) continue;
      if (!live.series.has(sample.metric)) live.series.set(sample.metric, []);
      live.series.get(sample.metric).push({ t: sample.elapsedMs, v: sample.value, unit: sample.unit });
      live.afterSeq = sample.seq;
    }
    for (const event of snapshot.events) if (event.id > live.afterEvent) { live.events.push(event); live.afterEvent = event.id; }
    const keepFrom = session.elapsedMs - 300000;
    for (const points of live.series.values()) while (points.length && points[0].t < keepFrom) points.shift();
    if (live.events.length > 1000) live.events.splice(0, live.events.length - 1000);
    showMode(); renderLive(); liveLogs.update(snapshot.logs);
  }
  function renderLive() {
    const live = state.live; if (!live) return;
    const session = live.session, [badgeClass, badgeText] = LIVE_STATE[session.state] || LIVE_STATE.recording;
    $('#perf-live-title').textContent = `Đang đo ${session.appName || session.bundleId}`;
    if (session.origin === 'mcp') $('#perf-live-title').insertAdjacentHTML('beforeend', ' <span class="origin-badge" title="Phiên do agent bắt đầu qua MCP">MCP</span>');
    $('#perf-live-meta').textContent = [session.deviceName || session.deviceModel, session.osVersion, `PID ${session.pid}`, session.bundleId, `bắt đầu ${dateTime(session.startedAt)}`].filter(Boolean).join(' · ');
    $('#perf-live-badge').className = `perf-badge ${badgeClass}`; $('#perf-live-badge').textContent = badgeText;
    $('#perf-timer').textContent = clock(session.elapsedMs);
    $('#perf-mode').textContent = `Đang ghi ${session.appName || session.bundleId}`;
    $('#perf-stop').disabled = session.state === 'finalizing';
    if (live.error) status(live.error.message, 'error');
    else if (session.state === 'degraded') status('Đang mất dữ liệu từ thiết bị. Kiểm tra cáp USB và màn hình điện thoại; Devkit sẽ chờ kết nối lại.', 'warning');
    else status('');
    const metrics = Object.entries(live.metrics).sort(([a], [b]) => metricOrder(a) - metricOrder(b));
    const unavailable = Object.entries(session.capabilities || {}).filter(([metric, capability]) => capability.status === 'unsupported' && !live.metrics[metric]);
    $('#perf-cards').innerHTML = metrics.map(([metric, item]) => {
      const unit = item.unit || METRIC_INFO[metric]?.unit;
      const value = item.count ? displayValue(metric, item.last, unit) : 'Chưa có dữ liệu';
      const note = metric === 'display.fps' ? 'FPS của màn hình (display), không khẳng định là FPS riêng của game.' : metric === 'surface.fps' ? 'FPS của layer app đang vẽ (game, hoặc quảng cáo khi quảng cáo che game). Xem sự kiện "Đang đo khung hình của …".' : metric === 'process.cpu' && item.label ? `Quy ước CPU gốc: ${item.label}` : '';
      return `<article class="perf-card ${metricClass(metric)}${item.stale ? ' stale' : ''}"><h3><span>${esc(metricLabel(metric))}</span>${item.stale ? '<span class="perf-stale-label">Mất dữ liệu</span>' : `<span>${esc(item.quality || '')}</span>`}</h3><strong class="perf-value">${esc(value)}</strong>${item.stale && item.count ? `<p class="perf-card-note">Giá trị cuối lúc ${clock(item.lastElapsedMs)}, không phải số live.</p>` : ''}<dl><dt>Trung bình</dt><dd>${esc(item.count ? displayValue(metric, item.mean, unit) : 'N/A')}</dd><dt>Đỉnh</dt><dd>${esc(item.count ? displayValue(metric, item.max, unit) : 'N/A')}</dd><dt>Số mẫu</dt><dd>${esc(item.count)}</dd></dl>${note ? `<p class="perf-card-note">${esc(note)}</p>` : ''}</article>`;
    }).join('') + unavailable.map(([metric, capability]) => `<article class="perf-card ${metricClass(metric)} stale"><h3><span>${esc(metricLabel(metric))}</span></h3><strong class="perf-value">N/A</strong><p class="perf-card-note">${esc(capability.reason || 'Thiết bị không hỗ trợ metric này.')}</p></article>`).join('');
    const windowMs = Number($('#perf-window').value) * 1000, to = Math.max(session.elapsedMs, windowMs), from = to - windowMs;
    const markers = live.events.filter(event => event.type === 'marker').map(event => ({ t: event.elapsedMs, label: event.label }));
    renderTimeline($('#perf-charts'), { startedAt: session.startedAt, from, to, markers, series: timelineSeries(metrics.map(([metric]) => [metric, live.series.get(metric) || []]), { cadence: metric => metricCadence(metric, session.config.intervalMs), stale: metric => !!live.metrics[metric]?.stale }) });
    $('#perf-events').innerHTML = eventItems(live.events);
  }
  function showMode() {
    const recording = !!state.live;
    $('#perf-setup').hidden = recording; $('#perf-live').hidden = !recording;
    if (!recording) $('#perf-mode').textContent = 'Chưa có phiên đang ghi';
    updateStart();
  }
  async function poll() {
    state.pollTimer = null;
    if (!state.visible || state.polling) return;
    state.polling = true;
    try {
      const live = state.live;
      applySnapshot(await api(`/perf/live?after=${live?.afterSeq || 0}&afterEvent=${live?.afterEvent || 0}&afterLog=${live ? liveLogs.lastId : 0}`));
    } catch (error) { if (state.live) status(errorMessage(error), 'error'); }
    finally { state.polling = false; schedulePoll(); }
  }
  function schedulePoll() {
    clearTimeout(state.pollTimer);
    if (state.visible && (state.live || state.tab === 'record')) state.pollTimer = setTimeout(poll, state.live ? 1000 : 4000);
  }
  async function stop() {
    $('#perf-stop').disabled = true;
    try {
      await ensureLocalSession();
      await api('/perf/stop', { method: 'POST', body: '{}' });
      await poll();
    } catch (error) { toast(errorMessage(error), true); $('#perf-stop').disabled = false; }
  }
  async function addMarker() {
    const preset = $('#perf-marker-preset').value, label = preset === '__custom' ? $('#perf-marker-custom').value.trim() : preset;
    if (!label) { toast('Nhập nội dung marker trước khi thêm.', true); $('#perf-marker-custom').focus(); return; }
    try {
      await ensureLocalSession();
      const event = await api('/perf/marker', { method: 'POST', body: JSON.stringify({ label }) });
      toast(`Đã thêm marker "${event.label}" tại ${clock(event.elapsedMs)}.`);
      if (preset === '__custom') $('#perf-marker-custom').value = '';
      await poll();
    } catch (error) { toast(errorMessage(error), true); }
  }

  // ---- History ---------------------------------------------------------------
  function fillFilter(select, entries, label) {
    const current = select.value;
    select.replaceChildren(new Option(`Tất cả ${label}`, ''));
    for (const [value, text] of [...new Map(entries)].sort((a, b) => a[1].localeCompare(b[1], 'vi'))) select.add(new Option(text, value));
    select.value = [...select.options].some(option => option.value === current) ? current : '';
  }
  const buildLabel = meta => meta.appVersion ? `${meta.appVersion}${meta.buildNumber ? ` (${meta.buildNumber})` : ''}` : meta.buildNumber || 'Không rõ';
  async function loadHistory() {
    try {
      const { sessions } = await api('/perf/sessions');
      state.sessions = sessions;
      fillFilter($('#perf-filter-platform'), sessions.map(meta => [meta.platform, meta.platform]), 'nền tảng');
      fillFilter($('#perf-filter-device'), sessions.map(meta => [meta.deviceKey, [meta.deviceName || meta.deviceModel, meta.osVersion].filter(Boolean).join(' · ') || meta.deviceKey]), 'thiết bị');
      fillFilter($('#perf-filter-app'), sessions.map(meta => [meta.bundleId, meta.appName ? `${meta.appName} (${meta.bundleId})` : meta.bundleId]), 'ứng dụng');
      fillFilter($('#perf-filter-build'), sessions.map(meta => [buildLabel(meta), buildLabel(meta)]), 'build');
      renderHistory();
    } catch (error) { status(errorMessage(error), 'error'); }
  }
  function renderHistory() {
    const filters = { platform: $('#perf-filter-platform').value, deviceKey: $('#perf-filter-device').value, bundleId: $('#perf-filter-app').value };
    const build = $('#perf-filter-build').value;
    const rows = state.sessions.filter(meta => Object.entries(filters).every(([key, value]) => !value || meta[key] === value) && (!build || buildLabel(meta) === build));
    $('#perf-session-rows').innerHTML = rows.map(meta => `<tr data-session="${esc(meta.id)}" tabindex="0" class="${state.detail?.meta.id === meta.id ? 'selected' : ''}"><td>${esc(dateTime(meta.startedAt))}</td><td><strong>${esc(meta.appName || meta.bundleId)}</strong>${meta.origin === 'mcp' ? '<span class="origin-badge" title="Phiên do agent tạo qua MCP">MCP</span>' : ''}<br><small>${esc(meta.bundleId)}</small></td><td>${esc(buildLabel(meta))}</td><td>${esc([meta.deviceName || meta.deviceModel, meta.osVersion].filter(Boolean).join(' · '))} <span class="perf-tag${meta.platform === 'mock' ? ' mock' : ''}">${esc(meta.platform)}</span></td><td>${esc(meta.durationMs ? clock(meta.durationMs) : '—')}</td><td><span class="perf-status ${esc(meta.status)}">${esc(SESSION_STATUS[meta.status] || meta.status)}</span></td></tr>`).join('') || `<tr><td colspan="6" class="perf-empty">${state.sessions.length ? 'Không có phiên phù hợp bộ lọc.' : 'Chưa có phiên đo nào được lưu.'}</td></tr>`;
  }
  async function openDetail(id) {
    try {
      const data = await api(`/perf/session?id=${encodeURIComponent(id)}`);
      state.detail = data; renderHistory();
      const meta = data.meta;
      const durationMs = meta.durationMs ?? (data.samples.at(-1)?.elapsedMs || 0);
      const summary = meta.summary || summarizeSession({ samples: data.samples, durationMs, cadenceMs: meta.config?.intervalMs || 1000, capabilities: meta.capabilities });
      $('#perf-detail').hidden = false;
      $('#perf-detail-title').textContent = `${meta.appName || meta.bundleId} · ${SESSION_STATUS[meta.status] || meta.status}`;
      $('#perf-detail-meta').textContent = [dateTime(meta.startedAt), `thời lượng ${clock(durationMs)}`, meta.deviceName || meta.deviceModel, meta.osVersion, `build ${buildLabel(meta)}`, meta.endReason && `kết thúc: ${END_REASON[meta.endReason] || meta.endReason}`, meta.platform === 'mock' && 'DỮ LIỆU MÔ PHỎNG'].filter(Boolean).join(' · ');
      $('#perf-detail-note').hidden = !meta.note && !meta.error;
      $('#perf-detail-note').textContent = [meta.note && `Kịch bản: ${meta.note}`, meta.error?.message].filter(Boolean).join(' · ');
      $('#perf-export-csv').href = `/api/perf/export?id=${encodeURIComponent(meta.id)}&format=csv`;
      $('#perf-export-json').href = `/api/perf/export?id=${encodeURIComponent(meta.id)}&format=json`;
      $('#perf-delete').disabled = meta.status === 'recording' && state.live?.id === meta.id;
      $('#perf-summary tbody').innerHTML = Object.entries(summary).sort(([a], [b]) => metricOrder(a) - metricOrder(b)).map(([metric, item]) => item.validCount ? `<tr><td><strong>${esc(metricLabel(metric))}</strong></td><td>${item.validCount}</td><td>${(item.coverage * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%</td>${['min', 'mean', 'median', 'p95', 'max'].map(key => `<td>${esc(displayValue(metric, item[key], item.unit))}</td>`).join('')}</tr>` : `<tr><td><strong>${esc(metricLabel(metric))}</strong></td><td>0</td><td colspan="6">N/A · ${esc(item.unavailable || 'Không có mẫu hợp lệ')}</td></tr>`).join('') || '<tr><td colspan="8" class="perf-empty">Phiên không có mẫu.</td></tr>';
      const byMetric = new Map();
      for (const sample of data.samples) { if (!byMetric.has(sample.metric)) byMetric.set(sample.metric, []); byMetric.get(sample.metric).push({ t: sample.elapsedMs, v: sample.value, unit: sample.unit }); }
      const markers = data.events.filter(event => event.type === 'marker').map(event => ({ t: event.elapsedMs, label: event.label }));
      const lastT = Math.max(0, ...[...byMetric.values()].map(points => points.at(-1)?.t || 0));
      if (byMetric.size) renderTimeline($('#perf-detail-charts'), { startedAt: meta.startedAt, from: 0, to: Math.max(durationMs, lastT, 1000), markers, series: timelineSeries([...byMetric], { cadence: metric => metricCadence(metric, meta.config?.intervalMs || 1000) }) });
      else $('#perf-detail-charts').innerHTML = '<p class="perf-empty">Phiên không có mẫu để vẽ biểu đồ.</p>';
      const insights = sessionInsights({ samples: data.samples, durationMs, events: data.events });
      $('#perf-insights').hidden = !insights.length;
      $('#perf-insights ul').innerHTML = insights.map(item => `<li class="${esc(item.kind)}"><span class="perf-insight-mark" aria-hidden="true">${item.kind === 'warning' ? '!' : item.kind === 'notice' ? 'i' : '✓'}</span><span>${esc(item.text)}</span></li>`).join('');
      $('#perf-detail-events').innerHTML = eventItems(data.events);
      savedLogs.open(meta);
    } catch (error) { toast(errorMessage(error), true); }
  }
  async function openFolder(button, id) {
    button.disabled = true;
    try { await ensureLocalSession(); await api('/perf/open-folder', { method: 'POST', body: JSON.stringify({ id }) }); }
    catch (error) { toast(errorMessage(error), true); }
    finally { button.disabled = false; }
  }
  async function removeDetail() {
    const meta = state.detail?.meta; if (!meta) return;
    if (!confirm(`Xóa phiên đo ${meta.appName || meta.bundleId} lúc ${dateTime(meta.startedAt)}? Dữ liệu sẽ bị xóa khỏi máy và không khôi phục được.`)) return;
    try {
      await ensureLocalSession();
      await api(`/perf/session?id=${encodeURIComponent(meta.id)}`, { method: 'DELETE' });
      state.detail = null; $('#perf-detail').hidden = true;
      toast('Đã xóa phiên đo.'); await loadHistory();
    } catch (error) { toast(errorMessage(error), true); }
  }

  // ---- Tabs and wiring ----------------------------------------------------------
  function setTab(tab) {
    state.tab = tab;
    for (const button of document.querySelectorAll('[data-perf-tab]')) { const active = button.dataset.perfTab === tab; button.classList.toggle('active', active); button.setAttribute('aria-selected', String(active)); }
    $('#perf-record').hidden = tab !== 'record'; $('#perf-history').hidden = tab !== 'history';
    if (tab === 'history') { status(''); loadHistory(); }
    else if (!state.live) loadDevices();
    schedulePoll();
  }
  for (const button of document.querySelectorAll('[data-perf-tab]')) button.onclick = () => setTab(button.dataset.perfTab);
  $('#perf-refresh').onclick = () => loadDevices();
  $('#perf-recheck').onclick = () => state.selected && selectDevice(state.selected.platform, state.selected.id);
  $('#perf-platforms').addEventListener('click', event => {
    const copyButton = event.target.closest('[data-copy-text]'); if (copyButton) { copy(copyButton.dataset.copyText); return; }
    const installButton = event.target.closest('[data-perf-install]'); if (installButton) { installTool(installButton.dataset.perfInstall); return; }
    const device = event.target.closest('[data-device-id]'); if (device) selectDevice(device.dataset.devicePlatform, device.dataset.deviceId);
  });
  $('#perf-conditions').addEventListener('click', event => { const button = event.target.closest('[data-copy-text]'); if (button) copy(button.dataset.copyText); });
  $('#perf-app-search').oninput = () => renderApps();
  $('#perf-app-select').onchange = () => resolveProcess();
  $('#perf-resolve').onclick = () => resolveProcess();
  $('#perf-start').onclick = start;
  $('#perf-stop').onclick = stop;
  $('#perf-marker-preset').onchange = () => { const custom = $('#perf-marker-preset').value === '__custom'; $('#perf-marker-custom').hidden = !custom; if (custom) $('#perf-marker-custom').focus(); };
  $('#perf-marker-add').onclick = addMarker;
  $('#perf-marker-custom').onkeydown = event => { if (event.key === 'Enter') addMarker(); };
  $('#perf-charts').addEventListener('timeline-select', event => liveLogs.goTo(event.detail.t));
  $('#perf-detail-charts').addEventListener('timeline-select', event => savedLogs.goTo(event.detail.t));
  $('#perf-window').onchange = () => renderLive();
  $('#perf-history-refresh').onclick = () => loadHistory();
  for (const id of ['#perf-filter-platform', '#perf-filter-device', '#perf-filter-app', '#perf-filter-build']) $(id).onchange = renderHistory;
  $('#perf-session-rows').addEventListener('click', event => { const row = event.target.closest('[data-session]'); if (row) openDetail(row.dataset.session); });
  $('#perf-session-rows').addEventListener('keydown', event => { const row = event.target.closest('[data-session]'); if (row && event.key === 'Enter') openDetail(row.dataset.session); });
  $('#perf-open-root').onclick = event => openFolder(event.currentTarget);
  $('#perf-open-session').onclick = event => state.detail && openFolder(event.currentTarget, state.detail.meta.id);
  $('#perf-delete').onclick = removeDetail;

  return {
    async show() {
      if (state.visible) return;
      state.visible = true;
      try { applySnapshot(await api('/perf/live')); } catch (error) { status(errorMessage(error), 'error'); }
      if (state.tab === 'history') loadHistory(); else if (!state.live) loadDevices();
      schedulePoll();
    },
    hide() { state.visible = false; liveLogs.collapse(); savedLogs.collapse(); clearTimeout(state.pollTimer); state.pollTimer = null; }
  };
}
