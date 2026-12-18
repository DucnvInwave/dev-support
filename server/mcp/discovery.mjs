import os from 'node:os';
import path from 'node:path';
import { mkdir, readFile, writeFile, rename, rm, chmod } from 'node:fs/promises';

/**
 * A fixed per-user file telling the stdio bridge where the running Devkit is.
 * The desktop app picks a free port each launch, so the URL cannot live in the agent config.
 */
export const discoveryPath = (env = process.env) => path.resolve(env.DEVKIT_MCP_DISCOVERY || path.join(os.homedir(), '.devkit', 'mcp-endpoint.json'));

export async function readDiscovery(file = discoveryPath()) {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    const url = new URL(data.url);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || typeof data.token !== 'string') return null;
    return data;
  } catch { return null; }
}

export function createDiscovery({ file = discoveryPath(), instance, version }) {
  let queue = Promise.resolve();
  const serial = task => { queue = queue.catch(() => {}).then(task); return queue; };
  return {
    file,
    publish: ({ url, token }) => serial(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      await writeFile(temp, JSON.stringify({ url, token, pid: process.pid, instance, version, startedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
      await rename(temp, file);
      if (process.platform !== 'win32') await chmod(file, 0o600).catch(() => {});
    }),
    /** Removes the file only while it still describes this process, never another Devkit's. */
    withdraw: () => serial(async () => {
      const current = await readDiscovery(file);
      if (current?.instance === instance) await rm(file, { force: true });
    })
  };
}
