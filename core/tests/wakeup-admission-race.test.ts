import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {init} from "../ops.ts";
import {readAutopilotState, managerWakeupSnapshot, managerWakeupDeadline,
  recordManagerWakeupFailure} from "../autopilot.ts";

function harness(beforeLaunch?: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "graph-admission-race-")); init(root);
  const source = readFileSync(process.env.GRAPH_HOST_SOURCE ?? new URL("../../dsh-graph-host/index.js", import.meta.url), "utf8");
  const start = source.indexOf("  const spawnChildOnce = async ");
  const end = source.indexOf("  // 枚举派发选项",start);
  assert.ok(start > 0 && end > start);
  let launches = 0;
  const subagents = {list:()=>["fixture"],getProvider:()=>({prepareContinuable(){}})};
  const deps: Record<string, any> = {
    ctx:{get:(key:string)=>key==="subagents"?subagents:undefined},
    recommendationLabel:()=>false,
    recommendationReviewContext:()=>null,
    resolveSpawnParent:async()=>({supervisorId:"owner-B",parent:{id:"owner-B"},error:null}),
    readAutopilotState, managerWakeupSnapshot, managerWakeupDeadline,
    managerChildren:new Map(), recommendationChildren:new Map(), managerChildIndex:new Map(),
    DEFAULT_RECOMMENDATION_ROUTE:null, routeFailure:()=>null,
    readModelRouting:async()=>({modelGroups:[],external:{}}),validateGraphRoute:()=>{},
    modelProviderFor:()=>"fixture",externalModelProviders:new Map(),externalModelDisposers:[],
    normalizeSubagentRole:()=>"supervisor",toolFilterForRole:()=>undefined,managerToolFilter:()=>undefined,
    hostCompatibleToolFilter:()=>undefined,readExecutorModel:()=>({}),readGraphSettings:()=>({}),
    resolveModelRoute:()=>({}),appendEvent:()=>{},readSupervisorSession:()=>"owner-B",
    syncApiGovernor:()=>{},externalRequestAborts:{add:()=>()=>{}},
    apiGovernor:{start:async (_opts:any,launch:()=>Promise<any>)=>{beforeLaunch?.(root);return launch();}},
    startScopedGraphChild:async()=>{launches++; return {childId:"child"};},
    subagentSpawnErrorText:(e:any)=>String(e?.message??e),
  };
  const run = new Function(...Object.keys(deps), source.slice(start,end)+";return spawnChildOnce;")(...Object.values(deps));
  return {root, launches:()=>launches, start:(automatic = true) =>
    run("graph:rec-manager","prompt",{on(){}},root,{role:"supervisor",wakeupAutomatic:automatic,wakeupSource:"manager-timer"})};
}

test("主管 A 切换 B 后不能绕过 B 已有的主管退避", async () => {
  const h=harness();
  recordManagerWakeupFailure(h.root,"manager-timer","owner-B","dead owner B",Date.now(),"owner");
  const result=await h.start();
  assert.equal(result.suppressed,true,JSON.stringify(result));
  assert.equal(result.reason,"manager_wakeup_backoff");
  assert.equal(h.launches(),0);
});

test("等待外部槽位期间产生的工作区环境退避在实际派发前生效", async () => {
  const h=harness(root=>recordManagerWakeupFailure(root,"manager-timer","owner-A","HTTP 429"));
  const state=readAutopilotState(h.root);
  // Force the external branch and its deliberately delayed admission.
  (state as any).modelRoutes={execution:{backend:"codex",model:"fixture"}};
  // The harness obtains real state for admission; set routing persistently.
  const {writeAutopilotState}=await import("../autopilot.ts");
  writeAutopilotState(h.root,{modelRoutes:(state as any).modelRoutes});
  const result=await h.start();
  assert.equal(result.suppressed,true,JSON.stringify(result));
  assert.equal(result.reason,"manager_wakeup_backoff");
  assert.equal(h.launches(),0);
});

test("用户主动重试仍可绕过主管退避", async () => {
  const h=harness();
  recordManagerWakeupFailure(h.root,"manager-timer","owner-B","dead owner B",Date.now(),"owner");
  const result=await h.start(false);
  assert.equal(result.childId,"child",JSON.stringify(result));
  assert.equal(h.launches(),1);
});

test("其他来源的退避不会压制本来源", async () => {
  const h=harness();
  recordManagerWakeupFailure(h.root,"different-source","owner-B","HTTP 429");
  const result=await h.start();
  assert.equal(result.childId,"child",JSON.stringify(result));
  assert.equal(h.launches(),1);
});
