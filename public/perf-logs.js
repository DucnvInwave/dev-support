// Device log panels of Check performance: the live tail and the saved log of a session.
import { filterLogs, logTime } from './perf-tools.js';

const LIVE_KEEP = 2000, LIVE_SHOW = 400;

function row(entry, highlightAt) {
  const item = document.createElement('li');
  item.className = `perf-log-${entry.level}${entry.system ? ' system' : ''}`;
  item.dataset.t = entry.elapsedMs;
  if (highlightAt !== null && Math.abs(entry.elapsedMs - highlightAt) <= 1000) item.classList.add('near');
  const cell = (tag, text, className = '') => { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; item.append(node); };
  cell('time', logTime(entry.timestamp)); item.firstChild.title = logTime(entry.timestamp, true);
  cell('b', entry.level); cell('span', entry.tag, 'perf-log-tag'); cell('span', entry.message, 'perf-log-message');
  return item;
}
function fill(list, entries, highlightAt, empty) {
  if (entries.length) { list.replaceChildren(...entries.map(entry => row(entry, highlightAt))); return; }
  const item = document.createElement('li'); item.className = 'perf-empty'; item.textContent = empty; list.replaceChildren(item);
}
/** Scroll inside the list only, so the page itself does not jump. */
function scrollToTime(list, t) {
  const rows = [...list.querySelectorAll('[data-t]')];
  const target = rows.find(item => Number(item.dataset.t) >= t) || rows.at(-1);
  if (target) list.scrollTop += target.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 3;
}
const debounce = (work, ms) => { let timer; return () => { clearTimeout(timer); timer = setTimeout(work, ms); }; };

/** Let the panel fill the window; the button again or Escape restores it. */
function expandable(root, onChange) {
  const button = root.querySelector('[data-log="expand"]');
  function set(expanded) {
    if (root.classList.contains('expanded') === expanded) return;
    root.classList.toggle('expanded', expanded); document.body.classList.toggle('perf-log-expanded', expanded);
    button.setAttribute('aria-expanded', String(expanded));
    button.querySelector('use').setAttribute('href', expanded ? '#i-restore' : '#i-expand');
    button.querySelector('span').textContent = expanded ? 'Thu nhỏ' : 'Mở rộng';
    onChange();
  }
  button.onclick = () => set(!root.classList.contains('expanded'));
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && root.classList.contains('expanded')) { set(false); button.focus(); } });
  return () => set(false);
}

export function createLiveLogs(root) {
  const $ = name => root.querySelector(`[data-log="${name}"]`);
  const list = $('list'), follow = $('follow');
  let entries = [], total = 0, errors = 0, at = null;
  function render() {
    const matched = filterLogs(entries, { level: $('level').value, text: $('search').value });
    // Paused on a moment: show the lines around it instead of the newest ones.
    const index = at === null ? -1 : matched.findIndex(entry => entry.elapsedMs >= at);
    const start = index < 0 ? Math.max(0, matched.length - LIVE_SHOW) : Math.max(0, index - LIVE_SHOW / 2);
    fill(list, matched.slice(start, start + LIVE_SHOW), at, entries.length ? 'Không có dòng log phù hợp bộ lọc.' : 'Chưa có log từ ứng dụng.');
    $('count').textContent = `${total.toLocaleString('vi-VN')} dòng · ${errors.toLocaleString('vi-VN')} lỗi`;
    if (follow.checked) list.scrollTop = list.scrollHeight;
  }
  const collapse = expandable(root, () => { if (follow.checked) list.scrollTop = list.scrollHeight; });
  follow.onchange = () => { if (follow.checked) at = null; render(); };
  $('level').onchange = render; $('search').oninput = debounce(render, 150);
  // Reading older lines turns following off, otherwise the list would jump every second.
  list.addEventListener('wheel', event => { if (event.deltaY < 0) follow.checked = false; }, { passive: true });
  return {
    collapse,
    reset() { collapse(); entries = []; total = errors = 0; at = null; follow.checked = true; root.hidden = true; },
    get lastId() { return entries.at(-1)?.id || 0; },
    update(logs) {
      root.hidden = !logs; if (!logs) return;
      const last = entries.at(-1)?.id || 0, fresh = logs.items.filter(entry => entry.id > last);
      entries.push(...fresh); if (entries.length > LIVE_KEEP) entries.splice(0, entries.length - LIVE_KEEP);
      const changed = fresh.length || total !== logs.count || !list.children.length;
      total = logs.count; errors = logs.errors;
      if (changed && (follow.checked || !list.children.length)) render();
      else $('count').textContent = `${total.toLocaleString('vi-VN')} dòng · ${errors.toLocaleString('vi-VN')} lỗi`;
    },
    goTo(t) { if (root.hidden) return; follow.checked = false; at = t; render(); scrollToTime(list, t); }
  };
}

export function createSavedLogs(root, { api, onError }) {
  const $ = name => root.querySelector(`[data-log="${name}"]`);
  let session = null, page = null, request = 0;
  const collapse = expandable(root, () => {});
  async function load({ offset = 0, at = null } = {}) {
    if (!session) return;
    const current = ++request, query = new URLSearchParams({ id: session.id, level: $('level').value, q: $('search').value });
    if (at !== null) query.set('at', String(Math.round(at))); else query.set('offset', String(offset));
    try {
      const result = await api(`/perf/logs?${query}`);
      if (current !== request) return;
      page = result;
      fill($('list'), page.items, at, page.total ? 'Không có dòng log phù hợp bộ lọc.' : 'Phiên này không có dòng log nào.');
      const number = value => value.toLocaleString('vi-VN');
      $('count').textContent = page.matched ? `Dòng ${number(page.offset + 1)}–${number(page.offset + page.items.length)} / ${number(page.matched)}` : `0 / ${number(page.total)} dòng`;
      $('prev').disabled = page.offset <= 0; $('next').disabled = page.offset + page.items.length >= page.matched;
      if (at === null) $('list').scrollTop = 0; else scrollToTime($('list'), at);
    } catch (error) { if (current === request) onError(error); }
  }
  $('level').onchange = () => load(); $('search').oninput = debounce(() => load(), 250);
  $('prev').onclick = () => load({ offset: Math.max(0, page.offset - page.limit) });
  $('next').onclick = () => load({ offset: page.offset + page.limit });
  $('export').onclick = event => { if (!confirm('Log có thể chứa token, user ID hoặc dữ liệu riêng của người chơi. Kiểm tra lại trước khi gửi cho người khác. Vẫn xuất file?')) event.preventDefault(); };
  return {
    collapse,
    open(meta) {
      collapse();
      session = meta?.logs ? meta : null; page = null; request++; root.hidden = !session;
      if (!session) return;
      $('level').value = 'V'; $('search').value = '';
      $('export').href = `/api/perf/export?id=${encodeURIComponent(meta.id)}&format=log`;
      $('dropped').hidden = !meta.logs.dropped;
      $('dropped').textContent = `Log quá nhiều nên đã bỏ ${Number(meta.logs.dropped || 0).toLocaleString('vi-VN')} dòng ở giữa phiên. Phần đầu và phần cuối vẫn đủ.`;
      load();
    },
    goTo(t) { if (session) load({ at: t }); }
  };
}
