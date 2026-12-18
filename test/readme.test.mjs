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
