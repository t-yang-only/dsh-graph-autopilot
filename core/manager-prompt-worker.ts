import {Worker} from 'node:worker_threads';
import {resolve} from 'node:path';
import {shutdownAllows} from './shutdown.ts';

/** Check both sides of the async boundary, before spawning or nudging a resident manager. */
export async function resolveManagerPromptForDispatch(prompt: string | (() => Promise<string>),
  state: () => any, goal: string | null = null): Promise<string> {
  const before = state();
  if (!shutdownAllows(before, goal)) throw new Error('Graph stopped; manager prompt dispatch refused');
  const cutoff = before.shutdown?.requestedAt;
  const text = typeof prompt === 'function' ? await prompt() : prompt;
  const after = state();
  if (!shutdownAllows(after, goal) || cutoff !== after.shutdown?.requestedAt)
    throw new Error('Graph stopped while building manager prompt; dispatch refused');
  return text;
}

const source = `import {parentPort,workerData} from 'node:worker_threads';
try {
 const api=await import(workerData.module);
 parentPort.postMessage({ok:true,value:await api.buildManagerPrompt(...workerData.args)});
} catch(error) { parentPort.postMessage({ok:false,error:String(error?.message??error)}); }`;

/** A host-owned queue. Only unfinished reads are shared; later requests always see fresh state. */
export function createManagerPromptBuilder(options: {
  module?: string; concurrency?: number; maxPending?: number; timeoutMs?: number;
} = {}) {
  const module = options.module ?? new URL(import.meta.url.endsWith('.ts') ? './autopilot.ts' : './autopilot.js', import.meta.url).href;
  const limit = Math.max(1, Math.floor(options.concurrency ?? 2));
  const maxPending = Math.max(limit, Math.floor(options.maxPending ?? 32));
  const timeout = Math.max(1, options.timeoutMs ?? 30_000);
  type Job = {key: string; args: string[]; promise: Promise<string>; resolve: (value: string) => void;
    reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout>; worker?: Worker; settled: boolean};
  const pending = new Map<string, Job>();
  const queue: Job[] = [];
  let active = 0, disposed = false;
  const finish = (job: Job, error?: Error, value?: string) => {
    if (job.settled) return;
    job.settled = true; clearTimeout(job.timer); pending.delete(job.key);
    if (error) job.reject(error); else job.resolve(value!);
  };
  const pump = () => {
    while (!disposed && active < limit && queue.length) {
      const job = queue.shift()!;
      if (job.settled) continue;
      let worker: Worker;
      try {
        worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), {
          workerData: {module, args: job.args}, execArgv: [],
        });
      } catch (error) { finish(job, error as Error); continue; }
      job.worker = worker; active++;
      let result: any, workerError: Error | undefined;
      worker.once('message', value => { result = value; });
      worker.once('error', error => { workerError = error as Error; });
      // Hold the slot until the thread really exits, including after timeout/terminate.
      worker.once('exit', code => {
        active--;
        if (workerError) finish(job, workerError);
        else if (code !== 0) finish(job, new Error(`Manager prompt worker exited with code ${code}`));
        else if (!result?.ok || typeof result.value !== 'string') finish(job, new Error(result?.error ?? 'Manager prompt worker returned no prompt'));
        else finish(job, undefined, result.value);
        pump();
      });
    }
  };
  return {
    build(root: string, workspace: string): Promise<string> {
      if (disposed) return Promise.reject(new Error('Manager prompt builder disposed'));
      const key = JSON.stringify([resolve(root), resolve(workspace)]);
      const existing = pending.get(key); if (existing) return existing.promise;
      if (pending.size >= maxPending) return Promise.reject(new Error('Manager prompt queue is full; retry later'));
      let accept!: Job['resolve'], reject!: Job['reject'];
      const promise = new Promise<string>((yes, no) => { accept = yes; reject = no; });
      const job: Job = {key, args: [root, workspace], promise, resolve: accept, reject, settled: false};
      job.timer = setTimeout(() => {
        finish(job, new Error(`Manager prompt timed out after ${timeout}ms`));
        if (job.worker) void job.worker.terminate();
        else { const index = queue.indexOf(job); if (index >= 0) queue.splice(index, 1); }
      }, timeout);
      pending.set(key, job); queue.push(job); pump(); return promise;
    },
    status() { return {active, pending: pending.size}; },
    get disposed() { return disposed; },
    dispose() {
      disposed = true;
      for (const job of pending.values()) {
        finish(job, new Error('Manager prompt builder disposed'));
        if (job.worker) void job.worker.terminate();
      }
      queue.length = 0;
    },
  };
}
