import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const install = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
const INSTALL_URL = 'https://raw.githubusercontent.com/DucnvInwave/dev-support/main/install.sh';

test('README install command points at install.sh on main', () => {
  assert.ok(readme.includes(`curl -fsSL ${INSTALL_URL} | bash`), 'one-line install command');
  assert.ok(install.includes(INSTALL_URL), 'install.sh documents the same URL');
  assert.match(readme, /### Cài đặt trên macOS/);
  for (const topic of ['macOS 13', '/Applications', '~/Applications', 'Gỡ cài đặt', 'Cài thủ công', 'Mức tin cậy', 'Chuyển từ bản 1.2.6 trở về trước']) assert.ok(readme.includes(topic), topic);
});

test('every DEVKIT_* option in README is supported by install.sh', () => {
  const options = new Set(readme.match(/\bDEVKIT_(?:INSTALL_DIR|ZIP|SHA256)\b/g));
  assert.ok(options.size >= 2);
  // install.sh reads each option as "${NAME:-}" so that `set -u` does not abort when it is unset.
  for (const option of options) assert.ok(install.includes('${' + option + ':-}'), `${option} handled by install.sh`);
});

test('README no longer says the app cannot update itself', () => {
  assert.ok(!readme.includes('Chưa có chức năng tự cập nhật'));
  assert.ok(!readme.includes('không tự thay thế được'));
});

test('README quick install links each platform to its guide', () => {
  const quick = readme.split('## Cài đặt nhanh')[1]?.split(/\n## /)[0];
  assert.ok(quick, 'quick install section near the top');
  assert.ok(readme.indexOf('## Cài đặt nhanh') < readme.indexOf('## Chạy từ mã nguồn'));
  assert.ok(quick.includes(INSTALL_URL), 'macOS Terminal command');
  assert.ok(quick.includes('(#cài-đặt-trên-macos)'), 'link to macOS guide');
  assert.ok(quick.includes('https://github.com/DucnvInwave/dev-support/releases/latest'), 'Windows download page');
  assert.ok(quick.includes('Windows-x64-Setup.exe'), 'Windows installer name');
  for (const anchor of quick.match(/\(#[^)]+\)/g)) {
    const heading = anchor.slice(2, -1);
    const slugs = [...readme.matchAll(/^#{2,4} (.+?)\r?$/gm)].map(([, h]) => h.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-'));
    assert.ok(slugs.includes(heading), `anchor ${heading} exists`);
  }
});

test('release notes template tells users how to install', () => {
  const notes = readFileSync(new URL('../.github/release-notes.md', import.meta.url), 'utf8');
  const workflow = readFileSync(new URL('../.github/workflows/build-electron.yml', import.meta.url), 'utf8');
  assert.ok(notes.includes(`curl -fsSL ${INSTALL_URL} | bash`), 'macOS Terminal command');
  assert.ok(notes.includes('Terminal'));
  assert.ok(notes.includes('Devkit-{{VERSION}}-Windows-x64-Setup.exe'), 'Windows installer name');
  assert.ok(notes.includes('#cài-đặt-trên-macos'), 'link to README macOS guide');
  assert.match(workflow, /sed "s\/\{\{VERSION\}\}\/\$\{TAG#v\}\/g" \.github\/release-notes\.md/);
  assert.match(workflow, /--notes-file "\$RUNNER_TEMP\/release-notes\.md" --generate-notes/);
  assert.match(workflow, /sparse-checkout: \.github\/release-notes\.md/);
});

test('README documents the MCP server: connection, tool groups and security', () => {
  const mcp = readme.split('## MCP cho Claude Code và Codex')[1]?.split(/\n## /)[0];
  assert.ok(mcp, 'MCP section');
  for (const topic of ['Bật MCP', 'Claude Code', '[mcp_servers.devkit]', 'ELECTRON_RUN_AS_NODE=1', 'mcp-endpoint.json', 'DEVKIT_MCP_DISCOVERY', 'Tạo lại token', 'Host và Origin']) assert.ok(mcp.includes(topic), topic);
  return import('../server/mcp/catalog.mjs').then(({ TOOLS }) => { for (const tool of TOOLS) assert.ok(mcp.includes('`' + tool.name + '`'), tool.name); });
});
