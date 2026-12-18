import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, PROTOCOL_VERSIONS, toolList } from '../server/mcp/catalog.mjs';
import { createProtocol, validateArguments, errorResult } from '../server/mcp/protocol.mjs';

test('catalog: unique names, one group each, annotations match the group', () => {
  assert.equal(TOOLS.length, 16);
  assert.equal(new Set(TOOLS.map(tool => tool.name)).size, TOOLS.length);
  const byGroup = group => TOOLS.filter(tool => tool.group === group).map(tool => tool.name).sort();
  assert.deepEqual(byGroup('control'), ['debugview_clear', 'debugview_set', 'perf_marker', 'perf_start', 'perf_stop']);
  assert.deepEqual(byGroup('external'), ['symbols_upload']);
  assert.equal(byGroup('read').length, 10);
  for (const tool of TOOLS) {
    assert.ok(['read', 'control', 'external'].includes(tool.group), tool.name);
    assert.equal(tool.annotations.readOnlyHint, tool.group === 'read', tool.name);
    assert.equal(tool.annotations.openWorldHint, tool.group === 'external', tool.name);
    assert.equal(tool.annotations.destructiveHint, false, tool.name);
    assert.match(tool.description, /^\[(Đọc|Điều khiển|Gửi ra ngoài)\] /, tool.name);
    assert.equal(tool.inputSchema.type, 'object');
  }
  assert.equal(toolList().some(tool => 'group' in tool), false, 'Devkit-only fields stay out of tools/list');
});

test('argument validation follows the schema subset', () => {
  const schema = TOOLS.find(tool => tool.name === 'job_get').inputSchema;
  assert.equal(validateArguments(schema, { job_id: 'abc' }), '');
  assert.match(validateArguments(schema, {}), /Thiếu tham số "job_id"/);
  assert.match(validateArguments(schema, { job_id: 1 }), /phải là chuỗi/);
  assert.match(validateArguments(schema, { job_id: 'a', tail_lines: 0 }), /từ 1/);
  assert.match(validateArguments(schema, { job_id: 'a', tail_lines: 1.5 }), /số nguyên/);
  assert.match(validateArguments(schema, { job_id: 'a', extra: true }), /không được hỗ trợ/);
  assert.match(validateArguments(schema, null), /object/);
  const config = TOOLS.find(tool => tool.name === 'config_read').inputSchema;
  assert.match(validateArguments(config, { id: '../etc/passwd' }), /một trong/);
  const summary = TOOLS.find(tool => tool.name === 'perf_summary').inputSchema;
  assert.match(validateArguments(summary, { session_id: 'x' }), /định dạng/);
});

function setup({ allow = {} } = {}) {
  const calls = [];
  const handlers = Object.fromEntries(TOOLS.map(tool => [tool.name, async args => { calls.push([tool.name, args]); if (args.fail) throw Object.assign(new Error('Hỏng'), { code: 'APP_NOT_RUNNING', help: { summary: 'Mở app', commands: ['adb shell'] } }); return { ok: tool.name }; }]));
  handlers.job_get = async args => { calls.push(['job_get', args]); if (args.job_id === 'boom') throw new Error('Không tìm thấy job.'); return { ok: 'job_get' }; };
  const resources = { list: async () => [{ uri: 'devkit://jobs/1/log', name: 'log' }], read: async uri => { if (uri !== 'devkit://jobs/1/log') throw new Error('Resource không tồn tại.'); return { mimeType: 'text/plain', text: 'log' }; } };
  const config = { allowed: group => group === 'read' || allow[group] === true };
  const protocol = createProtocol({ handlers, resources, config, version: '9.9.9' });
  const rpc = (method, params, id = 1) => protocol.handle({ jsonrpc: '2.0', id, method, params });
  return { protocol, rpc, calls };
}

test('initialize negotiates the protocol version and reports server info', async () => {
  const { rpc } = setup();
  const known = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
  assert.equal(known.result.protocolVersion, '2025-03-26');
  assert.deepEqual(known.result.serverInfo, { name: 'devkit', title: 'Devkit', version: '9.9.9' });
  assert.ok(known.result.capabilities.tools && known.result.capabilities.resources);
  const unknown = await rpc('initialize', { protocolVersion: '1999-01-01' });
  assert.equal(unknown.result.protocolVersion, PROTOCOL_VERSIONS[0]);
  assert.deepEqual((await rpc('ping')).result, {});
});

