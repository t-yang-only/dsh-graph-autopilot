import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {resolveManagerPromptForDispatch} from '../manager-prompt-worker.ts';
import {managerWakeupSnapshot, managerWakeupDeadline} from '../autopilot.ts';

test('并发恢复入口对同一存活主管只投递一次追加唤醒', async () => {
  const source = readFileSync(
    process.env.GRAPH_HOST_SOURCE ?? new URL('../../dsh-graph-host/index.js', import.meta.url),
    'utf8',
  );
  const start = source.indexOf('  const spawnManagedManager = async ');
  const end = source.indexOf('  // A completed attempt with unchecked criteria', start);
  assert.ok(start > 0 && end > start);

  const managerChildren = new Map<string, string>();
  const managerChildIndex = new Map<string, any>();
  const managerNudgeStarts = new Map<string, Promise<boolean>>();
  const events: any[] = [];
  const state: any = { managerNudgeHash: null, managerNudgeAt: null };
  let prompts = 0;
  const ctx = {
    get(name: string) {
      if (name !== 'subagents') return undefined;
      return {
        prompt: async () => {
          prompts++;
          await new Promise(resolve => setTimeout(resolve, 15));
          return { messageId: `m-${prompts}` };
        },
      };
    },
  };
  const spawnChild = async () => ({
    childId: 'child', parentSessionId: 'parent', deduped: true,
  });
  const writeAutopilotState = (_root: string, patch: any) => Object.assign(state, patch);
  const run = new Function(
    'resolveManagerPromptForDispatch','managerPromptBuilder',
    'reserveManagerRecovery', 'collectManagerTaskReplies', 'spawnChild',
    'indexManagerChild', 'managerChildIndex', 'managerChildren',
    'observedManagerResults', 'appendEvent', 'captureAttemptResults',
    'subagentSpawnErrorText', 'ctx', 'managerNudgeStarts',
    'readAutopilotState', 'writeAutopilotState', 'createHash',
    'randomUUID', 'isPromptReceiptAccepted',
    'readSupervisorSession', 'managerWakeupSnapshot', 'managerWakeupDeadline', 'recordManagerWakeupFailure', 'clearManagerWakeupSnapshot',
    source.slice(start, end) + '; return spawnManagedManager;',
  )(
    resolveManagerPromptForDispatch,{disposed:false},
    () => ({ allowed: true }),
    () => [],
    spawnChild,
    (id: string, entry: any) => managerChildIndex.set(id, entry),
    managerChildIndex,
    managerChildren,
    new WeakSet(),
    (_root: string, event: any) => events.push(event),
    () => {},
    (error: any) => String(error?.message ?? error),
    ctx,
    managerNudgeStarts,
    () => state,
    writeAutopilotState,
    createHash,
    () => 'request-id',
    (receipt: any) => receipt?.messageId === 'm-1',
    () => null, managerWakeupSnapshot, managerWakeupDeadline, () => {}, () => {},
  );

  await Promise.all([
    run('graph:rec-manager(blocked)', 'same blocker', {}, 'root', 'blocked'),
    run('graph:rec-manager(advance)', 'same blocker', {}, 'root', 'advance-stalled'),
  ]);
  assert.equal(prompts, 1);
  assert.equal(events.filter(e => e.event === 'autopilot.manager_nudge_delivered').length, 1);
  await run('graph:rec-manager(auto)', 'same blocker', {}, 'root', 'manager-timer');
  assert.equal(events.filter(e => e.event === 'autopilot.manager_wakeup_started').length, 1,
    '没有新唤醒或追加指令时不应重复写 wakeup_started');
  assert.equal(managerNudgeStarts.size, 0);
});

test('外部模型主管只等待结果，不走本地 prompt 唤醒通道', async () => {
  const source = readFileSync(
    process.env.GRAPH_HOST_SOURCE ?? new URL('../../dsh-graph-host/index.js', import.meta.url),
    'utf8',
  );
  const start = source.indexOf('  const spawnManagedManager = async ');
  const end = source.indexOf('  // A completed attempt with unchecked criteria', start);
  assert.ok(start > 0 && end > start);
  const entries = new Map<string, any>();
  const children = new Map<string, string>();
  let prompts = 0;
  const ctx = { get: () => ({ prompt: async () => { prompts++; return { messageId: 'unexpected' }; } }) };
  const state: any = {};
  const recommendationChildren = new Map<string,string>();
  const liveStart = source.indexOf('  const spawnChildOnce = async ');
  const liveEnd = source.indexOf('    const ac = new AbortController();',liveStart);
  assert.ok(liveStart>0&&liveEnd>liveStart);
  const dedupe = new Function('ctx','recommendationLabel','recommendationReviewContext','resolveSpawnParent','recommendationChildren','managerChildren','managerChildIndex','childLiveState',source.slice(liveStart,liveEnd)+'return {newStart:true};};return spawnChildOnce;')(
    ctx,()=>true,()=>null,async()=>({supervisorId:'parent',parent:{}}),recommendationChildren,children,entries,()=> 'gone',
  );
  let starts=0;
  const pendingResult=new Promise(()=>{});
  const spawnChild=async(...args:any[])=>{
    if(starts){return dedupe(...args);}
    starts++;recommendationChildren.set('root','external-child');
    return {childId:'external-child',parentSessionId:'parent',external_route:true,route_role:'recommendation',resultPromise:pendingResult};
  };
  const run = new Function(
    'resolveManagerPromptForDispatch','managerPromptBuilder','reserveManagerRecovery',
    'collectManagerTaskReplies','spawnChild','indexManagerChild','managerChildIndex',
    'managerChildren','observedManagerResults','appendEvent','captureAttemptResults',
    'subagentSpawnErrorText','ctx','managerNudgeStarts','readAutopilotState',
    'writeAutopilotState','createHash','randomUUID','isPromptReceiptAccepted',
    'readSupervisorSession', 'managerWakeupSnapshot', 'managerWakeupDeadline', 'recordManagerWakeupFailure', 'clearManagerWakeupSnapshot',
    source.slice(start, end) + '; return spawnManagedManager;',
  )(
    resolveManagerPromptForDispatch, { disposed: false }, () => ({ allowed: true }),
    () => [], spawnChild,
    (id: string, entry: any) => entries.set(id, {...entries.get(id),...entry}), entries, children, new WeakSet(),
    () => {}, () => {}, (error: any) => String(error?.message ?? error), ctx, new Map(), () => state,
    (_root: string, patch: any) => Object.assign(state, patch), createHash, () => 'request-id',
    (receipt: any) => receipt?.messageId === 'unexpected',
    () => null, managerWakeupSnapshot, managerWakeupDeadline, () => {}, () => {},
  );
  await run('graph:rec-manager(review)', 'external review', {}, 'root', 'recommendation-review');
  await Promise.all(Array.from({length:8},()=>run('graph:rec-manager(review)', 'new external context', {}, 'root', 'recommendation-review')));
  assert.equal(starts,1,'pending external work must keep its original dispatch');
  assert.equal(prompts, 0);
});
