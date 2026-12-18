import path from 'node:path';
import { TOOLS, RESOURCE_TEMPLATES, PROTOCOL_VERSIONS, SERVER_NAME, INSTRUCTIONS, GROUP_LABELS, toolList } from './catalog.mjs';

export const ERRORS = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 };
const ACTIVITY_SIZE = 50;

export const permissionMessage = group => `Quyền ${GROUP_LABELS[group].toLowerCase()} qua MCP đang tắt. Bật trong Devkit → Cài đặt → MCP.`;

/** Recent tool calls for the Settings page. In memory only; arguments are trimmed. */
export function createActivityLog(size = ACTIVITY_SIZE) {
  const entries = [];
  const mask = (args = {}) => {
    const masked = {};
    for (const [key, value] of Object.entries(args)) {
      if (key === 'zip_path' && typeof value === 'string') masked[key] = path.basename(value);
      else if (typeof value === 'string') masked[key] = value.length > 80 ? `${value.slice(0, 80)}…` : value;
      else masked[key] = value;
    }
    return masked;
  };
  return {
    add(tool, status, args, message = '') { entries.unshift({ at: new Date().toISOString(), tool, status, args: mask(args), message: String(message).slice(0, 200) }); entries.splice(size); },
    list: () => entries.slice()
  };
}

/** Checks arguments against the small JSON Schema subset used in the catalog. Returns an error message or ''. */
export function validateArguments(schema, args) {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return 'Tham số phải là object.';
  for (const key of schema.required || []) if (args[key] === undefined || args[key] === null || args[key] === '') return `Thiếu tham số "${key}".`;
  for (const [key, value] of Object.entries(args)) {
    const rule = schema.properties?.[key];
    if (!rule) { if (schema.additionalProperties === false) return `Tham số "${key}" không được hỗ trợ.`; continue; }
    if (value === undefined || value === null) continue;
    if (rule.type === 'string') {
      if (typeof value !== 'string') return `Tham số "${key}" phải là chuỗi.`;
      if (rule.maxLength && value.length > rule.maxLength) return `Tham số "${key}" dài quá ${rule.maxLength} ký tự.`;
      if (rule.enum && !rule.enum.includes(value)) return `Tham số "${key}" phải là một trong: ${rule.enum.join(', ')}.`;
      if (rule.pattern && !new RegExp(rule.pattern).test(value)) return `Tham số "${key}" không đúng định dạng.`;
    } else if (rule.type === 'integer') {
      if (!Number.isInteger(value)) return `Tham số "${key}" phải là số nguyên.`;
      if (rule.minimum !== undefined && value < rule.minimum) return `Tham số "${key}" phải từ ${rule.minimum} trở lên.`;
      if (rule.maximum !== undefined && value > rule.maximum) return `Tham số "${key}" tối đa ${rule.maximum}.`;
    }
  }
  return '';
}

const text = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);
const helpText = help => {
  if (!help) return '';
  if (typeof help === 'string') return help;
  return [help.summary, ...(help.commands || []).map(command => `  ${command}`), ...(help.links || []).map(link => `${link.label}: ${link.url}`), help.restart].filter(Boolean).join('\n');
};
/** Business errors become tool results with isError, so the agent can read and recover. */
export function errorResult(error) {
  const lines = [error.code && !/^E[A-Z]+$/.test(error.code) ? `[${error.code}] ${error.message}` : error.message];
  if (error.jobId) lines.push(`job_id đang chạy: ${error.jobId}`);
  const help = helpText(error.help); if (help) lines.push(`Hướng dẫn: ${help}`);
  return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
}

/**
 * Handles one JSON-RPC message. Returns the response object, or null for notifications.
 * `handlers` maps tool names to async (args) => result; `resources` provides list() and read(uri).
 */
export function createProtocol({ handlers, resources, config, activity = createActivityLog(), version = '' }) {
  const tools = new Map(TOOLS.map(item => [item.name, item]));

  async function callTool(params) {
    const name = params?.name, args = params?.arguments ?? {};
    const definition = typeof name === 'string' ? tools.get(name) : null;
    if (!definition) throw Object.assign(new Error(`Tool không tồn tại: ${String(name).slice(0, 80)}`), { rpc: ERRORS.invalidParams });
    if (!config.allowed(definition.group)) { activity.add(name, 'denied', args); return errorResult(new Error(permissionMessage(definition.group))); }
    const invalid = validateArguments(definition.inputSchema, args);
    if (invalid) { activity.add(name, 'error', typeof args === 'object' && args ? args : {}, invalid); return errorResult(new Error(invalid)); }
    try {
      const result = await handlers[name](args);
      activity.add(name, 'ok', args);
      return { content: [{ type: 'text', text: text(result) }] };
    } catch (error) {
      activity.add(name, 'error', args, error.message);
      return errorResult(error);
    }
  }

  const methods = {
    initialize: params => ({
      protocolVersion: PROTOCOL_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } },
      serverInfo: { name: SERVER_NAME, title: 'Devkit', version },
      instructions: INSTRUCTIONS
    }),
    ping: () => ({}),
    'tools/list': () => ({ tools: toolList() }),
    'tools/call': callTool,
    'resources/list': async () => ({ resources: await resources.list() }),
    'resources/templates/list': () => ({ resourceTemplates: RESOURCE_TEMPLATES }),
    'resources/read': async params => {
      if (typeof params?.uri !== 'string') throw Object.assign(new Error('Thiếu uri.'), { rpc: ERRORS.invalidParams });
      try { return { contents: [{ uri: params.uri, ...await resources.read(params.uri) }] }; }
      catch (error) { throw Object.assign(error, { rpc: ERRORS.invalidParams }); }
    }
  };

  return {
    activity,
    async handle(message) {
      if (Array.isArray(message)) return { jsonrpc: '2.0', id: null, error: { code: ERRORS.invalidRequest, message: 'Không hỗ trợ JSON-RPC batch.' } };
      if (typeof message !== 'object' || message === null || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        // A response or malformed message from the client: nothing to answer when it has no id.
        if (message && typeof message === 'object' && (message.id === undefined || (message.method === undefined && ('result' in message || 'error' in message)))) return null;
        return { jsonrpc: '2.0', id: message?.id ?? null, error: { code: ERRORS.invalidRequest, message: 'Request JSON-RPC không hợp lệ.' } };
      }
      const isNotification = message.id === undefined;
      if (isNotification) return null;
      const method = Object.hasOwn(methods, message.method) ? methods[message.method] : null;
      if (!method) return { jsonrpc: '2.0', id: message.id, error: { code: ERRORS.methodNotFound, message: `Method không được hỗ trợ: ${message.method.slice(0, 80)}` } };
      try { return { jsonrpc: '2.0', id: message.id, result: await method(message.params) }; }
      catch (error) { return { jsonrpc: '2.0', id: message.id, error: { code: error.rpc || ERRORS.internal, message: error.message } }; }
    }
  };
}
