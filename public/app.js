import { initJSONFormatter } from './json-ui.js';
import { initConfigEditor } from './config-ui.js';
import { initMcpSettings } from './mcp-ui.js';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get(key, fallback = '') { try { return localStorage.getItem(`devkit.${key}`) ?? fallback; } catch { return fallback; } }, set(key, value) { try { localStorage.setItem(`devkit.${key}`, value); } catch {} } };
const webMode = !(['localhost', '127.0.0.1'].includes(location.hostname) && location.protocol === 'http:');
const localDisconnectedMessage = 'Không tìm thấy Devkit đang chạy. Mở lại ứng dụng Devkit (.exe trên Windows, .app trên Mac) và bấm Mở Devkit, hoặc chạy npm start nếu dùng mã nguồn. Giữ ứng dụng chạy trong khi gửi file.';
const localOnlyMessage = 'Tính năng này cần bản local. Chạy npm start trên máy tính rồi mở http://localhost:3210.';
const state = { token: '', settings: {}, settingsLoaded: false, status: null, jobs: [], view: 'overview', filter: 'all', file: null, pending: false, uploading: false, selectedJob: null, online: false, jobsLoaded: false, debugRequest: 0 };
const mobileNav = matchMedia('(max-width:760px)');
function syncSidebar() {
  const open = $('#sidebar').classList.contains('open');
  $('#sidebar').inert = mobileNav.matches && !open;
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
  $('#menu-toggle').setAttribute('aria-controls', 'sidebar');
}
mobileNav.addEventListener('change', syncSidebar);
const views = {
  overview: ['Tổng quan', 'Hôm nay, bạn cần làm gì', 'Chọn công cụ phù hợp. Hướng dẫn đã có sẵn để bạn dễ dàng làm theo.', 'grid'],
  debug: ['Firebase DebugView', 'Firebase DebugView', 'Nhập mã ứng dụng, chọn điện thoại và bật theo dõi. Bạn có thể xem sự kiện trong Firebase DebugView.', 'bug'],
  symbols: ['Crashlytics Symbols', 'Crashlytics Symbols', 'Gửi file symbols lên Firebase Crashlytics để thông tin báo lỗi hiển thị đầy đủ, dễ kiểm tra.', 'upload'],
  monitor: ['Android Monitor', 'Android Monitor', 'Mở Android Monitor đã cài trên máy để theo dõi điện thoại đang kết nối.', 'monitor'],
  perf: ['Check performance', 'Check performance', 'Đo CPU, bộ nhớ và FPS trên iPhone hoặc Android thật mà không cần mở Xcode. Lưu phiên và xuất CSV/JSON.', 'gauge'],
  json: ['JSON Formatter', 'JSON Formatter', 'Ba góc nhìn cho cùng một nội dung: JSON gốc, bản định dạng và thông tin dễ đọc.', 'code'],
  csv: ['CSV Viewer', 'CSV Viewer', 'Mở file CSV, tìm nội dung và sắp xếp dữ liệu trong một bảng rõ ràng.', 'table'],
  config: ['Config Editor', 'Config Editor', 'Sửa file cấu hình của Claude Code và Codex trên máy này. Định dạng được kiểm tra trước khi lưu.', 'sliders'],
  mcp: ['MCP Server', 'MCP cho Claude Code & Codex', 'Kết nối agent AI trên máy này với Devkit và xem các tool agent dùng được.', 'spark'],
  rc: ['RC Sandbox', 'RC Sandbox', 'Soạn thử condition và A/B test Remote Config của Dancing Road mà không đụng vào Firebase, rồi gửi sang máy test.', 'flask'],
  history: ['Lịch sử hoạt động', 'Những việc bạn đã thực hiện', 'Xem lại các thao tác và chọn một hoạt động để đọc kết quả chi tiết.', 'clock'],
  devices: ['Thiết bị kết nối', 'Điện thoại đã sẵn sàng chưa', 'Kết nối điện thoại Android bằng cáp USB. Các thiết bị được tìm thấy sẽ xuất hiện bên dưới.', 'phone'],
  settings: ['Cài đặt', 'Mọi thứ theo ý bạn', 'Các công cụ được tự động tìm trên máy. Bạn chỉ cần thay đổi cài đặt khi cần.', 'settings']
};