test('JSON-RPC errors: unknown method, batch, malformed request; notifications get no reply', async () => {
  const { protocol, rpc } = setup();
  assert.equal((await rpc('sampling/createMessage')).error.code, -32601);
  assert.equal((await protocol.handle([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).error.code, -32600);
  assert.equal((await protocol.handle({ id: 3, method: 'ping' })).error.code, -32600);
  assert.equal(await protocol.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal(await protocol.handle({ jsonrpc: '2.0', id: 5, result: {} }), null, 'responses from the client are ignored');
  assert.equal((await rpc('tools/call', { name: 'nope' })).error.code, -32602);
});

test('tools/list always lists every tool; disabled groups fail at call time and are logged as denied', async () => {
  const { rpc, calls, protocol } = setup();
  assert.equal((await rpc('tools/list')).result.tools.length, 16);
  const denied = await rpc('tools/call', { name: 'perf_start', arguments: { platform: 'android', bundle: 'com.a.b' } });
  assert.equal(denied.result.isError, true);
  assert.match(denied.result.content[0].text, /Quyền điều khiển qua MCP đang tắt/);
  const external = await rpc('tools/call', { name: 'symbols_upload', arguments: { zip_path: '/tmp/a.zip' } });
  assert.match(external.result.content[0].text, /Quyền gửi ra ngoài qua MCP đang tắt/);
  assert.deepEqual(calls, []);
  assert.deepEqual(protocol.activity.list().map(entry => [entry.tool, entry.status]), [['symbols_upload', 'denied'], ['perf_start', 'denied']]);
  assert.equal(protocol.activity.list()[0].args.zip_path, 'a.zip', 'paths are reduced to the file name');
});

test('tool results and business errors', async () => {
  const { rpc, protocol } = setup({ allow: { control: true } });
  const ok = await rpc('tools/call', { name: 'perf_stop', arguments: {} });
  assert.equal(ok.result.isError, undefined);
  assert.deepEqual(JSON.parse(ok.result.content[0].text), { ok: 'perf_stop' });
  const missing = await rpc('tools/call', { name: 'job_get' });
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /Thiếu tham số "job_id"/);
  const failed = await rpc('tools/call', { name: 'job_get', arguments: { job_id: 'boom' } });
  assert.equal(failed.result.isError, true);
  assert.equal(failed.result.content[0].text, 'Không tìm thấy job.');
  assert.deepEqual(protocol.activity.list().map(entry => entry.status), ['error', 'error', 'ok']);
  const withHelp = errorResult(Object.assign(new Error('Ứng dụng chưa chạy.'), { code: 'APP_NOT_RUNNING', help: { summary: 'Mở app', commands: ['adb shell'], links: [{ label: 'Tải', url: 'https://x' }] } }));
  assert.match(withHelp.content[0].text, /^\[APP_NOT_RUNNING\] Ứng dụng chưa chạy\.\nHướng dẫn: Mở app\n  adb shell\nTải: https:\/\/x$/);
  const busy = errorResult(Object.assign(new Error('Một lệnh đang chạy. Vui lòng chờ hoàn tất.'), { code: 'JOB_RUNNING', jobId: 'j1' }));
  assert.match(busy.content[0].text, /job_id đang chạy: j1/);
  assert.equal(errorResult(Object.assign(new Error('spawn adb ENOENT'), { code: 'ENOENT' })).content[0].text, 'spawn adb ENOENT');
});

test('activity log keeps the last 50 calls and trims long text', async () => {
  const { rpc, protocol } = setup();
  for (let index = 0; index < 55; index++) await rpc('tools/call', { name: 'jobs_list', arguments: {} });
  assert.equal(protocol.activity.list().length, 50);
  const { protocol: other, rpc: call } = setup({ allow: { control: true } });
  await call('tools/call', { name: 'perf_start', arguments: { platform: 'android', bundle: 'com.a.b', note: 'x'.repeat(300) } });
  assert.equal(other.activity.list()[0].args.note.length, 81);
});

test('resources: list, templates, read and unknown uri', async () => {
  const { rpc } = setup();
  assert.equal((await rpc('resources/list')).result.resources.length, 1);
  assert.equal((await rpc('resources/templates/list')).result.resourceTemplates.length, 2);
  assert.deepEqual((await rpc('resources/read', { uri: 'devkit://jobs/1/log' })).result.contents, [{ uri: 'devkit://jobs/1/log', mimeType: 'text/plain', text: 'log' }]);
  assert.equal((await rpc('resources/read', { uri: 'devkit://nope' })).error.code, -32602);
});
