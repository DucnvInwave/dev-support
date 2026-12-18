import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { planMacInstall, macSwapArgs, macSwapScript, MAC_SWAP_FUNCTION, readUpdateResult, trimLog } = createRequire(import.meta.url)('../desktop/updater.cjs');

const exe = '/Applications/Devkit.app/Contents/MacOS/Devkit';
const writable = () => true;

test('plans an in-place swap for a normal install', () => {
  assert.deepEqual(planMacInstall({ exePath: exe, isWritable: writable, hasChecksum: true }), { mode: 'swap', appPath: '/Applications/Devkit.app', parent: '/Applications' });
  assert.equal(planMacInstall({ exePath: '/Users/an/Applications/Devkit.app/Contents/MacOS/Devkit', isWritable: writable, hasChecksum: true }).appPath, '/Users/an/Applications/Devkit.app');
});

test('falls back to the manual flow with a reason', () => {
  const reason = options => planMacInstall({ exePath: exe, isWritable: writable, hasChecksum: true, ...options }).reason;
  assert.equal(reason({ packaged: false }), 'DEV_BUILD');
  assert.equal(reason({ exePath: '/usr/local/bin/devkit' }), 'NOT_BUNDLE');
  assert.equal(reason({ exePath: '/private/var/folders/x/T/AppTranslocation/ABC/d/Devkit.app/Contents/MacOS/Devkit' }), 'TRANSLOCATED');
  assert.equal(reason({ exePath: '/Volumes/Devkit 1.3.0/Devkit.app/Contents/MacOS/Devkit', isReadOnlyVolume: () => true }), 'DMG_VOLUME');
  assert.equal(reason({ exePath: '/Volumes/Work/Devkit.app/Contents/MacOS/Devkit', isReadOnlyVolume: () => false }), undefined, 'a writable external disk is fine');
  assert.equal(reason({ isWritable: dir => dir !== '/Applications' }), 'NOT_WRITABLE');
  assert.equal(reason({ isWritable: dir => dir !== '/Applications/Devkit.app' }), 'NOT_WRITABLE');
  assert.equal(reason({ hasChecksum: false }), 'NO_CHECKSUM');
  const plan = planMacInstall({ exePath: exe, hasChecksum: true });
  assert.equal(plan.mode, 'manual');
  assert.match(plan.message, /quyền ghi/);
});

test('swap argv keeps paths intact and rejects unsafe values', () => {
  const base = { scriptPath: '/tmp/u/devkit-swap.sh', pid: 4321, appPath: "/Users/O'Neil/My Apps/Devkit.app", zipPath: '/tmp/u/Devkit-1.3.0-macOS-arm64.zip', version: 'v1.3.0', arch: 'arm64', resultFile: '/Users/x/Library/Application Support/Devkit/update-result.json', logFile: '/tmp/u/swap.log' };
  const [command, args] = macSwapArgs(base);
  assert.equal(command, '/bin/sh');
  assert.deepEqual(args, ['/tmp/u/devkit-swap.sh', '4321', "/Users/O'Neil/My Apps/Devkit.app", '/tmp/u/Devkit-1.3.0-macOS-arm64.zip', '1.3.0', 'arm64', '/Users/x/Library/Application Support/Devkit/update-result.json', '/tmp/u/swap.log', '1']);
  assert.equal(macSwapArgs({ ...base, open: false })[1].at(-1), '0');
  assert.throws(() => macSwapArgs({ ...base, version: '1.3; rm -rf /' }), /Phiên bản/);
  assert.throws(() => macSwapArgs({ ...base, arch: 'ppc' }), /Kiến trúc/);
  assert.throws(() => macSwapArgs({ ...base, pid: 0 }), /PID/);
  assert.throws(() => macSwapArgs({ ...base, appPath: 'Devkit.app' }), /Đường dẫn/);
  assert.throws(() => macSwapArgs({ ...base, zipPath: '/tmp/a\nb.zip' }), /Đường dẫn/);
});

test('swap script checks version, architecture and signature, and can restore the old app', () => {
  const script = macSwapScript();
  assert.match(script, /^#!\/bin\/sh\n/);
  assert.match(script, /\nset -u\n/);
  assert.match(script, /devkit_swap "\$@"\n$/);
  for (const step of ['ditto -x -k', 'CFBundleShortVersionString', 'lipo -archs', 'codesign --verify --deep --strict', 'xattr -dr com.apple.quarantine', 'VERSION_MISMATCH', 'ARCH_MISMATCH', 'APP_MANAGEMENT', 'restored previous app', 'kill -0']) assert.ok(script.includes(step), step);
  assert.ok(!/\bsudo\b/.test(script), 'never sudo');
  assert.ok(MAC_SWAP_FUNCTION.startsWith('# >>> devkit-swap\n') && MAC_SWAP_FUNCTION.endsWith('# <<< devkit-swap\n'));
});

test('reads the swap result once, then deletes it', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'devkit-result-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'update-result.json');
  assert.equal(readUpdateResult(file), null, 'no file');
  writeFileSync(file, '{"ok":true,"version":"1.3.0","reason":"OK","at":"2026-12-18T00:00:00Z"}\n');
  assert.deepEqual(readUpdateResult(file), { ok: true, version: '1.3.0', reason: 'OK', message: '' });
  assert.equal(existsSync(file), false);
  writeFileSync(file, '{"ok":false,"version":"1.3.0","reason":"APP_MANAGEMENT"}');
  assert.match(readUpdateResult(file).message, /App Management/);
  writeFileSync(file, '{"ok":fal');
  assert.equal(readUpdateResult(file), null, 'corrupt file');
  assert.equal(existsSync(file), false, 'corrupt file is removed too');
});

test('swap.log is trimmed to its newest lines once it grows too large', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'devkit-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'swap.log');
  assert.equal(trimLog(file), false, 'missing file is fine');
  const line = index => `2026-12-18T10:00:00 swap /Applications/Devkit.app -> 1.2.${index} (arm64)\n`;
  writeFileSync(file, Array.from({ length: 50 }, (_, index) => line(index)).join(''));
  assert.equal(trimLog(file, { maxBytes: 10000, keepBytes: 1000 }), false, 'small log is left alone');
  writeFileSync(file, Array.from({ length: 5000 }, (_, index) => line(index)).join(''));
  assert.equal(trimLog(file, { maxBytes: 10000, keepBytes: 1000 }), true);
  const kept = readFileSync(file, 'utf8');
  assert.ok(kept.length <= 1000);
  assert.ok(kept.endsWith(line(4999)), 'newest entry kept');
  assert.ok(kept.split('\n').filter(Boolean).every(entry => entry.startsWith('2026-12-18T10:00:00 swap')), 'starts on a whole line');
});

test('install.sh embeds exactly the same swap function as the in-app updater', () => {
  const script = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
  assert.ok(!script.includes('\r'), 'install.sh must keep LF line endings');
  const start = script.indexOf('# >>> devkit-swap\n'), end = script.indexOf('# <<< devkit-swap\n');
  assert.ok(start >= 0 && end > start, 'markers present');
  assert.equal(script.slice(start, end + '# <<< devkit-swap\n'.length), MAC_SWAP_FUNCTION);
  assert.match(script, /^#!\/bin\/bash\n/);
  assert.ok(!/^\s*sudo\b/m.test(script), 'never sudo');
  for (const option of ['DEVKIT_INSTALL_DIR', 'DEVKIT_ZIP', 'DEVKIT_SHA256', '--no-open', 'hw.optional.arm64', 'shasum -a 256']) assert.ok(script.includes(option), option);
});
