// Settings → MCP: switches, connection commands for Claude Code / Codex, recent activity.
const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = { ok: 'Thành công', error: 'Lỗi', denied: 'Bị từ chối' };
const REFRESH_MS = 5000;

export function initMcpSettings({ api, toast, copy, ensureLocalSession, webMode }) {
  const root = $('#mcp-settings');
  let data = null, timer = null, visible = false, saving = false;
  if (webMode) { root.hidden = true; return { show() {}, hide() {} }; }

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
    $('#mcp-activity-rows').innerHTML = rows.map(entry => `<div class="mcp-activity-row"><code>${escape(entry.tool)}</code><span class="mcp-activity-status ${escape(entry.status)}">${STATUS[entry.status] || escape(entry.status)}</span><time datetime="${escape(entry.at)}" title="${escape(new Date(entry.at).toLocaleString('vi-VN'))}">${escape(new Date(entry.at).toLocaleTimeString('vi-VN'))}</time>${entry.message ? `<small>${escape(entry.message)}</small>` : ''}</div>`).join('');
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
