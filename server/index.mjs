import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { listConfigFiles, readConfigFile, saveConfigFile, latestBackup, ConfigConflictError, MAX_CONFIG_BYTES } from './config-files.mjs';
import { createPerfService, perfConfig } from './perf/index.mjs';
import { validToolPath, installIosTool } from './perf/ios-tools.mjs';
import { APP_ID, resolveTools, execute, inspectJava, parseDevices, debugArgs, firebaseInvocation, launchMacMonitor, stopCommands, validateZip, validSerial, validAppId } from './tools.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const local = path.resolve(process.env.DEVKIT_DATA_DIR || path.join(root, '.local'));
// Firebase/Java extract .crashlytics relative to cwd; installed app folders may be read-only.
const firebaseWorkspace = path.join(local, 'firebase-workspace');
await mkdir(path.join(local, 'uploads'), { recursive: true });
const token = randomBytes(32).toString('hex');
let port = Number(process.env.PORT || 3210);
let shuttingDown = false, resolveReady, rejectReady;
const runningTasks = new Set();
export const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
ready.catch(() => {});
const desktopInstance = /^[a-f0-9]{32}$/.test(process.env.DEVKIT_DESKTOP_INSTANCE || '') ? process.env.DEVKIT_DESKTOP_INSTANCE : '';
const readJSON = async (file, fallback) => { try { return JSON.parse(await readFile(path.join(local, file), 'utf8')); } catch { return fallback; } };
let settings = { sdkRoot: '', adbPath: '', firebasePath: '', appId: APP_ID, pmd3Path: '', ...await readJSON('settings.json', {}) };
settings.perf = perfConfig(settings);
const appVersion = await readFile(path.join(root, 'package.json'), 'utf8').then(text => JSON.parse(text).version, () => '');
const perf = await createPerfService({ dataDir: local, getSettings: () => settings, appVersion });
const jobs = (await readJSON('history.json', [])).map(job => ['running', 'queued'].includes(job.status) ? { ...job, status: 'error', output: `${job.output || ''}\nServer đã dừng trước khi xác nhận kết quả.` } : job);
const saveHistory = () => writeFile(path.join(local, 'history.json'), JSON.stringify(jobs.slice(0, 100), null, 2));
let saveQueue = Promise.resolve();
const persist = () => { saveQueue = saveQueue.catch(() => {}).then(saveHistory); saveQueue.catch(console.error); };
const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
async function body(req, limit = 16000) {
  // Collect raw bytes and decode once so multi-byte UTF-8 characters split across chunks stay intact.
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw new Error('Dữ liệu quá lớn.'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('JSON không hợp lệ.'); }
}
const configBackups = path.join(local, 'config-backups');
// RC Sandbox (Dancing Road QC): the browser talks to this server only; requests are forwarded to the QC backend.
const RC_API = (process.env.DEVKIT_RC_API || 'https://dancing-road.web.app/api').replace(/\/+$/, '');
const RC_FORWARD_HEADERS = ['x-admin-key', 'x-qc-name', 'content-type'];
async function proxyRc(req, res, url) {
  const route = url.pathname.slice('/api/rc'.length);
  if (!/^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+){0,3}$/.test(route)) return json(res, 400, { error: 'Đường dẫn RC Sandbox không hợp lệ.' });
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method)) return json(res, 405, { error: 'Method không được hỗ trợ.' });
  const headers = {};
  for (const name of RC_FORWARD_HEADERS) if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
  let payload;
  if (['POST', 'PUT'].includes(req.method)) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 400 * 1024) throw new Error('Bản nháp quá lớn.'); chunks.push(chunk); }
    payload = Buffer.concat(chunks);
  }
  let upstream;
  try {
    upstream = await fetch(RC_API + route, { method: req.method, headers, body: payload, redirect: 'error', signal: AbortSignal.timeout(30000) });
  } catch {
    return json(res, 502, { error: 'Không kết nối được máy chủ RC Sandbox. Kiểm tra mạng rồi thử lại.' });
  }
  const text = await upstream.text();
  if (!upstream.headers.get('content-type')?.includes('application/json')) return json(res, 502, { error: `Máy chủ RC Sandbox trả về lỗi ${upstream.status}.` });
  res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}
