import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createJobStore } from '../server/jobs.mjs';
import { createActions } from '../server/actions.mjs';

const APP_ID = '1:528923424982:android:46195f809d709f94';
const ZIP = Buffer.from('504b030414000000', 'hex');

async function setup(t, { run } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'devkit-actions-'));
  const firebase = path.join(dir, 'firebase.js');
  await writeFile(firebase, '// fake firebase CLI');
  const calls = [];
  const jobs = await createJobStore({ file: path.join(dir, 'history.json') });
  // Wait for pending history writes before removing the folder (ENOTEMPTY otherwise).
  t.after(async () => { await jobs.settle(); await rm(dir, { recursive: true, force: true }); });
  const actions = createActions({
    jobs, dataDir: dir, getSettings: () => ({}),
    findTools: async () => ({ adb: 'adb', firebase }),
    java: async () => ({ ready: true, env: process.env, message: 'java ok' }),
    run: run || (async (file, args) => { calls.push(args); return { code: 0, output: 'uploaded' }; })
  });
  return { dir, jobs, actions, calls };
}

test('uploadSymbols never deletes a user file (ownsFile: false)', async t => {
  const { dir, jobs, actions, calls } = await setup(t);
  const file = path.join(dir, 'my-symbols.zip');
  await writeFile(file, ZIP);
  const job = await actions.uploadSymbols({ appId: APP_ID, file, ownsFile: false, origin: 'mcp' });
  assert.equal(job.origin, 'mcp');
  assert.match(job.command, /my-symbols\.zip/);
  const done = await jobs.completion(job.id);
  assert.equal(done.status, 'success');
  assert.ok(calls.some(args => args.includes(file)), 'the CLI receives the original path');
  assert.deepEqual(await readFile(file), ZIP, 'the original file is untouched');
});

test('uploadSymbols deletes its own temporary file, also on failure', async t => {
  const { dir, jobs, actions } = await setup(t, { run: async () => ({ code: 1, output: 'denied' }) });
  const file = path.join(dir, 'temp.zip');
  await writeFile(file, ZIP);
  const job = await actions.uploadSymbols({ appId: APP_ID, file, ownsFile: true });
  assert.equal((await jobs.completion(job.id)).status, 'error');
  await assert.rejects(access(file));
  const broken = path.join(dir, 'broken.zip');
  await writeFile(broken, 'not a zip');
  await assert.rejects(actions.uploadSymbols({ appId: APP_ID, file: broken, ownsFile: true }), /ZIP/);
  await assert.rejects(access(broken));
  const kept = path.join(dir, 'kept.zip');
  await writeFile(kept, 'not a zip');
  await assert.rejects(actions.uploadSymbols({ appId: APP_ID, file: kept, ownsFile: false }), /ZIP/);
  await access(kept);
});

test('only one job runs at a time; the error names the running job', async t => {
  let release;
  const { dir, jobs, actions } = await setup(t, { run: () => new Promise(resolve => { release = () => resolve({ code: 0, output: '' }); }) });
  const file = path.join(dir, 'a.zip'); await writeFile(file, ZIP);
  const first = await actions.uploadSymbols({ appId: APP_ID, file, ownsFile: false });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(actions.setDebug({ serial: 'emulator-5554', packageName: 'com.a.b', enabled: true }), error => error.code === 'JOB_RUNNING' && error.jobId === first.id);
  release(); await jobs.completion(first.id);
  assert.equal(jobs.list[0].origin, 'ui');
});

test('job history from older versions loads without an origin and stays readable', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'devkit-jobs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'history.json'), JSON.stringify([{ id: 'x', type: 'debug', title: 'Bật', status: 'running', output: '' }]));
  const jobs = await createJobStore({ file: path.join(dir, 'history.json') });
  assert.equal(jobs.list[0].status, 'error');
  assert.equal(jobs.list[0].origin, undefined);
  assert.equal(await jobs.completion('x').then(job => job.id), 'x');
});
