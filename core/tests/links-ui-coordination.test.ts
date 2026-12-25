import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../../dsh-graph-host/lib/client/autopilot.js',import.meta.url),'utf8');
const ast=ts.createSourceFile('autopilot.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let code='';function visit(n:ts.Node){if(ts.isFunctionDeclaration(n)&&n.name?.text==='resolveLinkPorts')code=n.getText(ast);ts.forEachChild(n,visit);}visit(ast);
test('link ports map end-to-start to predecessor-first regardless of click order',()=>{assert(code,'port resolver must exist');const resolve=new Function(code+';return resolveLinkPorts;')();assert.deepEqual(resolve({id:'A',kind:'end'},{id:'B',kind:'start'}),{from:'A',to:'B',kind:'end'});assert.deepEqual(resolve({id:'B',kind:'start'},{id:'A',kind:'end'}),{from:'A',to:'B',kind:'end'});});
test('only middle-to-middle produces realtime collaboration; incompatible ports never create a link',()=>{assert(code,'port resolver must exist');const resolve=new Function(code+';return resolveLinkPorts;')();assert.deepEqual(resolve({id:'A',kind:'mid'},{id:'B',kind:'mid'}),{from:'A',to:'B',kind:'mid'});assert.deepEqual(resolve({id:'A',kind:'start'},{id:'B',kind:'start'}),{from:'A',to:'B',kind:'start_to_start'});for(const [a,b] of [['end','end'],['mid','end'],['start','mid'],['mid','start'],['end','mid']])assert.equal(resolve({id:'A',kind:a},{id:'B',kind:b}),null);assert.equal(resolve({id:'A',kind:'end'},{id:'A',kind:'start'}),null);});
