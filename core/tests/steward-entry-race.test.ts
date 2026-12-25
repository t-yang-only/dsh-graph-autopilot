import './helpers/isolated-dsh-home.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { init } from '../ops.ts';
import { readAutopilotState, writeAutopilotState } from '../autopilot.ts';

// The isolated candidate's compiled host is exercised with one hook immediately
// before its actual persistence call. The hook simulates a competing writer.
// A deliberate stale-snapshot mutation serves as a negative control for every entry.
test('host entry points preserve concurrent steward fields', async () => {
  const dist = new URL('../../dist/', import.meta.url);
  const updated = readFileSync(new URL('index.js', dist), 'utf8');
  const mutations: Array<[string, string]> = [
    ['steward: { enabled: false } }, { actor });', 'steward: { ...readAutopilotState(root).steward, enabled: false } }, { actor });'],
    ['steward: { enabled: mode === "steward" } }, { actor: actorOf(ex) });', 'steward: { ...readAutopilotState(root).steward, enabled: mode === "steward" } }, { actor: actorOf(ex) });'],
    ['const stewardPatch = { enabled: on };', 'const stewardPatch = { ...readAutopilotState(root).steward, enabled: on };'],
    ['patch.steward = { enabled: src.steward.enabled };', 'patch.steward = { ...readAutopilotState(root).steward, enabled: src.steward.enabled };'],
    ['patch.steward = { enabled: body.steward.enabled };', 'patch.steward = { ...readAutopilotState(root).steward, enabled: body.steward.enabled };'],
  ];
  let original = updated;
  for (const [needle, replacement] of mutations) {
    assert.equal(original.split(needle).length, 2, `mutation point must be unique: ${needle}`);
    original = original.replace(needle, replacement);
  }
  const marker = 'return persistAutopilotState(root, patch, options);';
  const moduleFiles: string[] = [];
  try {
    for (const [label, host] of [['updated', updated], ['original', original]] as const) {
      assert.equal(host.split(marker).length, 2, 'persistence boundary must be unique');
      const file = join(decodeURIComponent(dist.pathname.replace(/^\/([A-Za-z]:)/, '$1')), `race-fixture-${randomUUID()}.js`);
      writeFileSync(file, host.replace(marker, 'globalThis.__graphStewardRaceHook?.(root, patch); ' + marker));
      moduleFiles.push(file);
      const { apply } = await import(pathToFileURL(file).href);
      for (const entry of ['enable', 'taskboard', 'steward', 'settings', 'http'] as const) {
        const base = mkdtempSync(join(tmpdir(), 'graph-entry-race-'));
        const root = join(base, '.dsh-graph');
        init(root);
        writeAutopilotState(root, { steward: { enabled: false, scanPrompt: 'old', lastScanAt: '2026-01-01T00:00:00Z', lastAdoptAt: '2026-01-02T00:00:00Z' } });
        const tools = new Map<string, any>(), routes = new Map<string, any>(), disposers: Array<() => void> = [];
        const ctx: any = {
          get: (name: string) => name === 'webServer' ? { register: (route: any) => { routes.set(route.path, route); return () => {}; } } : undefined,
          effect: (fn: () => any) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose; },
          tools: { register: (tool: any) => { tools.set(tool.name, tool); return () => {}; }, get: () => ({}) },
        };
        const ex = { agent: { session: { id: 'owner', header: { cwd: base } } } };
        let injected = false;
        (globalThis as any).__graphStewardRaceHook = (actualRoot: string, patch: any) => {
          if (injected || !patch.steward || actualRoot !== root) return;
          injected = true;
          writeAutopilotState(root, { steward: { scanPrompt: 'new', lastScanAt: '2026-02-01T00:00:00Z', lastAdoptAt: '2026-02-02T00:00:00Z' } });
        };
        try {
          apply(ctx, { root });
          if (entry === 'enable') await tools.get('graph_enable').execute({ workspace: root }, ex);
          if (entry === 'taskboard') await tools.get('graph_taskboard').execute({ mode: 'steward' }, ex);
          if (entry === 'steward') await tools.get('graph_ap_control').execute({ action: 'steward_set', text: 'on' }, ex);
          if (entry === 'settings') await tools.get('graph_ap_control').execute({ action: 'settings_set', settings: { steward: { enabled: true } } }, ex);
          if (entry === 'http') {
            const req: any = Readable.from([JSON.stringify({ workspace: base, action: 'set', steward: { enabled: true } })]);
            req.method = 'POST'; req.url = '/api/dsh-graph-autopilot/manager'; req.headers = {};
            let status = 0, body = '';
            await routes.get(req.url).handler(req, { writeHead: (code: number) => { status = code; }, end: (value: string) => { body = value; } });
            assert.equal(status, 200, body);
          }
          assert.ok(injected, `${label}/${entry}: competing update must reach the persistence boundary`);
          const state = readAutopilotState(root);
          const preserved = state.steward.scanPrompt === 'new'
            && state.steward.lastScanAt === '2026-02-01T00:00:00Z'
            && state.steward.lastAdoptAt === '2026-02-02T00:00:00Z';
          assert.equal(preserved, label === 'updated', `${label}/${entry}: concurrent fields ${JSON.stringify(state.steward)}`);
        } finally {
          delete (globalThis as any).__graphStewardRaceHook;
          for (const dispose of disposers) dispose();
          rmSync(base, { recursive: true, force: true });
        }
      }
    }
  } finally {
    for (const file of moduleFiles) rmSync(file, { force: true });
  }
});
