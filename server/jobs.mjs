import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

export const BUSY_MESSAGE = 'Một lệnh đang chạy. Vui lòng chờ hoàn tất.';
const MAX_JOBS = 100, MAX_OUTPUT = 200000;

/**
 * History of commands run by Devkit (UI or MCP). Only one job runs at a time.
 * `origin` records who started the job: 'ui' (default, also for old history) or 'mcp'.
 */
export async function createJobStore({ file }) {
  let saved = [];
  try { saved = JSON.parse(await readFile(file, 'utf8')); } catch {}
  if (!Array.isArray(saved)) saved = [];
  const list = saved.map(job => ['running', 'queued'].includes(job.status) ? { ...job, status: 'error', output: `${job.output || ''}\nServer đã dừng trước khi xác nhận kết quả.` } : job);
  const runningTasks = new Set();
  // Promises are kept outside the job objects so they never reach JSON responses.
  const completions = new Map();
  let saveQueue = Promise.resolve();
  const persist = () => { saveQueue = saveQueue.catch(() => {}).then(() => writeFile(file, JSON.stringify(list.slice(0, MAX_JOBS), null, 2))); saveQueue.catch(console.error); };

  return {
    list,
    running: () => list.find(job => job.status === 'running') || null,
    get: id => list.find(job => job.id === id) || null,
    /** Resolves with the job once it has finished (success or error). */
    completion: id => completions.get(id) || Promise.resolve(list.find(job => job.id === id) || null),
    start(type, title, command, task, { origin = 'ui' } = {}) {
      const busy = list.find(job => job.status === 'running');
      if (busy) throw Object.assign(new Error(BUSY_MESSAGE), { code: 'JOB_RUNNING', jobId: busy.id });
      const job = { id: randomUUID(), type, title, command, origin, status: 'running', createdAt: new Date().toISOString(), output: '' };
      list.unshift(job); list.splice(MAX_JOBS); persist();
      const log = text => { job.output = (job.output + text).slice(-MAX_OUTPUT); };
      const completion = Promise.resolve().then(() => task(log)).then(result => {
        job.status = result.code === 0 ? 'success' : 'error';
        if (!job.output.trim()) log(result.code === 0 ? 'Lệnh đã thực thi thành công.\n' : `Lệnh kết thúc với mã lỗi ${result.code}.\n`);
      }).catch(error => { job.status = 'error'; log(`\n${error.message}\n`); }).finally(() => { job.finishedAt = new Date().toISOString(); persist(); runningTasks.delete(completion); completions.delete(job.id); }).then(() => job);
      runningTasks.add(completion); completions.set(job.id, completion);
      return job;
    },
    clear() {
      if (list.some(job => job.status === 'running')) throw new Error('Không thể xóa lịch sử khi có lệnh đang chạy.');
      list.length = 0; persist();
    },
    /** Waits for running jobs and pending writes; used on shutdown. */
    async settle() { await Promise.allSettled([...runningTasks]); await saveQueue.catch(() => {}); }
  };
}
