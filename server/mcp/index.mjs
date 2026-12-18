import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createMcpConfig } from './config.mjs';
import { createDiscovery, discoveryPath } from './discovery.mjs';
import { createProtocol, ERRORS } from './protocol.mjs';
import { createTools } from './tools.mjs';
import { connectionCommands, bridgeLaunch } from './connection.mjs';
import { toolGuide, RESOURCE_TEMPLATES } from './catalog.mjs';

export const MCP_DISABLED = 'MCP đang tắt. Bật trong Devkit → MCP Server.';
const MAX_BODY = 64 * 1024;

/**
 * MCP inside the Devkit server: settings, discovery file and the /mcp endpoint
 * (Streamable HTTP, POST only, stateless). Shares jobs, perf and settings with the UI.
 */
export async function createMcpService({ dataDir, appVersion = '', instance = randomBytes(16).toString('hex'), env = process.env, services = {} }) {
  const config = await createMcpConfig({ file: path.join(dataDir, 'mcp.json') });
  const discovery = createDiscovery({ file: discoveryPath(env), instance, version: appVersion });
  const { handlers, resources } = createTools({ ...services, appVersion });
  const protocol = createProtocol({ handlers, resources, config, version: appVersion });
  let endpoint = null;

  const syncDiscovery = () => config.enabled && endpoint ? discovery.publish({ url: endpoint, token: config.token }) : discovery.withdraw();
  const send = (res, status, data, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(data === undefined ? undefined : JSON.stringify(data));
  };
  const rpcError = (code, message) => ({ jsonrpc: '2.0', id: null, error: { code, message } });

  return {
    config,
    discovery,
    protocol,
    /** Called once the HTTP server listens; the port is only known then. */
    async listening(origin) { endpoint = `${origin}/mcp`; await syncDiscovery().catch(error => console.error('MCP discovery:', error.message)); },
    adminState() {
      return { ...config.snapshot(), endpoint, token: config.token, discoveryFile: discovery.file, connect: connectionCommands({ launch: bridgeLaunch({ env }), endpoint, token: config.token }), tools: toolGuide(), resources: RESOURCE_TEMPLATES, activity: protocol.activity.list() };
    },
    async adminUpdate(input) {
      await config.update(input);
      await syncDiscovery();
      return this.adminState();
    },
    /** Handles /mcp. The caller has already checked the Host header. */
    async handleHttp(req, res, { allowedOrigins }) {
      if (req.headers.origin && !allowedOrigins.includes(req.headers.origin)) return send(res, 403, rpcError(ERRORS.invalidRequest, 'Origin không được phép.'));
      if (!config.enabled) return send(res, 403, rpcError(ERRORS.invalidRequest, MCP_DISABLED));
      if (!config.checkAuthorization(req.headers.authorization)) return send(res, 401, rpcError(ERRORS.invalidRequest, 'Token MCP không hợp lệ. Sao chép lại lệnh kết nối trong Devkit → MCP Server.'), { 'WWW-Authenticate': 'Bearer' });
      if (req.method !== 'POST') return send(res, 405, rpcError(ERRORS.invalidRequest, 'Chỉ hỗ trợ POST.'), { Allow: 'POST' });
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY) return send(res, 413, rpcError(ERRORS.invalidRequest, 'Request MCP quá lớn.')); chunks.push(chunk); }
      let message;
      try { message = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, rpcError(ERRORS.parse, 'JSON không hợp lệ.')); }
      const reply = await protocol.handle(message);
      if (reply === null) return send(res, 202);
      send(res, 200, reply);
    },
    async shutdown() { await discovery.withdraw().catch(() => {}); }
  };
}
