import path from 'node:path';
import { mkdir, readFile, writeFile, appendFile, rename, readdir, rm } from 'node:fs/promises';
import { perfError } from './errors.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const validSessionId = value => typeof value === 'string' && UUID.test(value);

/** Read an NDJSON file, skipping a torn last line left by a crash. */
async function readLines(file) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const items = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { items.push(JSON.parse(line)); } catch { /* incomplete line from an interrupted write */ }
  }
  return items;
}

export function createPerfStorage(root) {
  const dirOf = id => {
    if (!validSessionId(id)) throw perfError('INVALID_SESSION', 'Mã phiên đo không hợp lệ.');
    return path.join(root, id);
  };
  async function writeMeta(meta) {
    const dir = dirOf(meta.id), file = path.join(dir, 'session.json'), temp = file + '.tmp';
    await writeFile(temp, JSON.stringify(meta, null, 2));
    await rename(temp, file);
  }
  async function readMeta(id) {
    try { return JSON.parse(await readFile(path.join(dirOf(id), 'session.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) throw perfError('SESSION_NOT_FOUND', 'Không tìm thấy phiên đo.'); throw error; }
  }
  return {
    root,
    /** Folder of one saved session, or of all sessions when no id is given. */
    async folder(id) { if (id === undefined) { await mkdir(root, { recursive: true }); return root; } await readMeta(id); return dirOf(id); },
    async init() {
      await mkdir(root, { recursive: true });
      // Crash recovery: a session still marked recording was cut off by a stop or crash.
      const recovered = [];
      for (const meta of await this.list()) {
        if (meta.status !== 'recording') continue;
        meta.status = 'interrupted'; meta.endReason ||= 'DEVKIT_STOPPED';
        meta.endedAt ||= meta.lastFlushAt || meta.startedAt;
        await writeMeta(meta); recovered.push(meta.id);
      }
      return recovered;
    },
    async create(meta) { await mkdir(dirOf(meta.id), { recursive: true }); await writeMeta(meta); },
    writeMeta,
    readMeta,
    async append(id, samples, events) {
      const dir = dirOf(id);
      if (samples.length) await appendFile(path.join(dir, 'samples.ndjson'), samples.map(item => JSON.stringify(item)).join('\n') + '\n');
      if (events.length) await appendFile(path.join(dir, 'events.ndjson'), events.map(item => JSON.stringify(item)).join('\n') + '\n');
    },
    /** Logs live in their own file: they can be large and never travel with samples and events. */
    async appendLogs(id, logs) { if (logs.length) await appendFile(path.join(dirOf(id), 'logs.ndjson'), logs.map(item => JSON.stringify(item)).join('\n') + '\n'); },
    async readLogs(id) { await readMeta(id); return (await readLines(path.join(dirOf(id), 'logs.ndjson'))).sort((a, b) => a.elapsedMs - b.elapsedMs || a.id - b.id); },
    async read(id) {
      const dir = dirOf(id), meta = await readMeta(id);
      return { meta, samples: await readLines(path.join(dir, 'samples.ndjson')), events: await readLines(path.join(dir, 'events.ndjson')) };
    },
    async list() {
      let names;
      try { names = await readdir(root); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      const metas = [];
      for (const name of names.filter(validSessionId)) { try { metas.push(await readMeta(name)); } catch {} }
      return metas.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    },
    async remove(id) { const dir = dirOf(id); await readMeta(id); await rm(dir, { recursive: true, force: true }); }
  };
}
