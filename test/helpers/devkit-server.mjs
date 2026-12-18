import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../..', import.meta.url));
const freePort = async () => { const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const { port } = server.address(); await new Promise(resolve => server.close(resolve)); return port; };

/** Starts a real Devkit server with isolated data and discovery file. */
export async function startDevkit(t, { vars = {}, mcp } = {}) {
  const temp = await mkdtemp(path.join(tmpdir(), 'devkit-mcp-server-'));
  const port = await freePort();
  const discovery = path.join(temp, 'discovery', 'mcp-endpoint.json');
  if (mcp) await writeFile(path.join(temp, 'mcp.json'), JSON.stringify(mcp));
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd, windowsHide: true, env: { ...process.env, PORT: String(port), DEVKIT_DATA_DIR: temp, DEVKIT_MCP_DISCOVERY: discovery, DEVKIT_PERF_MOCK: '1', ...vars }, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  t.after(async () => { child.kill(); await closed; await rm(temp, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Server startup timed out')), 10000); child.once('error', reject); child.stdout.on('data', chunk => { if (String(chunk).includes('Open http://')) { clearTimeout(timer); resolve(); } }); });
  const base = `http://127.0.0.1:${port}`;
  const { token } = await fetch(base + '/api/session').then(r => r.json());
  const admin = (data, headers = {}) => fetch(base + '/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Devkit-Token': token, ...headers }, body: JSON.stringify(data) });
  return { base, port, temp, discovery, token, admin, child, closed };
}

