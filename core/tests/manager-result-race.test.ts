import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolveManagerPromptForDispatch } from '../manager-prompt-worker.ts';

function harness(withPromise = true) {
  const source = readFileSync(process.env.GRAPH_HOST_SOURCE ?? new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  const entries = new Map<string, any>(), children = new Map([['root', 'child']]);
  const recommendations = new Map([['root', 'child']]);
  const state: any = {};
  let starts = 0;
  let deduped = false;
  const logs: any[] = [], timers: (() => void)[] = [];
  let resolve!: (value: any) => void;
  const resultPromise = new Promise<any>(yes => { resolve = yes; });
  const endStart = source.indexOf('      const mgrEntry = childId ? managerChildIndex.get(childId) : null;');
  const endStop = source.indexOf('      // g-374 F5', endStart);
  assert.ok(endStart > 0 && endStop > endStart);
  const finish = new Function('childId', 'info', 'managerChildIndex', 'managerChildren', 'appendEvent', source.slice(endStart, endStop));
  const append = (_root: string, event: any) => logs.push(event);
  const start = source.indexOf('  const spawnManagedManager = async ');
  const stop = source.indexOf('  // A completed attempt with unchecked criteria', start);
  assert.ok(start > 0 && stop > start);
  const run = new Function('resolveManagerPromptForDispatch', 'managerPromptBuilder', 'readAutopilotState', 'collectManagerTaskReplies', 'spawnChild', 'indexManagerChild', 'managerChildIndex', 'managerChildren', 'observedManagerResults', 'appendEvent', 'captureAttemptResults', 'subagentSpawnErrorText', 'ctx', 'createHash', 'managerRouteRetryKeys', 'setTimeout', 'readSupervisorSession','managerWakeupSnapshot','managerWakeupDeadline','recordManagerWakeupFailure','clearManagerWakeupSnapshot', source.slice(start, stop) + ';return spawnManagedManager;')(
    resolveManagerPromptForDispatch, { disposed: false }, () => state, () => [],
    async () => { starts++; return { childId: 'child', parentSessionId: 'parent', ...(withPromise && !deduped ? { resultPromise } : {}), ...(deduped ? { deduped: true } : {}), external_route: true, route_role: 'recommendation' }; },
    (id: string, entry: any) => entries.set(id, { ...entries.get(id), ...entry }), entries, children, new WeakSet(), append,
    (info: any) => finish(info.id, info, entries, children, append), (e: any) => String(e?.message ?? e), { get: () => undefined }, createHash, new Set(), (callback: () => void) => timers.push(callback), ()=>null,()=>({}),()=>undefined,()=>{},()=>{},
  );
  entries.set('child', { releaseLease: () => { if (recommendations.get('root') === 'child') recommendations.delete('root'); } });
  return { entries, children, recommendations, state, logs, timers, resolve, get starts(){return starts}, setDeduped:()=>{deduped=true}, wake: () => run('graph:rec-manager(review)', 'fixture', {}, 'root', 'recommendation-scan'), end: (reason = 'error') => finish('child', { stopReason: reason }, entries, children, append), flush: () => new Promise(r => setImmediate(r)) };
}

for (const order of ['event-first', 'result-first']) {
  test(`外部主管失败 ${order}：完整诊断与有界备用重试恰好一次`, async () => {
    const h = harness(); await h.wake();
    if (order === 'event-first') h.end();
    h.resolve({ stopReason: 'error', diagnostic: 'fixture access-policy failure' }); await h.flush();
    if (order === 'result-first') h.end();
    const failures = h.logs.filter(e => e.event === 'autopilot.manager_result_failed');
    assert.equal(failures.length, 1);
    assert.equal(failures[0].details.source, 'recommendation-scan');
    assert.equal(failures[0].details.diagnostic, 'fixture access-policy failure');
    assert.equal(h.timers.length, 1);
    assert.equal(h.entries.size, 0); assert.equal(h.children.size, 0);
    assert.equal(h.recommendations.size, 0);
  });
}

test('无结果Promise的主管结束仍立即结算并释放占位', async () => {
  const h = harness(false); await h.wake(); h.end();
  assert.equal(h.entries.size, 0); assert.equal(h.children.size, 0);
  assert.equal(h.logs.filter(e => e.event === 'autopilot.manager_result_failed').length, 1);
});

for (const order of ['event-first', 'result-first']) {
  test(`用户取消外部主管 ${order} 不能触发备用模型重新执行`, async () => {
    const h = harness(); await h.wake();
    if(order==='event-first')h.end('cancelled');
    h.resolve({ stopReason: 'cancelled' }); await h.flush();
    if(order==='result-first')h.end('cancelled');
    assert.equal(h.entries.size, 0); assert.equal(h.timers.length, 0);
  });
}

for (const stopped of [{schedulerPaused:true},{shutdown:{phase:'stopped'}},{shutdown:{phase:'forced'}}]) {
  test(`备用重试等待期间服从最新停止状态 ${JSON.stringify(stopped)}`, async()=>{
    const h=harness();await h.wake();h.resolve({stopReason:'error'});await h.flush();
    assert.equal(h.timers.length,1);Object.assign(h.state,stopped);h.timers[0]();await h.flush();
    assert.equal(h.starts,1);
  });
}

test('失败事件释放旧主管占位时保留新主管', async () => {
  const h = harness(); await h.wake(); h.children.set('root', 'new-child'); h.end();
  h.resolve({ stopReason: 'error' }); await h.flush();
  assert.equal(h.children.get('root'), 'new-child');
});

test('同一主管追加唤醒不能清除原结果Promise结算归属',async()=>{
 const h=harness();await h.wake();h.setDeduped();await h.wake();h.end();
 assert.equal(h.logs.filter(e=>e.event==='autopilot.manager_result_failed').length,0);
 h.resolve({stopReason:'error',diagnostic:'complete failure'});await h.flush();
 const failures=h.logs.filter(e=>e.event==='autopilot.manager_result_failed');
 assert.equal(failures.length,1);assert.equal(failures[0].details.diagnostic,'complete failure');
});

test('实际创建源码登记的推荐占位清理器只释放对应child',()=>{
 const source=readFileSync(process.env.GRAPH_HOST_SOURCE??new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const start=source.indexOf('      if (recommendationContext && started.childId) indexManagerChild(');
 const stop=source.indexOf('      if (external && label.startsWith("graph:deep-scan")',start);
 assert.ok(start>0&&stop>start);const entries=new Map<string,any>(),children=new Map([['root','child']]);
 const register=new Function('recommendationContext','started','indexManagerChild','rootForReq','supervisorId','children',source.slice(start,stop));
 register('context',{childId:'child'},(id:string,entry:any)=>entries.set(id,entry),'root','parent',children);
 const release=entries.get('child').releaseLease;assert.equal(typeof release,'function');
 children.set('root','replacement');release();assert.equal(children.get('root'),'replacement');
 children.set('root','child');release();assert.equal(children.size,0);
});