function toast(message, error = false) {
  const node = document.createElement('div'); node.className = `toast${error ? ' error' : ''}`;
  node.innerHTML = `${icon(error ? 'help' : 'check')}<span class="toast-message">${escape(message)}</span><button aria-label="Đóng thông báo">${icon('x')}</button>`;
  node.querySelector('button').onclick = () => node.remove(); $('#toasts').append(node);
  setTimeout(() => node.remove(), error ? 11000 : 5500);
}
async function api(route, options = {}) {
  if (webMode) throw new Error(localOnlyMessage);
  let response;
  try {
    response = await fetch(`/api${route}`, { ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), 'X-Devkit-Token': state.token, ...options.headers } });
  } catch {
    setConnection(false);
    throw new Error(localDisconnectedMessage);
  }
  if (!response.headers.get('content-type')?.includes('application/json')) { setConnection(false); throw new Error(localDisconnectedMessage); }
  const result = await response.json(); if (!response.ok) throw Object.assign(new Error(result.error || 'Không thực hiện được thao tác.'), { status: response.status, data: result }); return result;
}
async function ensureLocalSession() {
  // Refresh the session before a command; the desktop backend may have restarted
  // while this tab and the selected ZIP were kept open.
  const session = await api('/session', { signal: AbortSignal.timeout(5000) });
  if (typeof session.token !== 'string' || !/^[a-f0-9]{64}$/.test(session.token)) {
    setConnection(false); throw new Error(localDisconnectedMessage);
  }
  state.token = session.token;
  setConnection(true);
  return session;
}
function setConnection(online) {
  state.online = online;
  $('#local-connection-notice').hidden = webMode || online;
  $('#connection-text').textContent = webMode ? 'Chế độ web' : online ? 'Đã kết nối' : 'Mất kết nối';
  $('#local-status').textContent = webMode ? 'JSON & CSV đã sẵn sàng' : online ? 'Ứng dụng đã sẵn sàng' : 'Chưa kết nối được ứng dụng';
  for (const element of ['#sidebar-dot', '#connection-dot']) $(element).classList.toggle('error', !webMode && !online);
}

function setupWebMode() {
  document.body.classList.add('web-mode');
  setConnection(false);
  $('#runtime-location').textContent = 'Trong trình duyệt';
  $('#hero-start').innerHTML = `Mở JSON Formatter${icon('arrow')}`;
  $('#hero .hero-content>p').textContent = 'Đọc JSON và CSV ngay trong trình duyệt. Các công cụ Firebase và Android có trong bản local.';
  for (const name of ['debug', 'symbols', 'monitor', 'config', 'rc', 'perf']) {
    const card = $(`[data-tool="${name}"]`);
    card.querySelector('.category-tag').textContent = 'Cần bản local';
  }
  $('#config-files').innerHTML = '<p class="json-empty">Config Editor cần bản local để đọc và ghi file trên máy của bạn.</p>';
  $('#config-home').textContent = localOnlyMessage;
  $('#rc-gate-error').textContent = localOnlyMessage;
  $('#rc-enter').disabled = true;
  $('#perf-status').textContent = localOnlyMessage; $('#perf-status').className = 'json-status warning';
  $('#perf-view button, #perf-view input, #perf-view select, #perf-view textarea').forEach(control => { control.disabled = true; control.title = localOnlyMessage; });
  const localControls = '#debug-enable, #debug-disable, #upload-symbols, #open-monitor, #clear-history, #refresh-devices, #device-page-refresh, #device-select, #dropzone, #symbols-file, #monitor-elevated, #settings-form input, #settings-form button';
  $$(localControls).forEach(control => { control.disabled = true; control.title = localOnlyMessage; });
  $('#device-select').replaceChildren(new Option('Thiết bị có trong bản local', ''));
  $('#debug-state').innerHTML = `<span class="dot muted"></span><span>Mở bản local để bật/tắt DebugView trên điện thoại.</span>`;
  for (const name of ['adb', 'firebase', 'monitor']) $(`#env-${name}`).textContent = 'Cần bản local';
  $('#device-list').innerHTML = `<div class="device-empty"><span class="tool-icon icon-lime">${icon('phone')}</span><h3>Kết nối thiết bị trong bản local</h3><p>Bản web không truy cập ADB trên máy tính. Mở devkit tại localhost để xem các thiết bị đã kết nối.</p></div>`;
  $('#devices-view .info-callout').hidden = true;
  $('#empty-activity strong').textContent = 'Lịch sử nằm trong bản local';
  $('#empty-activity p').textContent = 'Mở devkit trên máy đã chạy công cụ để xem lịch sử. JSON và CSV trên web không lưu nội dung vào lịch sử.';
  $('#settings-view .panel-heading p').textContent = 'Đường dẫn công cụ và cài đặt môi trường được quản lý trong bản local trên từng máy tính.';
  $('.settings-footer>span').innerHTML = `${icon('shield')}Mở bản local để xem và lưu cài đặt`;
  updateBusy();
}

let rcSandbox;
async function openRcSandbox() {
  if (rcSandbox || webMode) return;
  rcSandbox = true;
  try {
    await ensureLocalSession();
    const { initRcSandbox } = await import('./rc-sandbox-ui.js');
    initRcSandbox({ toast, getToken: () => state.token });
  } catch (error) {
    rcSandbox = false;
    $('#rc-gate-error').textContent = error.message;
  }
}

