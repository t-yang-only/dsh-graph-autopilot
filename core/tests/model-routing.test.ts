import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanExternalModelCatalogs, validateGraphRoute, resolveStewardDefaultRoute, modelProviderFor, parseReviewVerdict, normalizeModelRouteSetting } from '../model-routing.ts';
import { resolveModelRoute } from '../ops.ts';

test('route settings reject non-scalar form values before subagent admission', () => {
  assert.equal(normalizeModelRouteSetting('  codex  '), 'codex');
  assert.equal(normalizeModelRouteSetting({ value: 'codex' }), null);
  assert.equal(normalizeModelRouteSetting(() => 'codex'), null);
  assert.deepEqual(resolveModelRoute(
    { provider: { value: 'fixture-provider' } as any, model: null, reasoning_effort: undefined },
    { provider: null, model: null, mode: null, reasoning_effort: null },
    { subagentProvider: { value: 'fixture-provider' } as any, subagentModel: '  google ', subagentReasoningEffort: { value: 'max' } as any },
  ), { provider: null, model: 'google' });
});
import { startGraphChild } from '../subagent-start.ts';
import * as routing from '../model-routing.ts';

test('model discovery reads configured catalogs and aliases without exposing authentication', () => {
  const home = mkdtempSync(join(tmpdir(), 'graph-model-discovery-'));
  try {
    mkdirSync(join(home, '.codex')); mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.codex', 'config.toml'), 'model = "configured-codex"\nmodel_catalog_json = "catalog.json"\n');
    writeFileSync(join(home, '.codex', 'catalog.json'), JSON.stringify({ models: [{ slug: 'catalog-codex', display_name: 'Catalog model' }], api_key: 'DO_NOT_RETURN_THIS_FIELD' }));
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'custom-sonnet', ANTHROPIC_AUTH_TOKEN: 'DO_NOT_RETURN_THIS_FIELD' } }));
    const result = scanExternalModelCatalogs(home);
    assert.deepEqual(result.codex.models.map(m => m.id), ['catalog-codex', 'configured-codex']);
    assert.equal((result.codex as any).configuredModel, 'configured-codex');
    assert.deepEqual(result['claude-code'].models.map(m => m.id), ['opus', 'custom-sonnet']);
    assert.doesNotMatch(JSON.stringify(result), /DO_NOT_RETURN|AUTH_TOKEN|api_key/);
    writeFileSync(join(home, '.claude', 'settings.json'), '{broken');
    assert.match(scanExternalModelCatalogs(home)['claude-code'].diagnostic!, /parsed/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('recommendation recovery prefers the configured same-backend model before another backend', () => {
  const candidates = (routing as any).externalFallbackCandidates;
  assert.equal(typeof candidates, 'function');
  const route={backend:'codex',model:'gpt-6.1-sol',reasoning_effort:'high'};
  const catalogs={codex:{models:[{id:'gpt-6.1-sol'},{id:'GPT-6.1-Sol'}],configuredModel:'GPT-6.1-Sol'},'claude-code':{models:[{id:'opus'}],configuredModel:'opus'}};
  assert.deepEqual(candidates(route,catalogs).map((r:any)=>[r.backend,r.model]),[['codex','GPT-6.1-Sol'],['claude-code','opus']]);
  assert.equal(route.model,'gpt-6.1-sol','Stored route must remain unchanged');
  catalogs.codex.configuredModel='gpt-6.1-sol';
  assert.deepEqual(candidates(route,catalogs).map((r:any)=>r.backend),['claude-code']);
  assert.deepEqual(candidates(route,{codex:{...catalogs.codex,diagnostic:'unreadable'},'claude-code':{models:[{id:'opus'}],configuredModel:'not-in-catalog'}}),[]);
  assert.deepEqual(candidates({backend:'host',provider:'fixture-provider',model:'google'},catalogs),[],'Execution host routes must never enter external fallback');
});

test('configured-model discovery retains the exact identifier without returning provider secrets',()=>{
 const home=mkdtempSync(join(tmpdir(),'graph-configured-codex-'));
 try{
  mkdirSync(join(home,'.codex'));
  writeFileSync(join(home,'.codex','config.toml'),'model = "GPT-6.1-Sol"\n[model_providers.private]\nexperimental_bearer_token = "SENSITIVE_VALUE"\n');
  const result=scanExternalModelCatalogs(home);
  assert.equal((result.codex as any).configuredModel,'GPT-6.1-Sol');
  assert.doesNotMatch(JSON.stringify(result),/SENSITIVE_VALUE|bearer_token/);
 }finally{rmSync(home,{recursive:true,force:true});}
});

for(const effort of ['max','ultra'])test('Codex '+effort+' effort reaches the managed runner without changing permissions',()=>{
 const calls:any[]=[],registered:any[]=[];
 class Provider{name:string;ctx:any;config:any;constructor(name:string,ctx:any,config:any){this.name=name;this.ctx=ctx;this.config=config;}start(){}}
 const base=new Provider('codex',{subprocess:{spawn:(options:any)=>calls.push(options)}},{model:'original',permissionMode:'never'});
 const host={getProvider:()=>base,registerProvider:(p:any)=>{registered.push(p);return()=>{}}};
 modelProviderFor(host,{backend:'codex',model:'configured',reasoning_effort:effort},new Map(),()=>{});
 registered[0].ctx.subprocess.spawn({argv:[process.execPath,join('wrapper','codex.js'),'app-server','--stdio']});
 assert.deepEqual(calls[0].argv.slice(-2),['-c','model_reasoning_effort='+JSON.stringify(effort)]);
 assert.equal(registered[0].config.permissionMode,'never');
});

test('default steward route follows the installed catalog without hard-coded provider identity', () => {
  assert.equal(resolveStewardDefaultRoute([]), null);
  assert.equal(resolveStewardDefaultRoute(null), null);
  const groups = [
    { id: 'first', models: [{ id: 'deepseek', reasoning: { efforts: [{ id: 'low' }, { id: 'max' }] } }] },
    { id: 'fixture-provider', models: [
      { id: 'deepseek', name: 'DeepSeek', reasoning: { efforts: [{ id: 'low' }, { id: 'max' }] } },
      { id: 'google', name: 'Gemini', reasoning: { efforts: [{ id: 'low' }, { id: 'max' }] } },
    ] },
    { id: 'other', models: [{ id: 'gemini-2.5', name: 'Gemini', reasoning: { efforts: [{ id: 'high' }] } }] },
  ];
  assert.deepEqual(resolveStewardDefaultRoute(groups), { backend: 'host', provider: 'fixture-provider', model: 'google', reasoning_effort: 'max' });
  assert.deepEqual(resolveStewardDefaultRoute([{ id: 'fallback', models: [{ id: 'any-model' }] }]), { backend: 'host', provider: 'fallback', model: 'any-model' });
  assert.deepEqual(resolveStewardDefaultRoute([{ id: 'fallback', models: [{ id: 'any-model', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }] }]), { backend: 'host', provider: 'fallback', model: 'any-model', reasoning_effort: 'high' });
});

test('route validation rejects missing backends, stale models and unsupported reasoning', () => {
  const route = { backend: 'host' as const, provider: 'fixture-provider', model: 'google', reasoning_effort: 'max' };
  const groups = [{ id: 'fixture-provider', models: [{ id: 'google', reasoning: { efforts: [{ id: 'max' }] } }] }];
  assert.deepEqual(validateGraphRoute(route, groups, {}), route);
  assert.throws(() => validateGraphRoute({ ...route, model: 'not-registered' }, groups, {}), /unavailable/);
  assert.throws(() => validateGraphRoute({ ...route, reasoning_effort: 'made-up' }, groups, {}), /effort/);
  assert.throws(() => validateGraphRoute({ backend: 'codex', model: 'configured' }, groups, { codex: { available: false, models: [{ id: 'configured' }] } }), /unavailable/);
});

test('per-model provider retains permission configuration, reuses registrations and uses native admission', async () => {
  class Provider { name: string; ctx: any; config: any; constructor(name: string, ctx: any, config: any) { this.name=name; this.ctx=ctx; this.config=config; } start() {} }
  const context = { managedSpawn: true }, config = { model: 'original', permissionMode: 'never', env: { KEEP_CONFIGURATION: 'unchanged' } };
  const original = new Provider('codex', context, config);
  const registered: any[] = [], disposers: any[] = [];
  const host = { getProvider: () => original, registerProvider: (provider: any) => { registered.push(provider); return () => {}; } };
  const cache = new Map<string,string>(), route = { backend: 'codex' as const, model: 'chosen' };
  const name = modelProviderFor(host, route, cache, d => disposers.push(d));
  assert.equal(modelProviderFor(host, route, cache, d => disposers.push(d)), name);
  assert.equal(registered.length, 1); assert.equal(disposers.length, 1);
  assert.equal(original.config.model, 'original'); assert.equal(registered[0].ctx.managedSpawn, context.managedSpawn);
  assert.equal(registered[0].config.permissionMode, 'never'); assert.equal(registered[0].config.env, config.env);
  let spec: any;
  await startGraphChild({ startActivation: async (input: any) => { spec = input; return { result: Promise.resolve({}) }; } }, { provider: name, delivery: 'caller', request: { parent: { id: 'real-parent' } } });
  assert.equal(spec.delivery, 'caller'); assert.equal(spec.provider, name);
});

test('review accepts only a structured decision with a reason; incomplete output cannot deliver', () => {
  assert.deepEqual(parseReviewVerdict([{ type: 'text', text: '```json\n{"verdict":"rework","reason":"No integration evidence"}\n```' }]), { verdict: 'rework', reason: 'No integration evidence' });
  for (const output of ['done', '{"verdict":"accept"}', '{"verdict":"accept","reason":""}', '{"verdict":"accept"']) assert.throws(() => parseReviewVerdict(output), /valid verdict/);
});

test('Codex reasoning effort reaches managed app-server argv and has a separate cache entry', () => {
  class Provider { name:string;ctx:any;config:any;constructor(name:string,ctx:any,config:any){this.name=name;this.ctx=ctx;this.config=config;} start() {} }
  const calls: any[] = [], registered: any[] = [];
  const base = new Provider('codex', {subprocess:{spawn:(spec:any)=>calls.push(spec)}}, {model:'gpt-6.1-sol',permissionMode:'never'});
  const host={getProvider:()=>base,registerProvider:(p:any)=>{registered.push(p);return ()=>{};}};
  const cache=new Map<string,string>();
  const high=modelProviderFor(host,{backend:'codex',model:'gpt-6.1-sol',reasoning_effort:'high'},cache,()=>{});
  const low=modelProviderFor(host,{backend:'codex',model:'gpt-6.1-sol',reasoning_effort:'low'},cache,()=>{});
  assert.notEqual(high,low);
  const argv=[process.execPath,join('wrapper','codex.js'),'app-server','--stdio'];
  registered[0].ctx.subprocess.spawn({argv,env:{KEEP:'original'}});
  assert.deepEqual(calls[0].argv.slice(-2),['-c','model_reasoning_effort="high"']);
  assert.deepEqual(argv.slice(-2),['app-server','--stdio']);
  assert.equal(calls[0].env.KEEP,'original');
  assert.equal(registered[0].config.permissionMode,'never');
  assert.throws(()=>modelProviderFor(host,{backend:'codex',model:'x',reasoning_effort:'invented'},cache,()=>{}),/Unsupported/);
});
