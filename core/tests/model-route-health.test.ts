import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeFailure, recordModelRouteResult, resetModelRouteHealth, routeRetryDiagnostic } from '../model-route-health.ts';
const route = { backend: 'codex' as const, model: 'selected-model' };
const failure = { stopReason: 'error', diagnostic: 'Product subagent failure (product: Codex; reason: account-model-unsupported)' };
test('structured access-policy refusals receive actionable diagnostics and a long cooldown without retaining messages', () => fixture(root => {
  for (const backend of ['codex', 'claude'] as const) {
    const selected = { backend, model: 'selected-model' };
    recordModelRouteResult(root, selected, { stopReason: 'error', diagnostic: 'Product subagent failure (product: Codex; stage: turn; category: access-policy) PRIVATE' }, 100, 200);
    const health = routeFailure(root, selected)!;
    assert.equal(health.code, 'access-policy');
    assert.equal(health.retryAt, 3_600_200);
    assert.match(routeRetryDiagnostic(health), /access policy/i);
    assert.match(routeRetryDiagnostic(health), /manual retry/i);
    assert.doesNotMatch(readFileSync(join(root, 'model-route-health.json'), 'utf8'), /PRIVATE|Product subagent/);
    resetModelRouteHealth(root, [selected]);
    assert.equal(routeFailure(root, selected), null);
  }
}));
test('unstructured mentions of access-policy remain transient failures', () => fixture(root => {
  recordModelRouteResult(root, route, { stopReason: 'error', diagnostic: 'network issue while reading access-policy documentation' }, 100, 200);
  assert.equal(routeFailure(root, route)!.code, 'external-run-failed');
  assert.equal(routeFailure(root, route)!.retryAt, 60_200);
}));
function fixture(fn: (root: string) => void) { const root = mkdtempSync(join(tmpdir(), 'route-health-')); try { fn(root); } finally { rmSync(root, { recursive: true, force: true }); } }
test('account/model failures persist across reads, isolate routes and retain no raw message', () => fixture(root => {
  recordModelRouteResult(root, route, failure, 100, 200);
  assert.equal(routeFailure(root, route)?.retryAt, 3_600_200);
  assert.equal(routeFailure(root, { ...route, model: 'other' }), null);
  assert.equal(routeFailure(root, { backend: 'host', provider: 'fixture-provider', model: 'google' }), null);
  assert.match(routeRetryDiagnostic(routeFailure(root, route)!), /account.*selected model/);
  assert.doesNotMatch(readFileSync(join(root, 'model-route-health.json'), 'utf8'), /Product subagent/);
}));
test('transient errors use capped backoff; success clears, cancellation and stale results cannot clear newer failures', () => fixture(root => {
  recordModelRouteResult(root, route, { stopReason: 'error', diagnostic: 'SECRET never persisted' }, 10, 20);
  assert.equal(routeFailure(root, route)?.retryAt, 60_020);
  recordModelRouteResult(root, route, { stopReason: 'completed' }, 15, 30);
  assert.equal(routeFailure(root, route)?.count, 1);
  recordModelRouteResult(root, route, { stopReason: 'aborted' }, 30, 40);
  assert.equal(routeFailure(root, route)?.count, 1);
  for (let n = 1; n <= 10; n++) recordModelRouteResult(root, route, { stopReason: 'error' }, n * 100, n * 100 + 1);
  assert.equal(routeFailure(root, route)!.retryAt - routeFailure(root, route)!.observedAt, 1_800_000);
  assert.doesNotMatch(readFileSync(join(root, 'model-route-health.json'), 'utf8'), /SECRET/);
  recordModelRouteResult(root, route, { stopReason: 'completed' }, 2000, 2001);
  assert.equal(routeFailure(root, route), null);
}));
test('manual retry clears only selected routes; corrupt health remains intact and diagnosable', () => fixture(root => {
  recordModelRouteResult(root, route, failure, 100, 200);
  const other = { ...route, model: 'other' };
  recordModelRouteResult(root, other, failure, 100, 200);
  resetModelRouteHealth(root, [route]);
  assert.equal(routeFailure(root, route), null); assert.ok(routeFailure(root, other));
  writeFileSync(join(root, 'model-route-health.json'), '{broken');
  assert.throws(() => routeFailure(root, route));
  assert.equal(readFileSync(join(root, 'model-route-health.json'), 'utf8'), '{broken');
}));
