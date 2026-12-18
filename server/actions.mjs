import path from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { resolveTools, execute, inspectJava, parseDevices, debugArgs, firebaseInvocation, validateZip, validSerial, validAppId } from './tools.mjs';

export const ADB_MISSING = 'Chưa tìm thấy ADB. Cấu hình Android SDK trong Cài đặt.';
export const FIREBASE_MISSING = 'Chưa tìm thấy Firebase CLI. Cài npm install -g firebase-tools và chạy firebase login.';
const DEBUG_PROP = 'debug.firebase.analytics.app';

/** Operations shared by the HTTP API and the MCP server, so both behave the same way. */
export function createActions({ jobs, getSettings, dataDir, run = execute, findTools = resolveTools, java: checkJava = inspectJava }) {
  // Firebase/Java extract .crashlytics relative to cwd; installed app folders may be read-only.
  const firebaseWorkspace = path.join(dataDir, 'firebase-workspace');
  const adb = async () => { const tools = await findTools(getSettings()); if (!tools.adb) throw new Error(ADB_MISSING); return tools.adb; };

  return {
    async status() {
      const tools = await findTools(getSettings()); let devices = [], adbError = '';
      if (tools.adb) { try { const result = await run(tools.adb, ['devices', '-l'], { timeout: 12000 }); if (result.code === 0) devices = parseDevices(result.output); else adbError = result.output; } catch (error) { adbError = error.message; } }
      return { tools, devices, adbError, platform: process.platform };
    },
    async debugState(serial) {
      if (!validSerial(serial)) throw new Error('Thiết bị không hợp lệ.');
      const result = await run(await adb(), ['-s', serial, 'shell', 'getprop', DEBUG_PROP]);
      if (result.code !== 0) throw new Error(result.output || 'Không đọc được trạng thái DebugView.');
      return { packageName: result.output.trim() };
    },
    async setDebug({ serial, packageName, enabled, origin = 'ui' }) {
      if (typeof enabled !== 'boolean') throw new Error('Trạng thái debug không hợp lệ.');
      const args = debugArgs(serial, packageName, enabled);
      const file = await adb();
      return jobs.start('debug', enabled ? 'Bật Firebase DebugView' : 'Tắt Firebase DebugView', `adb ${args.join(' ')}`, async log => {
        const result = await run(file, args, { onOutput: log });
        if (result.code === 0) {
          const check = await run(file, ['-s', serial, 'shell', 'getprop', DEBUG_PROP]);
          if (check.code !== 0 || check.output.trim() !== (enabled ? packageName : '.none.')) throw new Error('Không xác nhận được thuộc tính debug trên thiết bị.');
          log(`DebugView ${enabled ? `đã bật cho ${packageName}` : 'đã tắt'} trên ${serial}.\n`);
        } return result;
      }, { origin });
    },
    /**
     * Uploads a symbols ZIP with the Firebase CLI as a background job.
     * `ownsFile` marks a temporary copy Devkit created (deleted afterwards); a user's own file is never touched.
     */
    async uploadSymbols({ appId, file, ownsFile, origin = 'ui' }) {
      const cleanup = () => ownsFile ? rm(file, { force: true }) : Promise.resolve();
      try {
        if (!validAppId(appId)) throw new Error('Firebase App ID Android không hợp lệ.');
        const tools = await findTools(getSettings()); if (!tools.firebase) throw new Error(FIREBASE_MISSING);
        await validateZip(file);
        await mkdir(firebaseWorkspace, { recursive: true });
        const invocation = await firebaseInvocation(tools.firebase, appId, file);
        return jobs.start('symbols', 'Upload Crashlytics symbols', `firebase crashlytics:symbols:upload --app=${appId} "${ownsFile ? 'symbols.zip' : path.basename(file)}" --debug`, async log => {
          try {
            const java = await checkJava();
            log('[Java] ' + java.message + '\n');
            // Keep running the CLI so its own stderr explains any remaining Buildtools failure.
            return await run(invocation.file, invocation.args, { onOutput: log, timeout: 20 * 60 * 1000, cwd: firebaseWorkspace, env: java.env });
          } finally { await cleanup(); }
        }, { origin });
      } catch (error) { await cleanup(); throw error; }
    }
  };
}
