import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { init } from '../ops.ts';
import { recommendationScanDue, writeAutopilotState } from '../autopilot.ts';
import { recordModelRouteResult } from '../model-route-health.ts';

const route = { backend: 'codex' as const, model: 'gpt-6.1-sol', reasoning_effort: 'high' };

test('automatic recommendation scan waits for its manager wakeup retry, including a changed direction', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-scan-manager-backoff-'));
  try {
    init(root);
    const now = Date.now();
    writeAutopilotState(root, {
      steward: { enabled: true },
      managerWakeupBackoff: {
        'recommendation-scan': { attempts: 1, retryAt: new Date(now + 300_000).toISOString(), error: 'supervisor unavailable' },
      },
    });
    for (let offset = 0; offset < 300_000; offset += 60_000) {
      assert.equal(recommendationScanDue(root, now + offset), false, `timer at ${offset} must not schedule a suppressed wakeup`);
    }
    writeAutopilotState(root, { globalPrompt: 'The owner changed direction during retry' });
    assert.equal(recommendationScanDue(root, now + 299_999), false);
    assert.equal(recommendationScanDue(root, now + 300_000), true, 'retry should resume when the wakeup backoff expires');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scan waits for both route and manager wakeup backoff', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-scan-both-backoffs-'));
  try {
    init(root);
    const now = Date.now();
    writeAutopilotState(root, {
      steward: { enabled: true },
      managerWakeupBackoff: {
        'recommendation-scan': { attempts: 1, retryAt: new Date(now + 120_000).toISOString(), error: 'supervisor unavailable' },
      },
    });
    recordModelRouteResult(root, route, { stopReason: 'error' }, now, now + 1);
    assert.equal(recommendationScanDue(root, now + 60_001), false);
    assert.equal(recommendationScanDue(root, now + 120_000), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unrelated manager failures and local scans are not blocked by recommendation wakeup backoff', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-scan-unrelated-backoff-'));
  try {
    init(root);
    const now = Date.now();
    const entry = { attempts: 1, retryAt: new Date(now + 300_000).toISOString(), error: 'supervisor unavailable' };
    writeAutopilotState(root, { managerWakeupBackoff: { blocked: entry } });
    assert.equal(recommendationScanDue(root, now), true);
    writeAutopilotState(root, { managerWakeupBackoff: { 'recommendation-scan': entry }, modelRoutes: { recommendation: null } });
    assert.equal(recommendationScanDue(root, now), true, 'local scanning does not need a manager wakeup');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
