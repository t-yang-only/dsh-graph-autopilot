import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

function capture(source: string) {
  const start = source.indexOf('  const captureAttemptResults = (info) => {');
  const end = source.indexOf('\n  /** g-374：child_error', start);
  assert.ok(start >= 0 && end > start);
  const managerChildIndex = new Map<string, any>();
  const managerChildren = new Map<string, string>();
  const events: any[] = [];
  const fn = new Function(
    'createHash','managerChildIndex','managerChildren','appendEvent','ctx',
    'successfulManagerToolApply','extractManagerPayload','applyManagerBlockedActions',
    'recoverSemanticBlockedGoals','writeAttemptResults','findGoalFile','dirname','join',
    'existsSync','loadGoal','saveGoal','transition','summarizeFallbackWrite','summarizerIndex','childAttemptIndex',
    source.slice(start, end) + '; return captureAttemptResults;'
  )(
    createHash, managerChildIndex, managerChildren,
    (_root: string, event: any) => events.push(event), {},
    () => false, () => null, () => ({}), () => [], () => {}, () => '', () => '', (...x: any[]) => x.join('/'),
    () => false, () => ({ meta: {} }), () => {}, () => {}, () => {}, () => {}, new Map(), new Map(),
  );
  return { fn, managerChildIndex, managerChildren, events };
}

test('主管正常结束时释放工作区主管占位', () => {
  const file = process.env.GRAPH_HOST_SOURCE;
  const source = readFileSync(file ?? new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  const h = capture(source);
  h.managerChildren.set('root', 'child');
  h.managerChildIndex.set('child', { root: 'root', source: 'test' });
  h.fn({ id: 'child', stopReason: 'completed', lastAssistantMessage: [] });
  assert.equal(h.managerChildren.size, 0);
});
