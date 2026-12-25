import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {atomicWrite, withTx} from './transaction.ts';
import {createGoal, findGoalFile, setCriteria, GraphError} from './ops.ts';
import {addLink, listLinks, readAutopilotState, writeAutopilotState} from './autopilot.ts';

export interface GoalPlan {
  requestId: string;
  version: string;
  goals: {key: string; title: string; description: string; criteria: string[]; type?: string}[];
  links: {from: string; to: string; kind: 'end'|'start_to_start'|'mid'}[];
}

/** Publish a fully described dependency graph without yielding to dispatch.
 * A persistent pause protects partial I/O failure and restart. It is restored
 * only after every goal and edge is saved; failure keeps a diagnostic receipt.
 */
export function applyGoalPlan(root: string, plan: GoalPlan, actor: string) {
  if (!plan || !/^[a-zA-Z0-9_-]{1,100}$/.test(plan.requestId ?? '')) throw new GraphError('plan.requestId must be a stable safe identifier');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(plan.version ?? '') || plan.version === 'backlog') throw new GraphError('plan.version must name a scheduled lane');
  if (plan.version !== 'standalone' && !existsSync(join(root,'versions',plan.version,'version.md'))) throw new GraphError('create the requested lane before applying its plan');
  if (!Array.isArray(plan.goals) || plan.goals.length < 1 || plan.goals.length > 64 || !Array.isArray(plan.links) || plan.links.length > 256) throw new GraphError('plan requires 1–64 goals and at most 256 links');
  const keys=new Set<string>();
  for (const goal of plan.goals) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(goal.key ?? '') || /^g-\d+$/.test(goal.key) || keys.has(goal.key)) throw new GraphError('goal keys must be unique local names distinct from goal IDs');
    keys.add(goal.key);
    if (typeof goal.title !== 'string' || !goal.title.trim() || typeof goal.description !== 'string' || !goal.description.trim() || !Array.isArray(goal.criteria) || !goal.criteria.length || goal.criteria.some(x=>typeof x!=='string'||!x.trim())) throw new GraphError('each planned goal requires a title, description and nonempty criteria');
    if (goal.type && !['feature','bug','task','improvement','patch','chore'].includes(goal.type)) throw new GraphError('invalid goal type');
  }
  const endpoint=(ref: string)=> {
    if(keys.has(ref)) return `plan:${ref}`;
    if(!/^g-\d+$/.test(ref)) throw new GraphError(`unknown plan endpoint: ${ref}`);
    findGoalFile(root,ref);return ref;
  };
  const edges=listLinks(root).filter(x=>x.kind!=='mid').map(x=>[x.from,x.to]);
  for(const link of plan.links){
    if(!['end','start_to_start','mid'].includes(link.kind))throw new GraphError('invalid planned link kind');
    const from=endpoint(link.from),to=endpoint(link.to);
    if(from===to)throw new GraphError('a goal cannot link to itself');
    if(link.kind==='mid')continue;
    const queue=[to],seen=new Set<string>();
    while(queue.length){const item=queue.pop()!;if(item===from)throw new GraphError('planned links form a dependency cycle');if(seen.has(item))continue;seen.add(item);for(const [a,b]of edges)if(a===item)queue.push(b);}
    edges.push([from,to]);
  }
  const digest=createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  mkdirSync(join(root,'plans'),{recursive:true});
  const receiptPath=join(root,'plans',`${plan.requestId}.json`);
  const tx=withTx({root,actor},{lockName:'goal-plan'},()=>{
    if(existsSync(receiptPath)){
      const prior=JSON.parse(readFileSync(receiptPath,'utf8'));
      if(prior.digest!==digest)throw new GraphError('requestId already belongs to a different plan');
      if(prior.phase!=='applied')throw new GraphError(`partial plan ${plan.requestId} needs recovery; scheduler remains paused; inspect ${receiptPath}`);
      return {value:{...prior,replayed:true},events:[]};
    }
    const previousPaused=readAutopilotState(root).schedulerPaused===true;
    const receipt={requestId:plan.requestId,digest,phase:'preparing',previousPaused,goals:{} as Record<string,string>,links:[] as string[],error:null as string|null};
    const persist=()=>atomicWrite(receiptPath,JSON.stringify(receipt,null,2)+'\n');
    persist();
    writeAutopilotState(root,{schedulerPaused:true},{actor});
    try {
      for(const goal of plan.goals){
        const id=createGoal(root,{title:goal.title,version:plan.version,description:goal.description,type:goal.type,actor});
        receipt.goals[goal.key]=id;persist();
        setCriteria(root,id,goal.criteria,actor);
      }
      for(const link of plan.links){
        const result=addLink(root,{from:receipt.goals[link.from]??link.from,to:receipt.goals[link.to]??link.to,kind:link.kind},actor);
        receipt.links.push(result.link.id);persist();
      }
      receipt.phase='applied';persist();
      writeAutopilotState(root,{schedulerPaused:previousPaused},{actor});
      return {value:{...receipt,replayed:false},events:[{actor,event:'autopilot.plan_applied',details:{requestId:plan.requestId,goals:receipt.goals,links:receipt.links.length}}]};
    }catch(error){
      receipt.phase='failed';receipt.error=error instanceof Error?error.message:String(error);
      try{persist();}catch{/* Preserve the first failure and the durable pause. */}
      throw new GraphError(`plan ${plan.requestId} failed; scheduler remains paused; inspect ${receiptPath}: ${receipt.error}`);
    }
  });
  if(!tx.ok)throw new GraphError(tx.error);
  return tx.value;
}
