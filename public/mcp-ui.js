// Settings → MCP: switches, connection commands for Claude Code / Codex, recent activity.
const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = { ok: 'Thành công', error: 'Lỗi', denied: 'Bị từ chối' };
const REFRESH_MS = 5000;
const GROUPS = [
  ['read', 'Đọc', 'Chỉ xem thông tin, không thay đổi gì trên máy hay thiết bị.'],
  ['control', 'Điều khiển', 'Thay đổi trạng thái trên điện thoại hoặc phiên đo. Cần bật "Cho phép điều khiển".'],
  ['external', 'Gửi ra ngoài', 'Gửi dữ liệu lên dịch vụ bên ngoài (Firebase). Cần bật "Cho phép gửi ra ngoài".']
];

export function initMcpSettings({ api, toast, copy, ensureLocalSession, webMode }) {
  const root = $('#mcp-settings');
  let data = null, timer = null, visible = false, saving = false;
  if (webMode) { root.hidden = true; $('#mcp-tools').hidden = true; return { show() {}, hide() {} }; }
  let toolsKey = '';

  function render() {
    if (!data) return;
    $('#mcp-enabled').checked = data.enabled;
    $('#mcp-allow-control').checked = data.allow.control;
    $('#mcp-allow-external').checked = data.allow.external;
    for (const id of ['#mcp-allow-control', '#mcp-allow-external']) $(id).disabled = saving || !data.enabled;
    $('#mcp-enabled').disabled = saving;
    $('#mcp-status-text').textContent = data.enabled
      ? `Đang bật tại ${data.endpoint || '…'}. Agent luôn được đọc; quyền điều khiển và gửi ra ngoài bật riêng bên dưới.`
      : 'Đang tắt. Bật để Claude Code hoặc Codex trên máy này dùng được các công cụ của Devkit.';
    $('#mcp-connect').hidden = !data.enabled;
    $('#mcp-claude').textContent = data.connect.claude;
    $('#mcp-codex').textContent = data.connect.codex;
    $('#mcp-http-url').textContent = data.connect.http?.url || '';
    $('#mcp-http-header').textContent = data.connect.http?.header || '';
    const rows = data.activity || [];
    $('#mcp-activity-empty').hidden = rows.length > 0;
    renderTools();
    $('#mcp-activity-rows').innerHTML = rows.map(entry => `<div class="mcp-activity-row"><code>${escape(entry.tool)}</code><span class="mcp-activity-status ${escape(entry.status)}">${STATUS[entry.status] || escape(entry.status)}</span><time datetime="${escape(entry.at)}" title="${escape(new Date(entry.at).toLocaleString('vi-VN'))}">${escape(new Date(entry.at).toLocaleTimeString('vi-VN'))}</time>${entry.message ? `<small>${escape(entry.message)}</small>` : ''}</div>`).join('');
  }
  function groupState(group) {
    if (!data.enabled) return ['off', 'MCP đang tắt'];
    if (group === 'read') return ['on', 'Luôn bật'];
    return data.allow[group] ? ['on', 'Đang bật'] : ['off', 'Đang tắt'];
  }
  function renderTools() {
    const key = JSON.stringify([data.enabled, data.allow, data.tools.length]);
    if (key === toolsKey) return;
    toolsKey = key;
    $('#mcp-tool-groups').innerHTML = GROUPS.map(([group, label, hint]) => {
      const tools = data.tools.filter(tool => tool.group === group);
      const [stateClass, stateText] = groupState(group);
      return `<section class="mcp-tool-group ${group}"><header><div><h4>${escape(label)} <span class="mcp-count">${tools.length}</span></h4><p>${escape(hint)}</p></div><span class="mcp-group-state ${stateClass}">${escape(stateText)}</span></header>${tools.map(tool => `<article class="mcp-tool"><div class="mcp-tool-title"><code>${escape(tool.name)}</code><strong>${escape(tool.title)}</strong></div><p>${escape(tool.description)}</p>${tool.params.length ? `<ul class="mcp-params">${tool.params.map(param => `<li><code>${escape(param.name)}</code><span class="${param.required ? 'required' : 'optional'}">${param.required ? 'bắt buộc' : 'tùy chọn'}</span>${escape(param.description)}${param.enum ? ` (${param.enum.map(escape).join(', ')})` : ''}</li>`).join('')}</ul>` : ''}${tool.example ? `<div class="mcp-example"><span>Ví dụ: “${escape(tool.example)}”</span><button type="button" class="text-button" data-mcp-example="${escape(tool.example)}" aria-label="Sao chép câu ví dụ"><svg><use href="#i-copy"/></svg></button></div>` : ''}</article>`).join('')}</section>`;
    }).join('');
    $('#mcp-resources').innerHTML = `<h4>Resource</h4><p>Agent có thể đọc trực tiếp các địa chỉ sau:</p><ul>${data.resources.map(item => `<li><code>${escape(item.uriTemplate)}</code>${escape(item.description)}</li>`).join('')}</ul>`;
  }
  async function load() {
    try { data = await api('/mcp'); render(); }
    catch (error) { if (visible) $('#mcp-status-text').textContent = error.message; }
  }
  async function update(change, message) {
    if (saving) return;
    saving = true; render();
    try {
      await ensureLocalSession();
      data = await api('/mcp', { method: 'POST', body: JSON.stringify(change) });
      if (message) toast(message);
    } catch (error) { toast(error.message, true); await load(); }
    finally { saving = false; render(); }
  }

  $('#mcp-enabled').onchange = event => update({ enabled: event.target.checked }, event.target.checked ? 'Đã bật MCP. Sao chép lệnh kết nối bên dưới vào Claude Code hoặc Codex.' : 'Đã tắt MCP. Agent không còn truy cập được Devkit.');
  $('#mcp-allow-control').onchange = event => update({ allow: { control: event.target.checked } }, event.target.checked ? 'Agent được phép điều khiển DebugView và phiên đo hiệu năng.' : 'Đã tắt quyền điều khiển qua MCP.');
  $('#mcp-allow-external').onchange = event => update({ allow: { external: event.target.checked } }, event.target.checked ? 'Agent được phép upload symbols lên Firebase.' : 'Đã tắt quyền gửi ra ngoài qua MCP.');
  $('#mcp-rotate').onclick = () => {
    if (!confirm('Tạo token MCP mới? Kết nối HTTP trực tiếp đang dùng token cũ sẽ ngừng hoạt động. Kết nối qua lệnh Claude Code / Codex ở trên tự nhận token mới.')) return;
    void update({ rotateToken: true }, 'Đã tạo token MCP mới.');
  };
  $('#mcp-tools').addEventListener('click', event => { const button = event.target.closest('[data-mcp-example]'); if (button) copy(button.dataset.mcpExample); });
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-mcp-copy]'); if (!button || !data) return;
    const value = { claude: data.connect.claude, codex: data.connect.codex, 'http-url': data.connect.http?.url, 'http-header': data.connect.http?.header, 'http-claude': data.connect.http?.claude }[button.dataset.mcpCopy];
    if (value) copy(value);
  });

  return {
    show() {
      visible = true; void load();
      clearInterval(timer);
      timer = setInterval(() => { if (document.visibilityState !== 'hidden' && !saving) void load(); }, REFRESH_MS);
    },
    hide() { visible = false; clearInterval(timer); timer = null; }
  };
}
