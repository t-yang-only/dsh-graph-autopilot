import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {resolveManagerPromptForDispatch} from '../manager-prompt-worker.ts';
import {managerWakeupSnapshot, managerWakeupDeadline} from '../autopilot.ts';

test('不同自动恢复入口必须共享准入，不得交替绕过恢复预算', async () => {
  const source = readFileSync(process.env.GRAPH_HOST_SOURCE ?? new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('  const spawnManagedManager = async ');
  const end = source.indexOf('  // A completed attempt with unchecked criteria', start);
  assert.ok(start > 0 && end > start);
  let admitted = 0, starts = 0;
  const run = new Function('resolveManagerPromptForDispatch','managerPromptBuilder','readAutopilotState','reserveManagerRecovery','collectManagerTaskReplies','spawnChild','indexManagerChild','appendEvent','ctx',
    'readSupervisorSession', 'managerWakeupSnapshot', 'managerWakeupDeadline', 'recordManagerWakeupFailure', 'clearManagerWakeupSnapshot',
    source.slice(start, end) + '; return spawnManagedManager;')(
    resolveManagerPromptForDispatch,{disposed:false},()=>({}),
    () => ({ allowed: ++admitted <= 3, reason: 'same_blocker_budget' }),
    () => [], async () => { starts++; return { childId: null, error: 'fixture' }; }, () => {}, () => {}, {},
    () => null, managerWakeupSnapshot, managerWakeupDeadline, () => {}, () => {},
  );
  for (const source of ['blocked','gatekeeper','advance-stalled','restart-recovery','blocked','gatekeeper']) {
    await run('graph:rec-manager', 'unchanged incident', {}, 'root', source);
  }
  assert.equal(starts, 3);
  await run('graph:rec-manager', 'explicit retry', {}, 'root', 'tool:manager.run');
  assert.equal(starts, 4, '主动重试不受自动恢复预算限制');
});
