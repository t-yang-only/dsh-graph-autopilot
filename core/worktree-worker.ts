import { Worker } from 'node:worker_threads';
import { resolve } from 'node:path';
import { GraphError } from './machine.ts';
import type { GitCleanlinessResult, PrepareWorktreeResult } from './worktree.ts';

const tails = new Map<string, Promise<unknown>>();
const workerSource = `import {parentPort,workerData} from 'node:worker_threads';
try {
 const api=await import(workerData.module);
 const value=await api[workerData.method](...workerData.args);
 parentPort.postMessage({ok:true,value});
} catch(error) {
 parentPort.postMessage({ok:false,error:{name:error?.name,message:String(error?.message??error)}});
}`;

/** Wait for both the response and a clean worker exit; a crash never authorizes dispatch. */
export function runWorktreeWorker(module: string, method: string, args: unknown[], options: {signal?: AbortSignal; timeoutMs?: number} = {}): Promise<any> {
  return new Promise((resolveResult, reject) => {
    if (options.signal?.aborted) { reject(new GraphError('Worktree worker aborted')); return; }
    const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(workerSource)), {
      workerData: { module, method, args }, execArgv: [],
    });
    let result: any, workerError: Error | undefined;
    const abort = () => { workerError = new GraphError('Worktree worker aborted'); void worker.terminate(); };
    options.signal?.addEventListener('abort', abort, {once: true});
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => {
      workerError = new GraphError(`Worktree worker timed out after ${options.timeoutMs}ms`);
      void worker.terminate();
    }, options.timeoutMs);
    worker.once('message', value => { result = value; });
    worker.once('error', error => { workerError = error as Error; });
    worker.once('exit', code => {
      clearTimeout(timer); options.signal?.removeEventListener('abort', abort);
      if (workerError) { reject(workerError); return; }
      if (code !== 0) { reject(new GraphError(`Worktree worker exited with code ${code}`)); return; }
      if (!result || typeof result.ok !== 'boolean') { reject(new GraphError('Worktree worker returned no result')); return; }
      if (!result.ok) { reject(new GraphError(result.error?.message ?? 'Worktree operation failed')); return; }
      resolveResult(result.value);
    });
  });
}

function operation(root: string, method: string, args: unknown[]): Promise<any> {
  const key = resolve(root);
  const previous = tails.get(key) ?? Promise.resolve();
  const module = new URL(import.meta.url.endsWith('.ts') ? './worktree.ts' : './worktree.js', import.meta.url).href;
  const pending = previous.catch(() => {}).then(() => runWorktreeWorker(module, method, args));
  tails.set(key, pending);
  void pending.finally(() => { if (tails.get(key) === pending) tails.delete(key); }).catch(() => {});
  return pending;
}

/** Preserve the synchronous APIs for CLI consumers; host dispatch must use these isolated operations. */
export function detectWorkspaceCleanlinessAsync(workspace: string): Promise<GitCleanlinessResult> {
  return operation(workspace, 'detectWorkspaceCleanliness', [workspace]);
}
export function prepareAttemptWorktreeAsync(root: string, goal: string, attempt: string,
  opts: { enabled: boolean; baselineCommit?: string | null; reason?: string | null }): Promise<PrepareWorktreeResult> {
  return operation(root, 'prepareAttemptWorktree', [root, goal, attempt, opts]);
}
