import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('host releases orphaned starting leases and reconciles before draining fast path', () => {
  const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  assert.match(source, /STARTING_LEASE_RECOVERY_MS\s*=\s*5\s*\*\s*60_000/);
  assert.match(source, /lease\.state === "starting" && !lease\.childId/);
  assert.match(source, /state:\s*"recovering"/);
  assert.match(source, /recoveryReason:\s*pending \? "starting-without-child-timeout-pending"/);

  const timer = source.indexOf('const autopilotManagerTimer = setInterval');
  const shutdown = source.indexOf('if (st.shutdown)', timer);
  const reconcile = source.indexOf('reconcileExecutionLeases(r)', timer);
  assert.ok(reconcile > timer && reconcile < shutdown, 'reconciliation must run before the shutdown fast path');
});
