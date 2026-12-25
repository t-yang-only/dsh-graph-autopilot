import {test} from 'node:test';import assert from 'node:assert/strict';
import * as fs from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
test('host lease cleanup binds filesystem operations and actually removes the last durable reservation',()=>{
 const source=fs.readFileSync(new URL('../../dsh-graph-host/index.js',import.meta.url),'utf8');
 const imports=source.match(/import \{([^}]+)\} from "node:fs"/)!;
 const names=imports[1].split(',').map(n=>n.trim());
 const start=source.indexOf('const clearExecutionLease ='),end=source.indexOf('\n    //',start);
 const run=new Function(...names,'join','EXECUTION_LEASE_FILE','readExecutionLeases','writeExecutionLeases',source.slice(start,end)+';return clearExecutionLease;');
 const root=fs.mkdtempSync(join(tmpdir(),'graph-lease-'));const file=join(root,'autopilot-leases.json');
 try{
  fs.writeFileSync(file,JSON.stringify({leases:[{goalId:'g-1'}]}));
  const clear=run(...names.map(n=>(fs as any)[n]),join,'autopilot-leases.json',()=>JSON.parse(fs.readFileSync(file,'utf8')).leases,()=>{throw Error('unexpected write')});
  clear(root,'g-1');assert.equal(fs.existsSync(file),false,'last cancelled reservation must be removed, not silently swallowed');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
