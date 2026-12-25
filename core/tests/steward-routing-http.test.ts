import './helpers/isolated-dsh-home.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { apply } from '../../dist/index.js';
import { readAutopilotState, writeAutopilotState } from '../autopilot.ts';
import { recordModelRouteResult, routeFailure } from '../model-route-health.ts';

test('composer enable uses session-local Gemini max, preserves other routes and rejects foreign sessions', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-steward-http-')), root = join(workspace, '.dsh-graph');
  const routes = new Map<string, any>(), disposers: any[] = [], selected: any[] = [];
  const main = { id: 'main', session: { id: 'main', header: { cwd: workspace } } };
  const second = { id: 'second', session: { id: 'second', header: { cwd: workspace } } };
  const child = { id: 'child', session: { id: 'child', header: { cwd: workspace, origin: 'subagent' } } };
  const foreign = { id: 'foreign', session: { id: 'foreign', header: { cwd: join(workspace, 'other') } } };
  const llm = { listProviders: () => ['fixture-provider'], listModels: () => [{ id: 'google', name: 'Gemini' }], resolveModelInfo: () => ({ reasoning: { efforts: [{ id: 'max' }] } }), resolveCallConfig: (r: any) => r };
  const controller = { agents: { serializeImageAdmission: (_: any, op: Function) => op(), selectForNextRequest: (agent: any, selection: any) => selected.push({ agent, selection }) } };
  const services: any = { llm, sessionController: controller, agents: { get: (id: string) => ({ main, second, child, foreign }[id]) }, sandboxPolicy: { workspaceRoot: workspace }, webServer: { register: (r: any) => { routes.set(r.path, r); return () => {}; } } };
  const ctx: any = { get: (name: string) => services[name], effect: (op: Function) => { const d=op(); disposers.push(d); return d; }, tools: { get: () => ({}), register: () => () => {} } };
  const post = async (body: any, status = 200) => {
    const req: any = Readable.from([JSON.stringify({ workspace, ...body })]); req.method='POST'; req.url='/api/dsh-graph/model-routing'; req.headers={ 'content-type': 'application/json' };
    let code: number=0, value: any;
    await routes.get(req.url).handler(req, { writeHead: (c: number) => { code=c; }, end: (data: string) => { value=JSON.parse(data); } });
    assert.equal(code,status,JSON.stringify(value)); return value;
  };
  try {
    apply(ctx,{root});
    await post({ enable: true, sessionId: 'foreign' },400);
    await post({ enable: true, sessionId: 'child' },400);
    assert.equal(selected.length,0);
    const recommendation = { backend: 'host', provider: 'fixture-provider', model: 'google', reasoning_effort: 'max' };
    await post({ routes: { recommendation } });
    writeAutopilotState(root,{advanceMode:true,steward:{enabled:false,lastScanAt:'2026-10-20T00:00:00Z'}},{actor:'test'});
    const result = await post({ enable: true, sessionId: 'main' });
    assert.equal(result.enabled,true); assert.equal(result.supervisorSession,'main');
    assert.equal(selected.length,1); assert.equal(selected[0].agent,main);
    assert.deepEqual(selected[0].selection,{provider:'fixture-provider',model:'google',reasoningEffort:'max'});
    const state=readAutopilotState(root);
    assert.equal(state.advanceMode,false); assert.equal(state.concurrencyLimit,6); assert.equal(state.schedulerPaused,false);
    assert.deepEqual(state.modelRoutes?.recommendation,recommendation);
    assert.equal(state.steward?.lastScanAt,'2026-10-20T00:00:00Z');
    const beforeTakeover=readAutopilotState(root);
    const takeover=await post({takeover:true,sessionId:'second'});
    assert.equal(takeover.supervisorSession,'second');
    assert.deepEqual(readAutopilotState(root),beforeTakeover,'handoff preserves routes, switches and runtime clocks');
    assert.equal(selected.length,1,'handoff does not reset conversation model');
    await post({takeover:true,sessionId:'foreign'},400);
    await post({ routes: { review: { backend:'host',provider:'fixture-provider',model:'missing' } } },400);
    assert.deepEqual(readAutopilotState(root).modelRoutes,state.modelRoutes);
    await post({ routes: { review: recommendation } });
    assert.deepEqual(readAutopilotState(root).modelRoutes?.execution,state.modelRoutes?.execution);
    await post({ routes: { review: null } });
    assert.equal(readAutopilotState(root).modelRoutes?.review,null);
    assert.deepEqual(readAutopilotState(root).modelRoutes?.recommendation,recommendation);
    const codex = { backend: 'codex' as const, model: 'selected-but-unsupported' };
    writeAutopilotState(root, { modelRoutes: { recommendation: codex, review: codex } });
    recordModelRouteResult(root, codex, { stopReason: 'error', diagnostic: 'Product subagent failure (reason: account-model-unsupported)' }, 100, 200);
    const beforeRetry = readAutopilotState(root);
    const retry = await post({ retryRoutes: true });
    assert.equal(retry.routeHealth.recommendation, null);
    assert.equal(retry.routeHealth.review, null);
    assert.equal(routeFailure(root, codex), null);
    assert.deepEqual(readAutopilotState(root), beforeRetry, 'retry never changes routes or automation switches');
  } finally { for(const d of disposers)if(typeof d==='function')d(); rmSync(workspace,{recursive:true,force:true}); }
});

