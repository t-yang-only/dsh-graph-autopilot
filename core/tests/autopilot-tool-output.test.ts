import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../../dist/index.js';

test('autopilot tools register with the strict host output contract',()=>{
  const registered:any[]=[];
  const workspace=mkdtempSync(join(tmpdir(),'dsh-ap-output-'));
  const ctx:any={
    get:(name:string)=>name==='sandboxPolicy'?{workspaceRoot:workspace}:undefined,
    effect:(fn:any)=>fn(),
    tools:{get:()=>({}),register:(tool:any)=>{
      if (!tool.output?.schema || typeof tool.output.render !== 'function') throw new Error('output contract missing: '+tool.name);
      registered.push(tool); return ()=>{};
    }},
  };
  apply(ctx,{root:join(workspace,'.dsh-graph')});
  for(const name of ['autopilot_scan_recommend','autopilot_adopt','autopilot_run_lane','autopilot_stop_lane','autopilot_status','autopilot_set_global_prompt','autopilot_set_global_goal','autopilot_save_recommendations','autopilot_manager_apply','graph_collab_post','graph_ap_control','graph_collab_read']) {
    const tool=registered.find(t=>t.name===name);
    assert(tool,'not registered: '+name);
    const output=tool.output.render({}, {ok:true});
    assert.equal(output[0].type,'text');
    assert.deepEqual(JSON.parse(output[0].text),{ok:true});
  }
});

test('autopilot tool parameter schemas use standard JSON Schema item objects', () => {
  const registered:any[] = [];
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-ap-schema-'));
  const ctx:any = {
    get: (name:string) => name === 'sandboxPolicy' ? { workspaceRoot: workspace } : undefined,
    effect: (fn:any) => fn(),
    tools: { get: () => ({}), register: (tool:any) => { registered.push(tool); return () => {}; } },
  };
  apply(ctx, { root: join(workspace, '.dsh-graph') });
  const visit = (schema:any, path:string) => {
    if (!schema || typeof schema !== 'object') return;
    if (Object.prototype.hasOwnProperty.call(schema, 'items')) {
      assert.equal(typeof schema.items, 'object', `${path}.items must be a schema object`);
      visit(schema.items, `${path}.items`);
    }
    for (const [key, value] of Object.entries(schema.properties ?? {})) visit(value, `${path}.properties.${key}`);
    for (const [key, value] of Object.entries(schema.additionalProperties ?? {})) visit(value, `${path}.additionalProperties.${key}`);
  };
  for (const tool of registered) visit(tool.parameters, `${tool.name}.parameters`);
});
