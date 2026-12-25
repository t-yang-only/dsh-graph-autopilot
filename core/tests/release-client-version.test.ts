import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('release metadata, client source and built bundle declare the same version', () => {
  const root=join(import.meta.dirname,'../..');
  const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
  for(const file of ['dsh-graph-host/package.json','dist/package.json']){
    assert.equal(JSON.parse(readFileSync(join(root,file),'utf8')).version,version,file);
  }
  for(const file of ['dsh-graph-host/lib/client/constants.js','dist/lib/client.js']){
    assert.equal(readFileSync(join(root,file),'utf8').match(/const PLUGIN_VERSION = "([^"]+)";/)?.[1],version,file);
  }
});
