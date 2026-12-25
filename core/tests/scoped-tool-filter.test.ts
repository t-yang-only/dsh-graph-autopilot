import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
test('native role filters restrict only registered global tools and preserve empty allow masks',()=>{
 const a=source.indexOf('const hostCompatibleToolFilter ='),b=source.indexOf('const managerToolFilter =',a);
 const parent={id:'actual-parent'};
 const make=(names:string[])=>new Function('ctx',source.slice(a,b)+';return hostCompatibleToolFilter;')({get:()=>({view:(agent:unknown)=>{assert.equal(agent,undefined,'a sibling child does not inherit the parent agent scope');return {restrictableNames:new Set(names)}}})});
 const filter={allow:['read','glob','graph_write_results']};
 assert.deepEqual(make(['graph_write_results'])(parent,filter),{allow:['graph_write_results']});
 assert.deepEqual(make([])(parent,filter),{allow:[]});
 assert.deepEqual(filter.allow,['read','glob','graph_write_results']);
 for(const role of ['executor','collector','summarizer'])assert.match(source,new RegExp('hostCompatibleToolFilter\\([^,]+, toolFilterForRole\\("'+role+'"'));
});
