import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionCommands, bridgeLaunch, shellQuote, tomlString, BRIDGE_PATH } from '../server/mcp/connection.mjs';
import { parseTOML } from '../public/toml-tools.js';

const exe = 'C:\\Users\\Tên Có Dấu\\AppData\\Local\\Programs\\devkit\\Devkit.exe';
const bridge = 'C:\\Users\\Tên Có Dấu\\AppData\\Local\\Programs\\devkit\\resources\\app.asar.unpacked\\server\\mcp-bridge.mjs';

test('installed app: the bridge runs on the Devkit executable with ELECTRON_RUN_AS_NODE', () => {
  const launch = bridgeLaunch({ env: { DEVKIT_ELECTRON: '1', DEVKIT_NODE_EXECUTABLE: exe }, bridgePath: bridge });
  assert.deepEqual(launch, { command: exe, args: [bridge], env: { ELECTRON_RUN_AS_NODE: '1' } });
  const { claude, codex } = connectionCommands({ launch, platform: 'win32' });
  assert.equal(claude, `claude mcp add devkit --scope user --env ELECTRON_RUN_AS_NODE=1 -- "${exe}" "${bridge}"`);
  const parsed = JSON.parse(JSON.stringify(parseTOML(codex).value.mcp_servers.devkit));
  assert.deepEqual(parsed, { command: exe, args: [bridge], env: { ELECTRON_RUN_AS_NODE: '1' } }, 'TOML keeps backslashes and accents exactly');
});

test('from source: node plus the absolute bridge path', () => {
  const launch = bridgeLaunch({ env: {} });
  assert.deepEqual(launch, { command: 'node', args: [BRIDGE_PATH], env: {} });
  const { claude, codex } = connectionCommands({ launch: { command: 'node', args: ['/Users/qc/dev support/server/mcp-bridge.mjs'], env: {} }, platform: 'darwin' });
  assert.equal(claude, "claude mcp add devkit --scope user -- node '/Users/qc/dev support/server/mcp-bridge.mjs'");
  assert.equal(codex, "[mcp_servers.devkit]\ncommand = 'node'\nargs = ['/Users/qc/dev support/server/mcp-bridge.mjs']");
});

test('quoting edge cases', () => {
  assert.equal(shellQuote("/Users/o'neil/x", 'darwin'), `'/Users/o'\\''neil/x'`);
  assert.equal(shellQuote('C:\\a "b"', 'win32'), '"C:\\a \\"b\\""');
  assert.equal(parseTOML(`x = ${tomlString("C:\\o'neil\\x")}`).value.x, "C:\\o'neil\\x");
});

test('advanced HTTP connection includes the endpoint and Bearer header', () => {
  const { http } = connectionCommands({ launch: { command: 'node', args: ['b'], env: {} }, platform: 'win32', endpoint: 'http://127.0.0.1:3210/mcp', token: 'abc' });
  assert.equal(http.header, 'Authorization: Bearer abc');
  assert.equal(http.claude, 'claude mcp add devkit --scope user --transport http http://127.0.0.1:3210/mcp "Authorization: Bearer abc"'.replace(' "Authorization', ' --header "Authorization'));
});
