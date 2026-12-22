import path from 'node:path';
import { spawn } from 'node:child_process';
import { commandEnvironment } from './tools.mjs';

/** The file manager command for this system: File Explorer, Finder, or the Linux default. */
export function folderCommand(directory, platform = process.platform, env = process.env) {
  if (platform === 'win32') return { file: path.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'explorer.exe'), args: [directory] };
  return { file: platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', args: [directory] };
}

/** Resolves once the file manager has started. Its exit code is ignored: explorer.exe returns 1 even on success. */
export function openFolder(directory) {
  const { file, args } = folderCommand(directory);
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { shell: false, detached: true, stdio: 'ignore', env: commandEnvironment() });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
