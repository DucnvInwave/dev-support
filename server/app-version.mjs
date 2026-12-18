import path from 'node:path';
import { readFile } from 'node:fs/promises';

/**
 * Reads the Devkit version from package.json next to `server/`.
 * In the packaged app `server/` is unpacked to app.asar.unpacked while package.json stays
 * inside app.asar, which Electron (also with ELECTRON_RUN_AS_NODE) can read like a folder.
 */
export async function readAppVersion(root) {
  const candidates = [path.join(root, 'package.json')];
  if (path.basename(root) === 'app.asar.unpacked') candidates.push(path.join(path.dirname(root), 'app.asar', 'package.json'));
  for (const file of candidates) {
    try { const version = JSON.parse(await readFile(file, 'utf8')).version; if (typeof version === 'string') return version; } catch {}
  }
  return '';
}