let perfMonitor;
function openPerfMonitor() {
  if (webMode) return;
  perfMonitor ||= import('./perf-ui.js').then(({ initPerfMonitor }) => initPerfMonitor({ api, toast, copy, ensureLocalSession, store })).catch(error => {
    perfMonitor = null;
    $('#perf-status').textContent = 'Chưa nạp được công cụ đo hiệu năng. Hãy khởi động lại Devkit rồi tải lại trang. (' + error.message + ')';
    $('#perf-status').className = 'json-status error';
  });
  perfMonitor.then(monitor => { if (monitor && state.view === 'perf') monitor.show(); });
}
let csvViewer;
function openCSVViewer() {
  if (csvViewer) return;
  csvViewer = import('./csv-ui.js').then(({ initCSVViewer }) => initCSVViewer({ toast, copy })).catch(() => {
    csvViewer = null;
    $('#csv-status').textContent = webMode ? 'Chưa nạp được công cụ CSV. Hãy tải lại trang hoặc kiểm tra kết nối mạng.' : 'Chưa nạp được công cụ CSV. Hãy khởi động lại Node rồi tải lại trang để cập nhật các file mới.';
    $('#csv-status').className = 'json-status error';
  });
}
function setNavGroup(group, open) { group.classList.toggle('collapsed', !open); group.querySelector('.nav-group-label').setAttribute('aria-expanded', String(open)); }
function navigate(view, scroll = true) {
  if (!views[view]) view = 'overview';
  if (state.view === 'config' && view !== 'config' && !configEditor.confirmLeave()) { if (location.hash !== '#config') history.replaceState(null, '', '#config'); return; }
  state.view = view;
  const [label, title, description] = views[view];
  $('#breadcrumb').textContent = label;
  const punctuation = ['overview', 'devices'].includes(view) ? '?' : ['history', 'settings'].includes(view) ? '.' : '';
  $('#page-title').innerHTML = `${escape(title)}${punctuation ? `<span class="title-dot">${punctuation}</span>` : ''}`;
  $('#page-description').textContent = description;
  document.title = `${label} — devkit`;
  $$('.nav-item').forEach(button => { button.classList.toggle('active', button.dataset.view === view); if (button.dataset.view === view) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); });
  // Reached from search or a card: show where the page sits in the menu.
  const group = $$('.nav-item').find(button => button.dataset.view === view)?.closest('.nav-group');
  if (group) setNavGroup(group, true);
  $('#web-mode-notice').hidden = !webMode || ['json', 'csv'].includes(view);
  $('#hero').hidden = view !== 'overview';
  $('#tools-section').hidden = !['overview', 'debug', 'symbols', 'monitor'].includes(view);
  $('#tools-tabs').hidden = view !== 'overview';
  $('.tools-section .section-heading').hidden = view !== 'overview';
  $('#tools-grid').classList.toggle('single-tool', view !== 'overview');
  $('#json-view').hidden = view !== 'json';
  $('#csv-view').hidden = view !== 'csv';
  $('#config-view').hidden = view !== 'config';
  $('#rc-view').hidden = view !== 'rc';
  if (view === 'rc') openRcSandbox();
  if (view === 'config') configEditor.show();
  if (view === 'csv') openCSVViewer();
  $('#perf-view').hidden = view !== 'perf';
  if (view === 'perf') openPerfMonitor(); else perfMonitor?.then(monitor => monitor?.hide());
  $('#console-panel').hidden = ['json', 'csv', 'config', 'rc', 'perf', 'mcp'].includes(view) || !state.selectedJob;
  $('#devices-view').hidden = view !== 'devices';
  $('#settings-view').hidden = view !== 'settings';
  $('#mcp-view').hidden = view !== 'mcp';
  if (view === 'mcp') mcpSettings.show(); else mcpSettings.hide();
  $('#activity-layout').hidden = ['settings', 'devices', 'json', 'csv', 'config', 'rc', 'perf', 'mcp'].includes(view) || (webMode && view !== 'history');
  $('#activity-layout').classList.toggle('history-mode', view === 'history');
  $('#environment-panel').hidden = webMode || view === 'history';
  $('#all-history').hidden = view === 'history';
  $('#clear-history').hidden = view !== 'history';
  $('#sidebar').classList.remove('open');
  syncSidebar();
  applyFilter(); renderJobs();
  if (location.hash !== `#${view}`) history.replaceState(null, '', `#${view}`);
  if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
}
function applyFilter() {
  $$('.tool-card').forEach(card => { card.hidden = state.view === 'overview' ? state.filter !== 'all' && !card.dataset.category.split(' ').includes(state.filter) : card.dataset.tool !== state.view; });
}
function fillSettings() {
  $('#sdk-root').value = state.settings.sdkRoot || '';
  $('#adb-path').value = state.settings.adbPath || '';
  $('#firebase-path').value = state.settings.firebasePath || '';
  $('#default-app-id').value = state.settings.appId || '';
  $('#pmd3-path').value = state.settings.pmd3Path || '';
  $('#perf-interval').value = state.settings.perf?.intervalMs ?? 1000;
  $('#perf-reconnect').value = state.settings.perf?.reconnectTimeoutMs ?? 30000;
  $('#app-id').value = state.settings.appId || '1:528923424982:android:46195f809d709f94';
}
async function refreshStatus(showMessage = false) {
  if (webMode) return;
  $('#refresh-devices').classList.add('refreshing');
  try {
    const status = await api('/status'); state.status = status; setConnection(true);
    const onMac = status.platform === 'darwin';
    $('#monitor-elevated').closest('label').hidden = onMac;
    if (onMac) $('#monitor-elevated').checked = false;
    $('.monitor-helper').textContent = onMac ? 'Cần SDK Tools cũ có tools/monitor và Java phù hợp với máy Mac.' : 'Windows có thể hỏi bạn xác nhận khi mở công cụ.';
    $('#adb-path').placeholder = onMac ? '/Users/ten-ban/Library/Android/sdk/platform-tools/adb' : 'Ví dụ: C:\\Android\\Sdk\\platform-tools\\adb.exe';
    $('#firebase-path').placeholder = onMac ? '/opt/homebrew/bin/firebase hoặc đường dẫn firebase.js' : 'Đường dẫn đến firebase.cmd hoặc firebase.js';
    const oldSerial = $('#device-select').value || store.get('serial');
    const connected = status.devices.filter(device => device.state === 'device');
    const select = $('#device-select');
    select.replaceChildren();
    if (!connected.length) select.add(new Option(status.tools.adb ? 'Chưa có thiết bị kết nối' : 'Chưa tìm thấy ADB', ''));
    else {
      select.add(new Option('Chọn thiết bị Android', ''));
      for (const device of connected) select.add(new Option(`${device.model} · ${device.serial}`, device.serial));
      select.value = connected.some(device => device.serial === oldSerial) ? oldSerial : connected.length === 1 ? connected[0].serial : '';
    }
    if (select.value) store.set('serial', select.value);
    for (const [name, available] of Object.entries({ adb: !!status.tools.adb && !status.adbError, firebase: !!status.tools.firebase, monitor: !!status.tools.monitor })) {
      const node = $(`#env-${name}`); node.textContent = available ? 'Đã tìm thấy' : name === 'adb' && status.adbError ? 'Không phản hồi' : 'Chưa tìm thấy';
      node.className = `env-value ${available ? 'available' : 'unavailable'}`;
      node.title = status.tools[name] || (name === 'monitor' ? 'Cần Android SDK Tools cũ: tools/monitor.bat trên Windows hoặc tools/monitor trên Mac.' : 'Cấu hình đường dẫn trong Cài đặt.');
    }
    renderDevices(); await readDebugState();
    if (showMessage) toast(status.adbError || (connected.length ? `Đã tìm thấy ${connected.length} thiết bị sẵn sàng.` : !status.tools.adb ? 'Chưa tìm thấy công cụ kết nối điện thoại. Xem phần Cài đặt hoặc Hướng dẫn để được hỗ trợ.' : 'Đã làm mới. Chưa có thiết bị được cấp quyền kết nối.'), !!status.adbError);
  } catch (error) { if (showMessage) toast(error.message, true); }
  finally { $('#refresh-devices').classList.remove('refreshing'); }
}
async function readDebugState() {
  if (webMode) return;
  const requestId = ++state.debugRequest, serial = $('#device-select').value;
  if (!serial) { $('#debug-state').innerHTML = '<span class="dot muted"></span><span>Chọn thiết bị để kiểm tra trạng thái</span>'; return; }
  $('#debug-state').innerHTML = '<span class="dot muted"></span><span>Đang kiểm tra chế độ theo dõi…</span>';
  try {
    const result = await api(`/debug-state?serial=${encodeURIComponent(serial)}`);
    if (requestId !== state.debugRequest) return;
    const enabled = result.packageName && result.packageName !== '.none.';
    $('#debug-state').innerHTML = `<span class="dot${enabled ? '' : ' muted'}"></span><span>${enabled ? `Đang theo dõi: ${escape(result.packageName)}` : 'Chế độ theo dõi đang tắt'}</span>`;
    $('#debug-state').title = enabled ? result.packageName : '';
  } catch (error) { if (requestId === state.debugRequest) $('#debug-state').innerHTML = `<span class="dot error"></span><span>${escape(error.message)}</span>`; }
}
function renderDevices() {
  const devices = state.status?.devices || [];
  $('#device-list').innerHTML = devices.length ? devices.map(device => `<div class="device-item"><span class="tool-icon icon-lime">${icon('phone')}</span><div><h3>${escape(device.model)}</h3><p>${escape(device.serial)}</p></div><span class="device-state ${device.state === 'device' ? '' : 'bad'}">${escape(({ device: 'Sẵn sàng', unauthorized: 'Chưa cấp quyền', offline: 'Offline' })[device.state] || device.state)}</span></div>`).join('') : `<div class="device-empty"><span class="tool-icon icon-lime">${icon('phone')}</span><h3>Chờ một kết nối mới</h3><p>${state.status?.tools.adb ? 'Cắm cáp USB, bật USB debugging và chấp nhận kết nối trên thiết bị.' : 'Chưa tìm thấy công cụ kết nối điện thoại. Mở Cài đặt để chọn công cụ Android SDK, hoặc xem Hướng dẫn để được hỗ trợ.'}</p></div>`;
}
const statusLabel = { success: 'Thành công', running: 'Đang chạy', queued: 'Đang chờ', error: 'Thất bại' };
function jobTitle(job) {
  if (job.type === 'symbols') return 'Gửi file hỗ trợ báo lỗi';
  if (job.type === 'monitor') return 'Mở công cụ theo dõi thiết bị';
  if (job.type === 'debug') return job.title.startsWith('Tắt') ? 'Tắt theo dõi sự kiện' : 'Bật theo dõi sự kiện';
  return job.title;
}
function renderJobs() {
  $('#history-count').textContent = state.jobs.length;
  const jobs = state.view === 'history' ? state.jobs : state.jobs.slice(0, 3);
  $('#empty-activity').hidden = jobs.length > 0;
  $('#activity-rows').innerHTML = jobs.map(job => `<button class="activity-row" data-job="${escape(job.id)}" title="Xem kết quả chi tiết"><span class="activity-title">${icon(({ debug: 'bug', symbols: 'upload', monitor: 'monitor' })[job.type] || 'terminal')}<span>${escape(jobTitle(job))}</span>${job.origin === 'mcp' ? '<span class="origin-badge" title="Do agent thực hiện qua MCP">MCP</span>' : ''}</span><span class="job-status ${escape(job.status)}">${statusLabel[job.status] || 'Không rõ'}</span><time class="job-time" datetime="${escape(job.createdAt)}" title="${escape(new Date(job.createdAt).toLocaleString('vi-VN'))}">${formatTime(job.createdAt)}</time></button>`).join('');
  $$('#activity-rows [data-job]').forEach(button => button.onclick = () => openConsole(button.dataset.job));
  if (state.selectedJob) renderConsole();
  updateBusy();
}
function formatTime(value) {
  const date = new Date(value), today = new Date();
  return date.toDateString() === today.toDateString() ? date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : date.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}
