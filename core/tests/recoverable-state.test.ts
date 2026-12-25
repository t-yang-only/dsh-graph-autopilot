import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAutopilotState, writeAutopilotState, enqueueInstruction, listInstructions } from '../autopilot.ts';
import { stateRecoveryWarnings } from '../recoverable-state.ts';
function fixture(fn: (root: string) => void) { const root = mkdtempSync(join(tmpdir(), 'recoverable-state-')); try { fn(root); } finally { rmSync(root, {recursive:true,force:true}); } }
test('NUL-filled primary recovers exact routes, switches and prompts from verified snapshot', () => fixture(root => {
  const state = writeAutopilotState(root, { schedulerPaused: true, globalPrompt: 'Keep original project instructions', modelRoutes: { review: { backend:'codex', model:'chosen-model' } } });
  const file=join(root,'autopilot.json');writeFileSync(file,Buffer.alloc(8640));
  assert.deepEqual(readAutopilotState(root),state);
  assert.equal(readFileSync(file).every(v=>v===0),true,'read preserves damaged original');
  assert.equal(stateRecoveryWarnings(root)[0]?.source,'autopilot.json.last-good');
  writeAutopilotState(root,{managerLastRun:'2026-10-21T00:00:00Z'});
  assert.deepEqual(readAutopilotState(root).modelRoutes,state.modelRoutes);
  assert.ok(readdirSync(root).some(f=>f.startsWith('autopilot.json.corrupt-')));
  assert.deepEqual(stateRecoveryWarnings(root),[]);
}));
test('corrupt state and invalid snapshots remain diagnosable, never reset defaults', () => fixture(root => {
  const file=join(root,'autopilot.json');writeFileSync(file,Buffer.alloc(8640));writeFileSync(file+'.last-good','[]');
  assert.throws(()=>readAutopilotState(root),/unreadable/);
  assert.equal(readFileSync(file).length,8640);
}));
test('outbox recovery retains pending instruction IDs and text without duplicate insertion', () => fixture(root => {
  const record=enqueueInstruction(root,{goal:'g-001',text:'Keep this instruction',deduplicate:true});
  writeFileSync(join(root,'autopilot-instructions.json'),Buffer.alloc(100));
  assert.ok(listInstructions(root).some(x=>x.id===record.id&&x.text===record.text));
  assert.equal(enqueueInstruction(root,{goal:'g-001',text:'Keep this instruction',deduplicate:true}).id,record.id);
}));


test('missing primary recovers existing snapshot and missing instruction text is retained', () => fixture(root => {
  const expected=writeAutopilotState(root,{globalPrompt:'Keep route',concurrencyLimit:16});
  unlinkSync(join(root,'autopilot.json'));
  assert.deepEqual(readAutopilotState(root),expected);
  writeFileSync(join(root,'autopilot-instructions.json'),JSON.stringify({instructions:[{id:'original-id',goal:'g-001',text:'',status:'queued',delivery:'guide',recoveryMissing:true}]}));
  const records=listInstructions(root,{pending:true});
  assert.equal(records.length,1);assert.equal(records[0].id,'original-id');assert.equal(records[0].recoveryMissing,true);
}));
