import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, rename, chmod } from 'node:fs/promises';

export const PERMISSION_GROUPS = ['control', 'external'];
const TOKEN = /^[a-f0-9]{64}$/;
const newToken = () => randomBytes(32).toString('hex');

/**
 * MCP settings live in their own file (`mcp.json`): POST /api/settings rebuilds
 * settings.json from scratch and would drop any extra keys.
 */
export async function createMcpConfig({ file }) {
  let saved = {};
  try { saved = JSON.parse(await readFile(file, 'utf8')); } catch {}
  const state = {
    enabled: saved?.enabled === true,
    token: TOKEN.test(saved?.token) ? saved.token : newToken(),
    allow: Object.fromEntries(PERMISSION_GROUPS.map(group => [group, saved?.allow?.[group] === true]))
  };
  let queue = Promise.resolve();
  const save = () => {
    queue = queue.catch(() => {}).then(async () => {
      const temp = file + '.tmp';
      await writeFile(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
      await rename(temp, file);
      if (process.platform !== 'win32') await chmod(file, 0o600).catch(() => {});
    });
    return queue;
  };
  if (saved?.token !== state.token) await save();

  return {
    get enabled() { return state.enabled; },
    get token() { return state.token; },
    allowed: group => group === 'read' || state.allow[group] === true,
    snapshot: () => ({ enabled: state.enabled, allow: { ...state.allow } }),
    /** Applies { enabled?, allow?: { control?, external? } }. Unknown keys and non-boolean values are rejected. */
    async update(input) {
      if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('Cấu hình MCP không hợp lệ.');
      for (const key of Object.keys(input)) if (!['enabled', 'allow', 'rotateToken'].includes(key)) throw new Error('Cấu hình MCP không hợp lệ.');
      if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('Cấu hình MCP không hợp lệ.');
      if (input.rotateToken !== undefined && input.rotateToken !== true) throw new Error('Cấu hình MCP không hợp lệ.');
      if (input.allow !== undefined) {
        if (typeof input.allow !== 'object' || input.allow === null) throw new Error('Quyền MCP không hợp lệ.');
        for (const [group, value] of Object.entries(input.allow)) if (!PERMISSION_GROUPS.includes(group) || typeof value !== 'boolean') throw new Error('Quyền MCP không hợp lệ.');
      }
      if (input.enabled !== undefined) state.enabled = input.enabled;
      if (input.allow) Object.assign(state.allow, input.allow);
      if (input.rotateToken) state.token = newToken();
      await save();
      return this.snapshot();
    },
    rotateToken() { return this.update({ rotateToken: true }).then(() => state.token); },
    /** Constant-time comparison of an `Authorization: Bearer …` header value. */
    checkAuthorization(header) {
      const match = /^Bearer ([a-f0-9]{64})$/.exec(typeof header === 'string' ? header.trim() : '');
      if (!match) return false;
      return timingSafeEqual(Buffer.from(match[1]), Buffer.from(state.token));
    }
  };
}