async function refreshJobs() {
  if (webMode) return;
  try {
    const jobs = await api('/jobs');
    const old = new Map(state.jobs.map(job => [job.id, job.status]));
    if (state.jobsLoaded) for (const job of jobs) {
      if (old.get(job.id) === 'running' && job.status !== 'running') {
        toast(`${jobTitle(job)}: ${statusLabel[job.status].toLowerCase()}.${job.status === 'error' ? ' Chọn hoạt động để xem chi tiết.' : ''}`, job.status === 'error');
        if (job.type === 'debug') readDebugState();
      }
    }
    state.jobs = jobs; state.jobsLoaded = true; renderJobs();
  } catch { /* Connection is reported by the status check. */ }
}
function updateBusy() {
  const busy = webMode || state.pending || state.uploading || state.jobs.some(job => job.status === 'running');
  for (const selector of ['#debug-enable', '#debug-disable', '#upload-symbols', '#open-monitor', '#clear-history']) $(selector).disabled = busy;
  $('#dropzone').disabled = webMode || state.uploading;
  $('#app-id').disabled = state.uploading;
}
function openConsole(id, scroll = true) {
  state.selectedJob = id; $('#console-panel').hidden = false; renderConsole();
  if (scroll) $('#console-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function renderConsole() {
  const job = state.jobs.find(job => job.id === state.selectedJob); if (!job) return;
  $('#console-title').textContent = jobTitle(job);
  $('#console-status').className = `job-status ${job.status}`;
  $('#console-status').textContent = statusLabel[job.status] || '';
  $('#console-command').textContent = `$ ${job.command}`;
  const output = $('#console-output'), follow = output.scrollHeight - output.clientHeight - output.scrollTop < 45;
  output.textContent = (job.output || (job.status === 'running' ? 'Đang thực hiện. Bạn chờ một chút nhé…' : 'Không có thông tin trả về.')).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  if (follow) output.scrollTop = output.scrollHeight;
}
async function action(route, data) {
  if (webMode) { toast(localOnlyMessage); return; }
  if (state.pending || state.uploading || state.jobs.some(job => job.status === 'running')) return;
  state.pending = true; updateBusy();
  try {
    await ensureLocalSession();
    const job = await api(route, { method: 'POST', body: JSON.stringify(data) });
    state.jobs.unshift(job); renderJobs(); openConsole(job.id); toast('Đã bắt đầu. Kết quả sẽ được hiển thị bên dưới.');
  } catch (error) { toast(error.message, true); }
  finally { state.pending = false; updateBusy(); }
}
function setFile(file) {
  if (webMode) { toast(localOnlyMessage); return; }
  if (!file) return;
  if (!/\.zip$/i.test(file.name)) { toast('Vui lòng chọn file symbols.zip do nhóm phát triển cung cấp.', true); return; }
  if (file.size > 1024 ** 3) { toast('File vượt quá giới hạn 1 GB.', true); return; }
  if (file.size < 4) { toast('File rỗng hoặc không hợp lệ.', true); return; }
  state.file = file; $('#dropzone').classList.add('has-file');
  $('#file-label').textContent = file.name;
  $('#file-meta').textContent = `${(file.size / 1024 / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} MB · Nhấn để chọn file khác`;
  $('.dropzone-icon').innerHTML = icon('file');
}
async function uploadSymbols() {
  if (webMode) { toast(localOnlyMessage); return; }
  if (!state.file) { toast('Bạn hãy chọn file symbols.zip trước khi nhấn Gửi file.', true); $('#dropzone').focus(); return; }
  const appId = $('#app-id').value.trim();
  if (!/^1:\d+:android:[a-f\d]+$/i.test(appId)) { toast('Mã ứng dụng Firebase chưa đúng. Hãy kiểm tra lại mã hoặc dùng mã mặc định trong Cài đặt.', true); $('#app-id').focus(); return; }
  if (state.pending || state.uploading || state.jobs.some(job => job.status === 'running')) return;
  state.uploading = true; updateBusy(); $('#upload-progress').hidden = false;
  $('#upload-progress-label').textContent = 'Đang kiểm tra kết nối Devkit…';
  $('#upload-progress-bar').value = 0;
  try {
    await ensureLocalSession();
    $('#upload-progress-label').textContent = 'Đang chuẩn bị file trên máy…';
    const job = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest(); xhr.open('POST', `/api/symbols?appId=${encodeURIComponent(appId)}`);
      xhr.timeout = 15 * 60 * 1000; xhr.setRequestHeader('X-Devkit-Token', state.token); xhr.setRequestHeader('Content-Type', 'application/zip');
      xhr.upload.onprogress = event => { if (event.lengthComputable) { const percent = Math.round(event.loaded / event.total * 100); $('#upload-progress-bar').value = percent; $('#upload-progress-label').textContent = percent === 100 ? 'Đang kiểm tra file và chuẩn bị gửi đến Firebase…' : `Đang chuẩn bị file trên máy… ${percent}%`; } };
      xhr.onload = () => { let result; try { result = JSON.parse(xhr.responseText); } catch { reject(new Error('Phản hồi từ backend không hợp lệ.')); return; } if (xhr.status >= 200 && xhr.status < 300) resolve(result); else reject(new Error(result.error || 'Upload không thành công.')); };
      xhr.onerror = () => { setConnection(false); reject(new Error(localDisconnectedMessage)); };
      xhr.ontimeout = () => reject(new Error('Chuyển file vượt quá thời gian chờ.')); xhr.send(state.file);
    });
    state.jobs.unshift(job); renderJobs(); openConsole(job.id); toast('Đang gửi file đến Firebase. Bạn có thể theo dõi kết quả bên dưới.');
  } catch (error) { toast(error.message, true); }
  finally { state.uploading = false; $('#upload-progress').hidden = true; updateBusy(); }
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Đã sao chép. Bạn có thể dán vào nơi cần dùng.'); }
  catch { toast('Chưa sao chép được. Bạn có thể bôi đen phần kết quả rồi sao chép.', true); }
}
function showHelp() { if (!$('#help-dialog').open) $('#help-dialog').showModal(); }
function renderSearch() {
  const query = $('#tool-search').value.toLocaleLowerCase('vi').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('đ', 'd');
  const matches = Object.entries(views).filter(([key, value]) => `${key} ${value[0]} ${value[2]}`.toLocaleLowerCase('vi').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('đ', 'd').includes(query));
  $('#search-results').innerHTML = matches.length ? matches.map(([key, value]) => `<button class="search-result" data-result="${key}">${icon(value[3])}<span>${escape(value[0])}</span>${icon('arrow')}</button>`).join('') : '<div class="search-no-results">Chưa tìm thấy công cụ phù hợp.</div>';
  $$('#search-results button').forEach(button => button.onclick = () => { $('#search-dialog').close(); navigate(button.dataset.result); });
}
function openSearch() { $('#search-dialog').showModal(); $('#tool-search').value = ''; renderSearch(); $('#tool-search').focus(); }

