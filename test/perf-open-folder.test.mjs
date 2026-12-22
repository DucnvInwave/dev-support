import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { folderCommand } from '../server/open-folder.mjs';
import { createPerfService } from '../server/perf/index.mjs';

test('each system uses its own file manager', () => {
  assert.deepEqual(folderCommand('D:\\a b', 'win32', { SystemRoot: 'C:\\Windows' }), { file: 'C:\\Windows\\explorer.exe', args: ['D:\\a b'] });
  assert.deepEqual(folderCommand('/a b', 'darwin'), { file: '/usr/bin/open', args: ['/a b'] });
  assert.deepEqual(folderCommand('/a', 'linux'), { file: 'xdg-open', args: ['/a'] });
});

test('open-folder opens the sessions folder or one saved session, and nothing else', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'devkit-perf-open-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const opened = []; let broken = false;
  const service = await createPerfService({ dataDir, getSettings: () => ({}), env: {}, showFolder: async directory => { if (broken) throw new Error('ENOENT'); opened.push(directory); } });
  const id = '11111111-1111-4111-8111-111111111111', root = path.join(dataDir, 'perf-sessions');
  await service.storage.create({ id, status: 'completed' });
  const call = async data => { const result = {}; await service.handle({ method: 'POST' }, {}, new URL('http://x/api/perf/open-folder'), { json: (_, code, body) => Object.assign(result, { code, body }), body: async () => data }); return result; };
  assert.equal((await call({})).code, 200);
  assert.equal((await call({ id })).code, 200);
  assert.deepEqual(opened, [root, path.join(root, id)]);
  for (const bad of ['../..', 'C:\\Windows', '', null, 5]) assert.equal((await call({ id: bad })).code, 400, String(bad));
  assert.equal((await call({ id: '22222222-2222-4222-8222-222222222222' })).code, 404);
  assert.equal(opened.length, 2);
  broken = true;
  const failed = await call({ id });
  assert.equal(failed.body.code, 'OPEN_FOLDER_FAILED'); assert.ok(failed.body.error.includes(id), 'the path is shown so it can be opened by hand');
});