test('one host independently enables stewardship for two workspaces and hands off only the selected workspace',async()=>{
 const base=mkdtempSync(join(tmpdir(),'graph-two-workspaces-')),a=join(base,'a'),b=join(base,'b');
 const {mkdirSync}=await import('node:fs');mkdirSync(a);mkdirSync(b);
 const routes=new Map<string,any>(),disposers:any[]=[];
 const agents:any={a:{id:'a',session:{header:{cwd:a}}},a2:{id:'a2',session:{header:{cwd:a}}},b:{id:'b',session:{header:{cwd:b}}}};
 const services:any={llm:{listProviders:()=>['fixture-provider'],listModels:()=>[{id:'google',name:'Gemini'}],resolveModelInfo:()=>({reasoning:{efforts:[{id:'max'}]}}),resolveCallConfig:(r:any)=>r},sessionController:{agents:{serializeImageAdmission:(_:any,op:Function)=>op(),selectForNextRequest:()=>{}}},agents:{get:(id:string)=>agents[id]},webServer:{register:(r:any)=>{routes.set(r.path,r);return()=>{};}}};
 const ctx:any={get:(n:string)=>services[n],effect:(op:Function)=>{const d=op();disposers.push(d);return d;},tools:{get:()=>({}),register:()=>()=>{}}};
 const post=async(workspace:string,body:any,expected=200)=>{const req:any=Readable.from([JSON.stringify({workspace,...body})]);req.method='POST';req.url='/api/dsh-graph/model-routing';req.headers={};let code=0,result:any;await routes.get(req.url).handler(req,{writeHead:(n:number)=>code=n,end:(v:string)=>result=JSON.parse(v)});assert.equal(code,expected,JSON.stringify(result));return result;};
 try{apply(ctx,{root:'.dsh-graph'});
  await post(a,{takeover:true,sessionId:'a'},400);
  await post(a,{enable:true,sessionId:'a'});await post(b,{enable:true,sessionId:'b'});
  const sa=readAutopilotState(join(a,'.dsh-graph')),sb=readAutopilotState(join(b,'.dsh-graph'));
  assert.equal(sa.steward.enabled,true);assert.equal(sb.steward.enabled,true);
  await post(a,{takeover:true,sessionId:'a2'});
  assert.deepEqual(readAutopilotState(join(a,'.dsh-graph')),sa);
  assert.deepEqual(readAutopilotState(join(b,'.dsh-graph')),sb);
  await post(b,{takeover:true,sessionId:'a2'},400);
 }finally{for(const d of disposers)if(typeof d==='function')d();rmSync(base,{recursive:true,force:true});}
});

test('composer enable falls back to the workspace route when session-local selection is unavailable', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-steward-route-fallback-'));
  const root = join(workspace, '.dsh-graph');
  const routes = new Map<string, any>(), disposers: any[] = [];
  const main = { id: 'main', session: { id: 'main', header: { cwd: workspace } } };
  const services: any = {
    llm: {
      listProviders: () => ['fixture-provider'],
      listModels: () => [{ id: 'google', name: 'Gemini' }],
      resolveModelInfo: () => ({ reasoning: { efforts: [{ id: 'max' }] } }),
      resolveCallConfig: (route: any) => route,
    },
    // This is the rc.3 host shape that has no per-session selector.
    sessionController: { agents: { serializeImageAdmission: (_: any, op: Function) => op() } },
    agents: { get: (id: string) => id === 'main' ? main : undefined },
    sandboxPolicy: { workspaceRoot: workspace },
    webServer: { register: (route: any) => { routes.set(route.path, route); return () => {}; } },
  };
  const ctx: any = {
    get: (name: string) => services[name],
    effect: (op: Function) => { const disposer = op(); disposers.push(disposer); return disposer; },
    tools: { get: () => ({}), register: () => () => {} },
  };
  const post = async (body: any) => {
    const req: any = Readable.from([JSON.stringify({ workspace, ...body })]);
    req.method = 'POST'; req.url = '/api/dsh-graph/model-routing'; req.headers = { 'content-type': 'application/json' };
    let code = 0, value: any;
    await routes.get(req.url).handler(req, {
      writeHead: (status: number) => { code = status; },
      end: (data: string) => { value = JSON.parse(data); },
    });
    assert.equal(code, 200, JSON.stringify(value));
    return value;
  };
  try {
    apply(ctx, { root });
    const result = await post({ enable: true, sessionId: 'main' });
    assert.equal(result.ok, true);
    assert.equal(result.enabled, true);
    assert.equal(result.supervisorSession, 'main');
    const state = readAutopilotState(root);
    assert.equal(state.steward?.enabled, true);
    assert.equal(state.managerEnabled, true);
    assert.equal(state.modelRoutes?.execution?.provider, 'fixture-provider');
    assert.equal(state.modelRoutes?.execution?.model, 'google');
  } finally {
    for (const disposer of disposers) if (typeof disposer === 'function') disposer();
    rmSync(workspace, { recursive: true, force: true });
  }
});