// Sidebar groups are open by default; a group the user closed stays closed next time.
for (const group of $$('.nav-group')) {
  const label = group.querySelector('.nav-group-label');
  if (store.get(`nav.${label.id}`) === 'closed') setNavGroup(group, false);
  label.onclick = () => { const open = group.classList.contains('collapsed'); setNavGroup(group, open); store.set(`nav.${label.id}`, open ? 'open' : 'closed'); };
}
$$('[data-view]').forEach(button => button.onclick = () => navigate(button.dataset.view));
$$('[data-filter]').forEach(button => button.onclick = () => {
  state.filter = button.dataset.filter;
  $$('[data-filter]').forEach(tab => { tab.classList.toggle('active', tab === button); tab.setAttribute('aria-selected', tab === button ? 'true' : 'false'); });
  applyFilter();
});
const dancingRoadPackage = 'com.amanotes.pamadancingroad';
const savedPackage = store.get('package');
let customPackage = savedPackage === dancingRoadPackage ? '' : savedPackage;
function selectDebugProject() {
  const isDancingRoad = $('#debug-project').value === 'dancing-road';
  $('#package-name').value = isDancingRoad ? dancingRoadPackage : customPackage;
  $('#package-name').readOnly = isDancingRoad;
  $('#package-help').textContent = isDancingRoad
    ? 'Mã ứng dụng của Dancing Road đã được điền sẵn. Chọn “Ứng dụng khác” nếu cần đổi mã.'
    : 'Nhập mã ứng dụng cần theo dõi. Bạn có thể hỏi nhóm phát triển để lấy mã.';
}
$('#debug-project').value = store.get('debugProject') === 'custom' || (savedPackage && savedPackage !== dancingRoadPackage) ? 'custom' : 'dancing-road';
selectDebugProject();
$('#debug-project').addEventListener('change', () => {
  selectDebugProject();
  store.set('debugProject', $('#debug-project').value);
  store.set('package', $('#package-name').value);
});
$('#package-name').addEventListener('input', event => {
  customPackage = event.target.value;
  store.set('package', customPackage);
});
$('#device-select').onchange = () => { store.set('serial', $('#device-select').value); readDebugState(); };
$('#debug-enable').onclick = () => {
  const packageName = $('#package-name').value.trim(), serial = $('#device-select').value;
  if (!/^(?:[A-Za-z_][\w]*\.)+[A-Za-z_][\w]*$/.test(packageName)) { toast('Mã ứng dụng chưa đúng định dạng. Ví dụ: com.company.yourgame. Bạn có thể hỏi nhóm phát triển để lấy mã.', true); $('#package-name').focus(); return; }
  if (!serial) { toast('Hãy kết nối điện thoại và chọn thiết bị trước khi bật theo dõi.', true); $('#device-select').focus(); return; }
  action('/debug', { packageName, serial, enabled: true });
};
$('#debug-disable').onclick = () => {
  const serial = $('#device-select').value;
  if (!serial) { toast('Hãy chọn điện thoại bạn muốn tắt chế độ theo dõi.', true); return; }
  action('/debug', { serial, enabled: false });
};
$('#open-monitor').onclick = () => action('/monitor', { elevated: $('#monitor-elevated').checked });
$('#upload-symbols').onclick = uploadSymbols;
$('#symbols-file').onchange = event => setFile(event.target.files[0]);
$('#dropzone').onclick = () => { $('#symbols-file').value = ''; $('#symbols-file').click(); };
for (const name of ['dragenter', 'dragover']) $('#dropzone').addEventListener(name, event => { event.preventDefault(); if (!state.uploading) $('#dropzone').classList.add('drag-over'); });
for (const name of ['dragleave', 'drop']) $('#dropzone').addEventListener(name, event => { event.preventDefault(); $('#dropzone').classList.remove('drag-over'); if (name === 'drop' && !state.uploading) { if (event.dataTransfer.files.length !== 1) toast('Mỗi lần chỉ chọn một file symbols.zip.', true); else setFile(event.dataTransfer.files[0]); } });
// Prevent a dropped ZIP from navigating the browser away from the workspace.
window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', event => event.preventDefault());
$('#reconnect-local').onclick = async () => {
  const button = $('#reconnect-local'); button.disabled = true;
  try { await connect(false); if (state.online) toast('Đã kết nối lại Devkit. Bạn có thể gửi file.'); else toast(localDisconnectedMessage, true); }
  finally { button.disabled = false; }
};
$('#refresh-devices').onclick = () => refreshStatus(true);
$('#device-page-refresh').onclick = () => refreshStatus(true);
$('#hero-start').onclick = () => { navigate(webMode ? 'json' : 'debug'); if (!webMode) $('#package-name').focus({ preventScroll: true }); };
$('#all-history').onclick = () => navigate('history');
$('#environment-settings').onclick = () => navigate('settings');
$('#clear-history').onclick = async () => {
  try { await api('/jobs', { method: 'DELETE' }); state.jobs = []; state.selectedJob = null; $('#console-panel').hidden = true; renderJobs(); toast('Đã xóa lịch sử hoạt động.'); }
  catch (error) { toast(error.message, true); }
};
$('#settings-form').onsubmit = async event => {
  event.preventDefault();
  if (webMode) { toast(localOnlyMessage); return; }
  const button = $('#settings-form button[type="submit"]'); button.disabled = true;
  try {
    state.settings = await api('/settings', { method: 'POST', body: JSON.stringify({ sdkRoot: $('#sdk-root').value.trim(), adbPath: $('#adb-path').value.trim(), firebasePath: $('#firebase-path').value.trim(), appId: $('#default-app-id').value.trim(), pmd3Path: $('#pmd3-path').value.trim(), perf: { intervalMs: Number($('#perf-interval').value), reconnectTimeoutMs: Number($('#perf-reconnect').value) } }) });
    fillSettings(); toast('Đã lưu cài đặt trên máy của bạn.'); await refreshStatus();
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
};
$$('[data-copy]').forEach(button => button.onclick = () => {
  const serial = $('#device-select').value, packageName = $('#package-name').value.trim() || 'PACKAGE_NAME';
  copy(button.dataset.copy === 'debug' ? `adb${serial ? ` -s ${serial}` : ''} shell setprop debug.firebase.analytics.app ${packageName}` : `firebase crashlytics:symbols:upload --app=${$('#app-id').value.trim()} "${state.file?.name || 'path symbols.zip'}"`);
});
$('#copy-log').onclick = () => copy(`${$('#console-command').textContent}\n${$('#console-output').textContent}`);
$('#close-console').onclick = () => { state.selectedJob = null; $('#console-panel').hidden = true; };
$('#help-button').onclick = showHelp; $('#monitor-help').onclick = showHelp; $('#sidebar-help').onclick = showHelp;
$('#close-help').onclick = () => $('#help-dialog').close();
$('#search-button').onclick = openSearch;
$('#close-search').onclick = () => $('#search-dialog').close();
$('#tool-search').oninput = renderSearch;
$('#tool-search').onkeydown = event => { if (event.key === 'Enter') $('#search-results button')?.click(); if (event.key === 'ArrowDown') { event.preventDefault(); $('#search-results button')?.focus(); } };
for (const dialog of $$('dialog')) dialog.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } });
$('#menu-toggle').onclick = () => { $('#sidebar').classList.toggle('open'); syncSidebar(); };
document.addEventListener('click', event => { if (!event.target.closest('#sidebar') && !event.target.closest('#menu-toggle')) { $('#sidebar').classList.remove('open'); syncSidebar(); } });
function setTheme(dark) { document.body.classList.toggle('dark', dark); $('#theme-toggle').innerHTML = icon(dark ? 'sun' : 'moon'); $('#theme-toggle').setAttribute('aria-label', dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'); }
setTheme(store.get('theme') === 'dark');
$('#theme-toggle').onclick = () => { const dark = !document.body.classList.contains('dark'); setTheme(dark); store.set('theme', dark ? 'dark' : 'light'); };
document.addEventListener('keydown', event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if ($('#search-dialog').open) $('#search-dialog').close(); else openSearch(); } if (event.key === 'Escape') { $('#sidebar').classList.remove('open'); syncSidebar(); } });
window.addEventListener('hashchange', () => navigate(location.hash.slice(1), false));
initJSONFormatter({ toast, copy });
const configEditor = initConfigEditor({ api, toast, copy, ensureLocalSession, webMode });
const mcpSettings = initMcpSettings({ api, toast, copy, ensureLocalSession, webMode });
navigate(location.hash.slice(1) || 'overview', false);
async function connect(notify = true) { try { const session = await ensureLocalSession(); state.settings = session.settings; if (!state.settingsLoaded) { fillSettings(); state.settingsLoaded = true; } await Promise.allSettled([refreshStatus(), refreshJobs()]); } catch { setConnection(false); if (notify) toast(localDisconnectedMessage, true); } }
async function poll() { if (document.visibilityState !== 'hidden') { if (!state.online) await connect(false); else await refreshJobs(); } setTimeout(poll, state.jobs.some(job => job.status === 'running') ? 1000 : 3500); }
if (webMode) {
  setupWebMode();
} else {
  await connect();
  setTimeout(poll, 1500);
  setInterval(() => { if (document.visibilityState !== 'hidden' && !state.pending && !state.uploading && !state.jobs.some(job => job.status === 'running')) refreshStatus(); }, 15000);
}

