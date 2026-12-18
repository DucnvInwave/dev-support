// Runs the real swap script against throw-away bundles. macOS only (needs ditto, PlistBuddy,
// lipo, codesign); skipped elsewhere and exercised by the macOS CI jobs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync, readdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { macSwapScript, macSwapArgs, readUpdateResult } = createRequire(import.meta.url)('../desktop/updater.cjs');

const mac = process.platform === 'darwin';

/** Minimal signed Devkit.app (x86_64 slice of /usr/bin/true) zipped like electron-builder does. */
function makeZip(dir, version) {
  const root = path.join(dir, `build-${version}`), app = path.join(root, 'Devkit.app');
  mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.devkit.test</string>
<key>CFBundleExecutable</key><string>Devkit</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`);
  execFileSync('/usr/bin/lipo', ['/usr/bin/true', '-thin', 'x86_64', '-output', path.join(app, 'Contents', 'MacOS', 'Devkit')]);
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app]);
  const zip = path.join(dir, `Devkit-${version}-macOS-x64.zip`);
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip]);
  return { app, zip };
}

function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'devkit-swap-'));
  t.after(() => { try { chmodSync(path.join(dir, 'Applications'), 0o755); } catch {} rmSync(dir, { recursive: true, force: true }); });
  const apps = path.join(dir, 'Applications'); mkdirSync(apps);
  const old = makeZip(dir, '1.0.0');
  execFileSync('/usr/bin/ditto', [old.app, path.join(apps, 'Devkit.app')]);
  const script = path.join(dir, 'devkit-swap.sh');
  writeFileSync(script, macSwapScript(), { mode: 0o700 });
  const run = ({ zip, version, arch = 'x64' }) => {
    // A PID that has already exited, so the script does not wait.
    const pid = spawnSync('/usr/bin/true').pid;
    const [command, args] = macSwapArgs({ scriptPath: script, pid, appPath: path.join(apps, 'Devkit.app'), zipPath: zip, version, arch, resultFile: path.join(dir, 'update-result.json'), logFile: path.join(dir, 'swap.log'), open: false });
    return spawnSync(command, args, { encoding: 'utf8' });
  };
  const installed = () => execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(apps, 'Devkit.app', 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
  const result = () => readUpdateResult(path.join(dir, 'update-result.json'));
  const leftovers = () => readdirSync(apps).filter(name => name !== 'Devkit.app');
  return { dir, apps, run, installed, result, leftovers };
}

test('replaces Devkit.app with the new version and cleans up', { skip: !mac && 'macOS only' }, t => {
  const env = setup(t);
  const next = makeZip(env.dir, '1.1.0');
  execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0083;00000000;Test;', next.zip]);
  assert.equal(env.run({ zip: next.zip, version: '1.1.0' }).status, 0, readFileSync(path.join(env.dir, 'swap.log'), 'utf8'));
  assert.equal(env.installed(), '1.1.0');
  assert.deepEqual(env.result(), { ok: true, version: '1.1.0', reason: 'OK', message: '' });
  assert.deepEqual(env.leftovers(), []);
  const xattrs = execFileSync('/usr/bin/xattr', [path.join(env.apps, 'Devkit.app')], { encoding: 'utf8' });
  assert.ok(!xattrs.includes('com.apple.quarantine'));
});

test('keeps the old app when the archive has the wrong version or architecture', { skip: !mac && 'macOS only' }, t => {
  const env = setup(t);
  const next = makeZip(env.dir, '1.1.0');
  assert.notEqual(env.run({ zip: next.zip, version: '1.2.0' }).status, 0);
  assert.equal(env.installed(), '1.0.0');
  assert.equal(env.result().reason, 'VERSION_MISMATCH');
  assert.notEqual(env.run({ zip: next.zip, version: '1.1.0', arch: 'arm64' }).status, 0);
  assert.equal(env.installed(), '1.0.0');
  assert.equal(env.result().reason, 'ARCH_MISMATCH');
  assert.deepEqual(env.leftovers(), []);
});

test('keeps the old app when the install folder is read-only', { skip: !mac && 'macOS only' }, t => {
  const env = setup(t);
  const next = makeZip(env.dir, '1.1.0');
  chmodSync(env.apps, 0o555);
  assert.notEqual(env.run({ zip: next.zip, version: '1.1.0' }).status, 0);
  chmodSync(env.apps, 0o755);
  assert.equal(env.installed(), '1.0.0');
  assert.equal(env.result().reason, 'NOT_WRITABLE');
});

test('recovers an app left half-swapped by an interrupted run', { skip: !mac && 'macOS only' }, t => {
  const env = setup(t);
  execFileSync('/bin/mv', [path.join(env.apps, 'Devkit.app'), path.join(env.apps, '.Devkit-old-999')]);
  mkdirSync(path.join(env.apps, '.Devkit-update-abc123'));
  const next = makeZip(env.dir, '1.1.0');
  assert.equal(env.run({ zip: next.zip, version: '1.1.0' }).status, 0);
  assert.equal(env.installed(), '1.1.0');
  assert.deepEqual(env.leftovers(), []);
  assert.ok(existsSync(path.join(env.apps, 'Devkit.app')));
});
