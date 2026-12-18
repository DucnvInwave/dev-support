import { fileURLToPath } from 'node:url';

export const BRIDGE_PATH = fileURLToPath(new URL('../mcp-bridge.mjs', import.meta.url));

/** Quotes one argument for the shell the user is likely to paste into (PowerShell/cmd or a POSIX shell). */
export function shellQuote(value, platform = process.platform) {
  if (platform === 'win32') return /^[\w.:\\/-]+$/.test(value) ? value : `"${value.replaceAll('"', '\\"')}"`;
  return /^[\w.:/-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
/** TOML literal strings keep Windows backslashes as typed; fall back to a basic string when needed. */
export function tomlString(value) {
  if (!/['\r\n]/.test(value)) return `'${value}'`;
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\r', '\\r')}"`;
}

/**
 * How to start the stdio bridge on this machine. The installed app runs the bridge with its own
 * executable (ELECTRON_RUN_AS_NODE), so no separate Node install is needed.
 */
export function bridgeLaunch({ env = process.env, bridgePath = BRIDGE_PATH } = {}) {
  if (env.DEVKIT_ELECTRON === '1' && env.DEVKIT_NODE_EXECUTABLE) return { command: env.DEVKIT_NODE_EXECUTABLE, args: [bridgePath], env: { ELECTRON_RUN_AS_NODE: '1' } };
  return { command: 'node', args: [bridgePath], env: {} };
}

export function connectionCommands({ launch = bridgeLaunch(), platform = process.platform, endpoint = null, token = '' } = {}) {
  const quote = value => shellQuote(value, platform);
  const envFlags = Object.entries(launch.env).map(([key, value]) => `--env ${key}=${value}`);
  const claude = ['claude mcp add devkit --scope user', ...envFlags, '--', quote(launch.command), ...launch.args.map(quote)].join(' ');
  const envEntries = Object.entries(launch.env).map(([key, value]) => `${key} = ${tomlString(value)}`);
  const codex = [
    '[mcp_servers.devkit]',
    `command = ${tomlString(launch.command)}`,
    `args = [${launch.args.map(tomlString).join(', ')}]`,
    ...(envEntries.length ? [`env = { ${envEntries.join(', ')} }`] : [])
  ].join('\n');
  const http = endpoint ? {
    url: endpoint,
    header: `Authorization: Bearer ${token}`,
    claude: `claude mcp add devkit --scope user --transport http ${quote(endpoint)} --header ${quote(`Authorization: Bearer ${token}`)}`
  } : null;
  return { launch, claude, codex, http };
}