function startJob(type, title, command, task) {
  if (jobs.some(job => job.status === 'running')) throw new Error('Một lệnh đang chạy. Vui lòng chờ hoàn tất.');
  const job = { id: randomUUID(), type, title, command, status: 'running', createdAt: new Date().toISOString(), output: '' };
  jobs.unshift(job); jobs.splice(100); persist();
  const log = text => { job.output = (job.output + text).slice(-200000); };
  const completion = Promise.resolve().then(() => task(log)).then(result => {
    job.status = result.code === 0 ? 'success' : 'error';
    if (!job.output.trim()) log(result.code === 0 ? 'Lệnh đã thực thi thành công.\n' : `Lệnh kết thúc với mã lỗi ${result.code}.\n`);
  }).catch(error => { job.status = 'error'; log(`\n${error.message}\n`); }).finally(() => { job.finishedAt = new Date().toISOString(); persist(); runningTasks.delete(completion); });
  runningTasks.add(completion);
  return job;
}

const server = http.createServer(async (req, res) => {
  if (shuttingDown) return json(res, 503, { error: 'Devkit đang dừng.' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (desktopInstance) res.setHeader('X-Devkit-Instance', desktopInstance);
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!allowedHosts.includes(req.headers.host)) return json(res, 403, { error: 'Host không được phép.' });
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      if (req.headers.origin && !allowedHosts.some(host => req.headers.origin === `http://${host}`)) return json(res, 403, { error: 'Origin không được phép.' });
      if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-devkit-token'] !== token) return json(res, 403, { error: 'Phiên làm việc không hợp lệ. Tải lại trang.' });
      if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { app: 'devkit', runtime: process.version, desktop: !!desktopInstance });
      if (req.method === 'GET' && url.pathname === '/api/session') return json(res, 200, { token, settings });
      if (req.method === 'GET' && url.pathname === '/api/status') {
        const tools = await resolveTools(settings); let devices = [], adbError = '';
        if (tools.adb) { try { const result = await execute(tools.adb, ['devices', '-l'], { timeout: 12000 }); if (result.code === 0) devices = parseDevices(result.output); else adbError = result.output; } catch (error) { adbError = error.message; } }
        return json(res, 200, { tools, devices, adbError, platform: process.platform });
      }
      if (req.method === 'GET' && url.pathname === '/api/jobs') return json(res, 200, jobs);
      if (req.method === 'GET' && url.pathname === '/api/debug-state') {
        const serial = url.searchParams.get('serial'); if (!validSerial(serial)) throw new Error('Thiết bị không hợp lệ.');
        const tools = await resolveTools(settings); if (!tools.adb) throw new Error('Chưa tìm thấy ADB. Cấu hình Android SDK trong Cài đặt.');
        const result = await execute(tools.adb, ['-s', serial, 'shell', 'getprop', 'debug.firebase.analytics.app']);
        if (result.code !== 0) throw new Error(result.output || 'Không đọc được trạng thái DebugView.');
        return json(res, 200, { packageName: result.output.trim() });
      }
      if (req.method === 'POST' && url.pathname === '/api/settings') {
        const input = await body(req);
        for (const key of ['sdkRoot', 'adbPath', 'firebasePath']) if (typeof input[key] !== 'string' || input[key].length > 2048 || /[\r\n\0]/.test(input[key])) throw new Error('Đường dẫn không hợp lệ.');
        if (!validAppId(input.appId)) throw new Error('Firebase App ID Android không hợp lệ.');
        // Older clients do not send the performance fields; keep the saved values then.
        if (input.pmd3Path !== undefined && !validToolPath(input.pmd3Path)) throw new Error('Đường dẫn pymobiledevice3 / Python không hợp lệ.');
        const perfInput = input.perf === undefined ? settings.perf : input.perf;
        if (typeof perfInput !== 'object' || perfInput === null) throw new Error('Cài đặt đo hiệu năng không hợp lệ.');
        const perfSettings = perfConfig({ perf: perfInput });
        for (const key of ['intervalMs', 'reconnectTimeoutMs']) if (perfInput[key] !== undefined && perfInput[key] !== perfSettings[key]) throw new Error(key === 'intervalMs' ? 'Chu kỳ lấy mẫu phải từ 500 đến 10000 ms.' : 'Thời gian chờ kết nối lại phải từ 5000 đến 120000 ms.');
        settings = { sdkRoot: input.sdkRoot.trim(), adbPath: input.adbPath.trim(), firebasePath: input.firebasePath.trim(), appId: input.appId, pmd3Path: (input.pmd3Path ?? settings.pmd3Path).trim(), perf: perfSettings };
        await writeFile(path.join(local, 'settings.json'), JSON.stringify(settings, null, 2));
        return json(res, 200, settings);
      }
      if (req.method === 'GET' && url.pathname === '/api/config-files') return json(res, 200, { home: os.homedir(), platform: process.platform, files: await listConfigFiles() });
      if (req.method === 'GET' && url.pathname === '/api/config-file') return json(res, 200, await readConfigFile(url.searchParams.get('id')));
      if (req.method === 'GET' && url.pathname === '/api/config-backup') return json(res, 200, await latestBackup(url.searchParams.get('id'), { backupDir: configBackups }));
      if (req.method === 'POST' && url.pathname === '/api/config-file') {
        // JSON string escaping can roughly double the size of the file content.
        const input = await body(req, MAX_CONFIG_BYTES * 2 + 4096);
        if (typeof input.content !== 'string' || typeof input.force !== 'boolean' || !(input.expectedMtimeMs === null || typeof input.expectedMtimeMs === 'number')) throw new Error('Dữ liệu lưu file không hợp lệ.');
        try { return json(res, 200, await saveConfigFile(input, { backupDir: configBackups })); }
        catch (error) { if (error instanceof ConfigConflictError) return json(res, 409, { error: error.message, conflict: true }); throw error; }
      }
      if (req.method === 'POST' && url.pathname === '/api/debug') {
        const input = await body(req); if (typeof input.enabled !== 'boolean') throw new Error('Trạng thái debug không hợp lệ.');
        const args = debugArgs(input.serial, input.packageName, input.enabled);
        const tools = await resolveTools(settings); if (!tools.adb) throw new Error('Chưa tìm thấy ADB. Cấu hình Android SDK trong Cài đặt.');
        const job = startJob('debug', input.enabled ? 'Bật Firebase DebugView' : 'Tắt Firebase DebugView', `adb ${args.join(' ')}`, async log => {
          const result = await execute(tools.adb, args, { onOutput: log });
          if (result.code === 0) {
            const check = await execute(tools.adb, ['-s', input.serial, 'shell', 'getprop', 'debug.firebase.analytics.app']);
            if (check.code !== 0 || check.output.trim() !== (input.enabled ? input.packageName : '.none.')) throw new Error('Không xác nhận được thuộc tính debug trên thiết bị.');
            log(`DebugView ${input.enabled ? `đã bật cho ${input.packageName}` : 'đã tắt'} trên ${input.serial}.\n`);
          } return result;
        }); return json(res, 202, job);
      }
      if (req.method === 'POST' && url.pathname === '/api/symbols') {
        if (jobs.some(j => j.status === 'running')) throw new Error('Một lệnh đang chạy. Vui lòng chờ hoàn tất.');
        const appId = url.searchParams.get('appId'); if (!validAppId(appId)) throw new Error('Firebase App ID Android không hợp lệ.');
        const tools = await resolveTools(settings); if (!tools.firebase) throw new Error('Chưa tìm thấy Firebase CLI. Cài npm install -g firebase-tools và chạy firebase login.');
        const file = path.join(local, 'uploads', `${randomUUID()}.zip`); let size = 0;
        try {
          await pipeline(req, new Transform({ transform(chunk, encoding, callback) { size += chunk.length; callback(size > 1024 ** 3 ? new Error('File vượt quá giới hạn 1 GB.') : null, chunk); } }), createWriteStream(file, { flags: 'wx' }));
          await validateZip(file);
          await mkdir(firebaseWorkspace, { recursive: true });
          const invocation = await firebaseInvocation(tools.firebase, appId, file);
          const job = startJob('symbols', 'Upload Crashlytics symbols', `firebase crashlytics:symbols:upload --app=${appId} "symbols.zip" --debug`, async log => {
            try {
              const java = await inspectJava();
              log('[Java] ' + java.message + '\n');
              // Keep running the CLI so its own stderr explains any remaining Buildtools failure.
              return await execute(invocation.file, invocation.args, { onOutput: log, timeout: 20 * 60 * 1000, cwd: firebaseWorkspace, env: java.env });
            }
            finally { await rm(file, { force: true }); }
          }); return json(res, 202, job);
        } catch (error) { await rm(file, { force: true }); throw error; }
      }
      if (req.method === 'POST' && url.pathname === '/api/monitor') {
        const input = await body(req);
        if (typeof input.elevated !== 'boolean') throw new Error('Tùy chọn quyền Administrator không hợp lệ.');
        const tools = await resolveTools(settings); if (!tools.monitor) throw new Error('Không tìm thấy Android Monitor trong SDK Tools cũ (tools/monitor.bat trên Windows, tools/monitor trên macOS). Hãy chọn SDK tương ứng trong Cài đặt.');
        if (!['win32', 'darwin'].includes(process.platform)) throw new Error('Android Monitor được hỗ trợ trên Windows và macOS với SDK Tools cũ.');
        if (process.platform === 'darwin' && input.elevated) throw new Error('Trên macOS, hãy mở Android Monitor bằng quyền người dùng hiện tại.');
        const job = startJob('monitor', 'Mở Android Device Monitor', tools.monitor, async log => {
          if (process.platform === 'darwin') return launchMacMonitor(tools.monitor, { onOutput: log });
          const script = `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding; try { Start-Process -FilePath '${tools.monitor.replaceAll("'", "''")}' ${input.elevated ? '-Verb RunAs' : ''} -WindowStyle Hidden; Write-Output 'Đã gửi yêu cầu mở Android Monitor.' } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`;
          return execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-InputFormat', 'Text', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { onOutput: log, timeout: 120000 });
        }); return json(res, 202, job);
      }
      if (url.pathname.startsWith('/api/rc/')) return await proxyRc(req, res, url);
      if (req.method === 'POST' && url.pathname === '/api/perf/tools/install') {
        const input = await body(req);
        const target = ['python', 'pmd3'].includes(input.target) ? input.target : null;
        if (!target) throw new Error('Không rõ cần cài gì.');
        if (perf.sessions.busy) throw new Error('Đang có phiên đo hiệu năng. Dừng phiên đo trước khi cài công cụ.');
        const title = target === 'python' ? 'Cài Python cho đo iOS' : 'Cài pymobiledevice3 cho đo iOS';
        const job = startJob('perf-install', title, title, log => installIosTool(target, settings, { log }));
        return json(res, 202, job);
      }
      if (await perf.handle(req, res, url, { json, body })) return;
      if (req.method === 'DELETE' && url.pathname === '/api/jobs') {
        if (jobs.some(j => j.status === 'running')) throw new Error('Không thể xóa lịch sử khi có lệnh đang chạy.');
        jobs.length = 0; persist(); return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'API không tồn tại.' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method không được hỗ trợ.' });
    const assets = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/json-tools.js': ['json-tools.js', 'text/javascript; charset=utf-8'], '/json-ui.js': ['json-ui.js', 'text/javascript; charset=utf-8'], '/csv-tools.js': ['csv-tools.js', 'text/javascript; charset=utf-8'], '/csv-ui.js': ['csv-ui.js', 'text/javascript; charset=utf-8'], '/toml-tools.js': ['toml-tools.js', 'text/javascript; charset=utf-8'], '/config-ui.js': ['config-ui.js', 'text/javascript; charset=utf-8'], '/code-editor.js': ['code-editor.js', 'text/javascript; charset=utf-8'], '/update-ui.js': ['update-ui.js', 'text/javascript; charset=utf-8'], '/perf-tools.js': ['perf-tools.js', 'text/javascript; charset=utf-8'], '/perf-ui.js': ['perf-ui.js', 'text/javascript; charset=utf-8'], '/perf-chart.js': ['perf-chart.js', 'text/javascript; charset=utf-8'], '/rc-sandbox-ui.js': ['rc-sandbox-ui.js', 'text/javascript; charset=utf-8'], '/rc-sandbox-embed.css': ['rc-sandbox-embed.css', 'text/css; charset=utf-8'], '/rc-sandbox/markup.html': ['rc-sandbox/markup.html', 'text/html; charset=utf-8'], '/rc-sandbox/sandbox.js': ['rc-sandbox/sandbox.js', 'text/javascript; charset=utf-8'], '/rc-sandbox/sandbox.css': ['rc-sandbox/sandbox.css', 'text/css; charset=utf-8'], '/rc-sandbox/qrcode.js': ['rc-sandbox/qrcode.js', 'text/javascript; charset=utf-8'], '/favicon.svg': ['favicon.svg', 'image/svg+xml'] };
    const asset = assets[url.pathname]; if (!asset) return json(res, 404, { error: 'Không tìm thấy trang.' });
    res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-cache', 'Content-Security-Policy': "default-src 'self'; style-src 'self' https://fonts.googleapis.com; style-src-attr 'unsafe-inline'; font-src https://fonts.gstatic.com; img-src 'self' data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" });
    res.end(req.method === 'HEAD' ? undefined : await readFile(path.join(root, 'public', asset[0])));
  } catch (error) { if (!res.headersSent && !res.destroyed) json(res, 400, { error: error.message }); }
});
server.on('error', error => {
  rejectReady(error);
  if (error.code === 'EADDRINUSE') {
    const nextPort = port === 3211 ? 3212 : 3211;
    const instruction = process.platform === 'win32' ? `    $env:PORT = '${nextPort}'\n    npm start` : `    PORT=${nextPort} npm start`;
    console.error(`\n  Không thể khởi động devkit: cổng ${port} đang được sử dụng.\n  Nếu devkit đã chạy, mở http://localhost:${port}\n  Hoặc dừng phiên cũ bằng Ctrl+C và chạy lại.\n  Để dùng cổng khác:\n${instruction}\n`);
  } else {
    console.error(`\n  Không thể khởi động devkit: ${error.message}\n`);
  }
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  port = server.address().port;
  console.log('\n  devkit · Your everyday dev companion\n  Open http://localhost:' + port + '\n  Local only · Ctrl+C to stop\n');
  resolveReady({ port, url: 'http://127.0.0.1:' + port });
});
let stopPromise;
export function stopServer() {
  if (stopPromise) return stopPromise;
  shuttingDown = true;
  stopPromise = (async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    // Save the running performance session before its collector processes are killed.
    await perf.stop('SHUTDOWN').catch(console.error);
    await stopCommands();
    await Promise.allSettled([...runningTasks]);
    await saveQueue.catch(() => {});
    await closed;
  })();
  return stopPromise;
}