async function setupDesktop() {
  if (!window.devkitDesktop) return;
  try {
    const info = await window.devkitDesktop.getInfo();
    $('#runtime-location').textContent = 'Devkit ' + info.version;
    if (window.devkitDesktop.checkUpdate) import('./update-ui.js').then(({ initUpdates }) => initUpdates({ desktop: window.devkitDesktop, info, toast, store })).catch(error => toast(error.message, true));
    for (const [kind, selector] of [['sdk', '#sdk-root'], ['adb', '#adb-path'], ['firebase', '#firebase-path']]) {
      const input = $(selector), button = document.createElement('button');
      button.type = 'button'; button.className = 'text-button'; button.dataset.desktopPath = kind;
      button.textContent = kind === 'sdk' ? 'Chọn thư mục…' : 'Chọn file…';
      button.onclick = async () => {
        try { const selected = await window.devkitDesktop.choosePath(kind); if (selected) { input.value = selected; input.dispatchEvent(new Event('input', { bubbles: true })); } }
        catch (error) { toast(error.message, true); }
      };
      input.after(button);
    }
    const button = document.createElement('button'); button.type = 'button'; button.className = 'text-button'; button.textContent = 'Mở thư mục dữ liệu';
    button.onclick = async () => { try { const error = await window.devkitDesktop.showDataFolder(); if (error) toast(error, true); } catch (error) { toast(error.message, true); } };
    $('.settings-footer > span').append(' · ', button);
  } catch (error) { toast(error.message, true); }
}
void setupDesktop();
