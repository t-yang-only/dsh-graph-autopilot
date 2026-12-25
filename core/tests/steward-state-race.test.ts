import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {init} from '../ops.ts';
import {readAutopilotState, writeAutopilotState} from '../autopilot.ts';

test('adoption completion cannot restore a stale steward snapshot after shutdown', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-steward-race-'));
  try {
    init(root);
    writeAutopilotState(root, {steward: {enabled:true, scanPrompt:'original', lastScanAt:'2026-01-01T00:00:00.000Z'}});
    const steward = readAutopilotState(root).steward;
    const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
    const needle = 'writeAutopilotState(r, { steward: { ...steward, lastAdoptAt: new Date().toISOString() } }, { actor: "system:autopilot" });';
    const replacement = /writeAutopilotState\(r, \{ steward: \{ (?:\.\.\.steward, )?lastAdoptAt: new Date\(\)\.toISOString\(\) \} \}, \{ actor: "system:autopilot" \}\);/;
    const match = source.match(replacement);
    assert.ok(match, 'adoption timestamp update must remain independently verifiable');
    // Another process updates the state after the timer read its snapshot.
    writeAutopilotState(root, {steward:{enabled:false, scanPrompt:'new direction', lastScanAt:'2026-02-01T00:00:00.000Z'}});
    new Function('r','steward','writeAutopilotState',match[0])(root, steward, writeAutopilotState);
    const after = readAutopilotState(root);
    assert.equal(after.steward.enabled, false, 'old timer must not re-enable stewardship');
    assert.equal(after.steward.scanPrompt, 'new direction');
    assert.equal(after.steward.lastScanAt, '2026-02-01T00:00:00.000Z');
    assert.ok(after.steward.lastAdoptAt);
  } finally { rmSync(root, {recursive:true,force:true}); }
});
