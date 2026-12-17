import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, appendFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createPerfStorage, validSessionId } from '../server/perf/storage.mjs';

async function withStorage(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'devkit-perf-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = createPerfStorage(path.join(dir, 'perf-sessions'));
  await storage.init();
  return { storage, dir };
}

test('session ids must be UUIDs so paths cannot escape the session folder', async t => {
  const { storage } = await withStorage(t);
  for (const id of ['../x', '..\\..\\Windows', 'a/b', '', 'abc', null]) {
    assert.equal(validSessionId(id), false);
    await assert.rejects(storage.read(id), { code: 'INVALID_SESSION' });
    await assert.rejects(storage.remove(id), { code: 'INVALID_SESSION' });
  }
});

test('stores metadata atomically, appends samples and skips a torn last line', async t => {
  const { storage } = await withStorage(t);
  const id = randomUUID();
  await storage.create({ id, status: 'recording', startedAt: '2026-12-17T09:00:00.000Z' });
  await storage.append(id, [{ seq: 1, value: 1 }, { seq: 2, value: 2 }], [{ id: 1, type: 'marker' }]);
  await appendFile(path.join(storage.root, id, 'samples.ndjson'), '{"seq":3,"val');
  const data = await storage.read(id);
  assert.deepEqual(data.samples.map(sample => sample.seq), [1, 2]);
  assert.equal(data.events.length, 1);
  await storage.writeMeta({ ...data.meta, status: 'completed' });
  assert.equal((await storage.readMeta(id)).status, 'completed');
  assert.deepEqual((await readdir(path.join(storage.root, id))).sort(), ['events.ndjson', 'samples.ndjson', 'session.json']);
});

test('startup marks unfinished sessions as interrupted and keeps their samples', async t => {
  const { storage } = await withStorage(t);
  const id = randomUUID(), done = randomUUID();
  await storage.create({ id, status: 'recording', startedAt: '2026-12-17T09:00:00.000Z', lastFlushAt: '2026-12-17T09:01:00.000Z' });
  await storage.create({ id: done, status: 'completed', startedAt: '2026-12-17T08:00:00.000Z' });
  await storage.append(id, [{ seq: 1, value: 5 }], []);
  const again = createPerfStorage(storage.root);
  assert.deepEqual(await again.init(), [id]);
  const data = await again.read(id);
  assert.equal(data.meta.status, 'interrupted');
  assert.equal(data.meta.endedAt, '2026-12-17T09:01:00.000Z');
  assert.equal(data.samples.length, 1);
  assert.equal((await again.readMeta(done)).status, 'completed');
  assert.deepEqual((await again.list()).map(meta => meta.id), [id, done]);
});

test('remove deletes a session folder and reports missing sessions', async t => {
  const { storage } = await withStorage(t);
  const id = randomUUID();
  await storage.create({ id, status: 'completed', startedAt: 'x' });
  await storage.remove(id);
  assert.deepEqual(await storage.list(), []);
  await assert.rejects(storage.remove(id), { code: 'SESSION_NOT_FOUND' });
});
