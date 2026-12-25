import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {init} from "../ops.ts";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {resolveManagerPromptForDispatch} from "../manager-prompt-worker.ts";
import {readAutopilotState, recordManagerWakeupFailure, managerWakeupSnapshot,
  managerWakeupDeadline, clearManagerWakeupSnapshot} from "../autopilot.ts";

const source = readFileSync(process.env.GRAPH_HOST_SOURCE ?? new URL("../../dsh-graph-host/index.js",import.meta.url),"utf8");
const start = source.indexOf("  const spawnManagedManager = async ");
const end = source.indexOf("  // A completed attempt with unchecked criteria",start);
assert.ok(start > 0 && end > start);

for (const owner of ["owner-B", null]) {
  test(`主管派发失败使用解析身份 ${owner ?? "未知"} 而非进入时身份`, async () => {
    const root = mkdtempSync(join(tmpdir(),"graph-owner-dispatch-")); init(root);
    const run = new Function("resolveManagerPromptForDispatch","managerPromptBuilder","readAutopilotState",
      "readSupervisorSession","managerWakeupSnapshot","managerWakeupDeadline","recordManagerWakeupFailure",
      "clearManagerWakeupSnapshot","collectManagerTaskReplies","spawnChild","appendEvent",
      source.slice(start,end)+"; return spawnManagedManager;")(
        resolveManagerPromptForDispatch,{disposed:false},readAutopilotState,
        () => "owner-A",managerWakeupSnapshot,managerWakeupDeadline,recordManagerWakeupFailure,
        clearManagerWakeupSnapshot,()=>[],async()=>({childId:null,wakeupOwner:owner,wakeupFailureScope:"owner",error:"session old not found"}),()=>{}
      );
    await run("graph:rec-manager","test",{},root,"manager-timer");
    const state = readAutopilotState(root);
    assert.ok(managerWakeupDeadline(managerWakeupSnapshot(state,"manager-timer","owner-B")));
    assert.equal(!!managerWakeupDeadline(managerWakeupSnapshot(state,"manager-timer","owner-A")),owner === null);
  });
}

test("下游错误文字提及其他会话时不能伪造主管级退避", async () => {
  const root = mkdtempSync(join(tmpdir(),"graph-owner-foreign-session-")); init(root);
  const run = new Function("resolveManagerPromptForDispatch","managerPromptBuilder","readAutopilotState",
    "readSupervisorSession","managerWakeupSnapshot","managerWakeupDeadline","recordManagerWakeupFailure",
    "clearManagerWakeupSnapshot","collectManagerTaskReplies","spawnChild","appendEvent",
    source.slice(start,end)+"; return spawnManagedManager;")(
      resolveManagerPromptForDispatch,{disposed:false},readAutopilotState,
      () => "owner-A",managerWakeupSnapshot,managerWakeupDeadline,recordManagerWakeupFailure,
      clearManagerWakeupSnapshot,()=>[],async()=>({childId:null,wakeupOwner:"owner-B",error:"session unrelated-child not found"}),()=>{}
    );
  await run("graph:rec-manager","test",{},root,"manager-timer");
  const state = readAutopilotState(root);
  for (const owner of ["owner-A","owner-B","owner-C"])
    assert.equal(managerWakeupDeadline(managerWakeupSnapshot(state,"manager-timer",owner))?.error, "session unrelated-child not found");
});

test("真实派发入口将主管解析结果带到失败返回值", () => {
  const start = source.indexOf("  const spawnChildOnce = async ");
  const end = source.indexOf("  // 枚举派发选项",start);
  const actual = source.slice(start,end);
  assert.match(actual,/if \(error\) return \{ childId: null, parentSessionId: null, wakeupOwner: supervisorId, wakeupFailureScope, error \}/);
  assert.match(actual,/parentSessionId: null, wakeupOwner: supervisorId, error: diagnostic/);
});

function resolver({initial = "owner-A", switchTo = "", resumeError = "", agentsAvailable = true,
  candidates = [], claimFails = false}: {initial?: string, switchTo?: string, resumeError?: string,
    agentsAvailable?: boolean, candidates?: any[], claimFails?: boolean} = {}) {
  const start = source.indexOf("  const resolveSpawnParent = async ");
  const end = source.indexOf("\n  };",start) + 5;
  assert.ok(start > 0 && end > start);
  let current = initial, resumes = 0;
  const run = new Function("readSupervisorSession","ctx","resumePersistedSupervisor","claimSupervisorIfUnchanged",
    "supervisorResumeErrors","supervisorResumeKey","appendEvent","dirname","workspaceRecoveryCandidates","agentSessionId",
    source.slice(start,end)+"; return resolveSpawnParent;")(
      () => current, {get:()=>agentsAvailable ? {get:()=>null} : undefined},
      async () => {resumes++; if (switchTo && resumes === 1) current = switchTo; return {agent:null,error:resumeError || null};},
      () => {if (claimFails) throw new Error("access-policy failed"); return true;},
      new Map(), (_root:string,id:string)=>id,()=>{},()=>"/workspace",()=>candidates,(agent:any)=>agent.id
    );
  return () => run("root");
}

test("实际主管解析重试切换后只对新主管的明确失效标记 owner", async () => {
  const result = await resolver({switchTo:"owner-B"})();
  assert.equal(result.supervisorId,"owner-B");
  assert.equal(result.wakeupFailureScope,"owner");
});

test("主管恢复返回下游会话错误时保守按环境处理", async () => {
  const result = await resolver({resumeError:"session unrelated-child not found"})();
  assert.equal(result.supervisorId,"owner-A");
  assert.equal(result.wakeupFailureScope,undefined);
});

test("缺少宿主会话注册表时不能认定主管失效", async () => {
  const result = await resolver({agentsAvailable:false})();
  assert.equal(result.wakeupFailureScope,undefined);
});

test("候选主管恢复报权限错误时保守按环境处理", async () => {
  const result = await resolver({candidates:[{id:"owner-B"}],claimFails:true})();
  assert.equal(result.wakeupFailureScope,undefined);
  assert.match(result.error,/access-policy/);
});
