#!/usr/bin/env node
// stdio ⇄ HTTP bridge for Claude Code, Codex and other MCP clients.
// It finds the running Devkit through the discovery file on every message, so a new
// port after a restart needs no agent reconfiguration. stdout carries only JSON-RPC.
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoveryPath, readDiscovery } from './mcp/discovery.mjs';
import { PROTOCOL_VERSIONS, SERVER_NAME, INSTRUCTIONS, RESOURCE_TEMPLATES, toolList } from './mcp/catalog.mjs';

export const NOT_RUNNING = 'Devkit chưa chạy hoặc chưa bật MCP. Mở Devkit và bật MCP trong Cài đặt.';
const TIMEOUT_MS = Number(process.env.DEVKIT_MCP_TIMEOUT_MS) || 180000;
const log = message => process.stderr.write(`[devkit-mcp] ${message}\n`);
const version = await readFile(new URL('../package.json', import.meta.url), 'utf8').then(text => JSON.parse(text).version, () => '');

/** Answers that do not need Devkit, used while it is closed so the agent still sees the tools. */
function offline(message, reason) {
  const reply = result => ({ jsonrpc: '2.0', id: message.id, result });
  switch (message.method) {
    case 'initialize': return reply({ protocolVersion: PROTOCOL_VERSIONS.includes(message.params?.protocolVersion) ? message.params.protocolVersion : PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } }, serverInfo: { name: SERVER_NAME, title: 'Devkit', version }, instructions: INSTRUCTIONS });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: toolList() });
    case 'resources/list': return reply({ resources: [] });
    case 'resources/templates/list': return reply({ resourceTemplates: RESOURCE_TEMPLATES });
    case 'tools/call': return reply({ content: [{ type: 'text', text: reason }], isError: true });
    default: return { jsonrpc: '2.0', id: message.id, error: { code: -32603, message: reason } };
  }
}

async function forward(message, file) {
  const target = await readDiscovery(file);
  if (!target) return { unavailable: NOT_RUNNING };
  let response;
  try {
    response = await fetch(target.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${target.token}` }, body: JSON.stringify(message), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    log(`Không kết nối được ${target.url}: ${error.cause?.code || error.name}`);
    return { unavailable: error.name === 'TimeoutError' ? 'Devkit không phản hồi kịp. Kiểm tra Lịch sử thao tác trong Devkit rồi thử lại.' : NOT_RUNNING };
  }
  // A different Devkit now owns the port: the discovery file is stale.
  const instance = response.headers.get('x-devkit-instance');
  if (instance && target.instance && instance !== target.instance) { await response.body?.cancel(); return { unavailable: NOT_RUNNING }; }
  if (response.status === 202) { await response.body?.cancel(); return { reply: null }; }
  let body = null;
  try { body = await response.json(); } catch {}
  if (response.ok && body) return { reply: body };
  const reason = body?.error?.message || NOT_RUNNING;
  log(`Devkit trả HTTP ${response.status}: ${reason}`);
  return { unavailable: response.status === 401 || response.status === 403 ? reason : NOT_RUNNING };
}

export async function handleLine(line, { file = discoveryPath(), write }) {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON không hợp lệ.' } }); return; }
  const result = await forward(message, file);
  if (result.reply !== undefined) { if (result.reply !== null) write(result.reply); return; }
  // Notifications and client responses never get a reply.
  if (message?.id === undefined || typeof message.method !== 'string') return;
  write(offline(message, result.unavailable));
}

const main = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (main) {
  const write = data => process.stdout.write(JSON.stringify(data) + '\n');
  const pending = new Set();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', line => {
    const task = handleLine(line, { write }).catch(error => log(error.stack || error.message)).finally(() => pending.delete(task));
    pending.add(task);
  });
  lines.on('close', async () => { await Promise.allSettled([...pending]); process.exit(0); });
}
