import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('管理子代理仅带已注册的Graph与原生核验工具，避免继承上千个无关schema', () => {
  const source = readFileSync(new URL('../../dsh-graph-host/index.js', import.meta.url), 'utf8');
  const a = source.indexOf('  const managerToolFilter =');
  const b = source.indexOf('  const spawnChildOnce =', a);
  assert.ok(a >= 0 && b > a);
  const parent = { id: 'real-parent' };
  const names = new Set(['graph_ap_control', 'graph_check_criteria', 'graph_resolve_accept', 'graph_instruction', 'graph_links_bulk', 'pwsh', 'read_file', 'apply_patch', ...Array.from({ length: 1000 }, (_, i) => `unrelated_app_tool_${i}`)]);
  const filter = new Function('ctx', source.slice(a, b) + ';return managerToolFilter;')({ get: () => ({ view: (received: unknown) => { assert.equal(received, undefined); return { restrictableNames: names }; } }) });
  assert.deepEqual(filter(parent).allow, [...names].slice(0, 8));
  assert.equal(filter(parent).allow.length, 8);
  const legacy = new Function('ctx', source.slice(a, b) + ';return managerToolFilter;')({ get: () => null });
  assert.equal(legacy(parent), undefined, 'older hosts retain their existing permission path');
  assert.match(source, /effRole === "supervisor" && !requestedRoleFilter\s*\? managerToolFilter\(parent\)/);
});
