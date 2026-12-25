import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { init } from '../ops.ts';
import { saveTemplate, deleteTemplate, listTemplates, readAutopilotState, globalTemplatesFile } from '../autopilot.ts';
import { withTx } from '../transaction.ts';
function fixture(fn: (a: string, b: string, home: string) => void) {
    const base = mkdtempSync(join(tmpdir(), 'dsh-source-audit-'));
    const home = join(base, 'home'), a = join(base, 'a'), b = join(base, 'b');
    mkdirSync(home);
    init(a);
    init(b);
    const old = process.env.USERPROFILE;
    process.env.USERPROFILE = home;
    try {
        fn(a, b, home);
    }
    finally {
        if (old === undefined)
            delete process.env.USERPROFILE;
        else
            process.env.USERPROFILE = old;
    }
}
test('template save refuses malformed storage without changing the original bytes', () => fixture(a => { const file = join(a, 'templates.json'), broken = '[{broken'; writeFileSync(file, broken); assert.throws(() => saveTemplate(a, { title: 'new' }, 'test')); assert.equal(readFileSync(file, 'utf8'), broken); }));
test('template save refuses invalid rows rather than dropping them', () => fixture(a => { const file = join(a, 'templates.json'), broken = JSON.stringify([{ title: 'valid' }, null]); writeFileSync(file, broken); assert.throws(() => saveTemplate(a, { title: 'new' }, 'test')); assert.equal(readFileSync(file, 'utf8'), broken); }));
test('global template save refuses a corrupt global file', () => fixture((a, b, home) => { const file = globalTemplatesFile()!; mkdirSync(join(home, '.dsh')); writeFileSync(file, 'not-json'); assert.throws(() => saveTemplate(a, { title: 'new', scope: 'global' }, 'test')); assert.equal(readFileSync(file, 'utf8'), 'not-json'); }));
test('updating a missing template does not silently create a replacement', () => fixture(a => { assert.throws(() => saveTemplate(a, { id: 'missing', title: 'new', scope: 'workspace' }, 'test')); assert.equal(listTemplates(a).length, 0); }));
test('explicit delete scope cannot fall through to another store', () => fixture(a => { const tpl = saveTemplate(a, { title: 'shared', scope: 'global' }, 'test'); assert.throws(() => deleteTemplate(a, tpl.id, 'test', { scope: 'workspace' })); assert(listTemplates(a).some(t => t.id === tpl.id)); }));
test('global file location determines scope despite a stale stored marker', () => fixture((a, b, home) => { mkdirSync(join(home, '.dsh')); writeFileSync(globalTemplatesFile()!, JSON.stringify([{ id: 'legacy', title: 'legacy shared', scope: 'workspace' }])); assert.equal(listTemplates(a)[0].scope, 'global'); }));
test('new template IDs avoid shadowing the other store', () => fixture(a => { const local = saveTemplate(a, { title: 'same', scope: 'workspace' }, 'test'); const global = saveTemplate(a, { title: 'same', scope: 'global' }, 'test'); assert.notEqual(global.id, local.id); assert.equal(listTemplates(a).length, 2); }));
test('updates without scope preserve an existing global template', () => fixture((a, b) => { const tpl = saveTemplate(a, { title: 'shared', scope: 'global' }, 'test'); const updated = saveTemplate(b, { id: tpl.id, title: 'updated' }, 'test'); assert.equal(updated.id, tpl.id); assert.equal(updated.scope, 'global'); assert.equal(listTemplates(a)[0].title, 'updated'); }));
test('template updates retain extension metadata', () => fixture(a => { const file = join(a, 'templates.json'); writeFileSync(file, JSON.stringify([{ id: 'extended', title: 'before', extension: { source: 'kept' } }])); saveTemplate(a, { id: 'extended', title: 'after', scope: 'workspace' }, 'test'); assert.deepEqual(JSON.parse(readFileSync(file, 'utf8'))[0].extension, { source: 'kept' }); }));
test('workspace default states do not share nested mutable objects', () => fixture((a, b) => { const first = readAutopilotState(a); first.lanePrompts.changed = 'value'; first.steward!.enabled = true; const second = readAutopilotState(b); assert.deepEqual(second.lanePrompts, {}); assert.equal(second.steward!.enabled, false); }));
test('lock timeout does not unlink a lock owned by another operation', () => fixture(a => { const file = join(a, '.lock.occupied'); writeFileSync(file, String(process.pid)); const result = withTx({ root: a, actor: 'test' }, { lockName: 'occupied', lockTimeoutMs: 1 }, () => ({ value: true, events: [] })); assert.equal(result.ok, false); assert(existsSync(file)); assert.equal(readFileSync(file, 'utf8'), String(process.pid)); }));
test('concurrent global template writers retain every successful save', async () => {
    const { spawn } = await import('node:child_process');
    const base = mkdtempSync(join(tmpdir(), 'dsh-global-concurrent-')), home = join(base, 'home');
    mkdirSync(home);
    const roots = Array.from({ length: 4 }, (_, i) => join(base, 'root-' + i));
    roots.forEach(root => init(root));
    const moduleUrl = new URL('../autopilot.ts', import.meta.url).href;
    await Promise.all(roots.map((root, worker) => new Promise<void>((resolve, reject) => {
        const code = `import {saveTemplate} from ${JSON.stringify(moduleUrl)};for(let i=0;i<12;i++)saveTemplate(${JSON.stringify(root)},{title:'worker-${worker}-'+i,scope:'global'},'test');`;
        const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, USERPROFILE: home }, stdio: ['ignore', 'ignore', 'pipe'] });
        let error = '';
        child.stderr.on('data', chunk => error += chunk);
        child.on('error', reject);
        child.on('close', exit => exit === 0 ? resolve() : reject(new Error(error)));
    })));
    const all = JSON.parse(readFileSync(globalTemplatesFile(home)!, 'utf8'));
    assert.equal(all.length, 48);
    assert.equal(new Set(all.map((t: any) => t.id)).size, 48);
});
