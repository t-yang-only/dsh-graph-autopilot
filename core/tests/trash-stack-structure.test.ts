import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(process.env.LANE_TEST_SOURCE || new URL('../../dsh-graph-host/lib/client/autopilot.js', import.meta.url), 'utf8')
  .replace(/>>>ESM-EXPORTS-START>>>[\s\S]*?<<<ESM-EXPORTS-END<<</g, '');

async function harness(data: any) {
  const slots: any[] = [], effects: (() => void)[] = [], calls: any[] = [];
  let cursor = 0;
  const h = (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter((x) => x != null && x !== false) });
  const React = {
    Fragment: 'fragment',
    useState(init: any) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useRef(init: any) { const i = cursor++; return slots[i] ??= { current: init }; },
    useCallback(fn: any) { return fn; },
    useMemo(fn: any) { return fn(); },
    useEffect(fn: any) { effects.push(fn); },
  };
  const fetch = async (url: string, opts: any) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, json: async () => data };
  };
  const noop = () => {};
  const events = { addEventListener: noop, removeEventListener: noop, dispatchEvent: noop };
  const mod = new Function('h', 'React', 'ReactDOM', 'fetch', 'window', 'document', 'localStorage', 'setInterval', 'clearInterval', 'CustomEvent', source + '\nreturn {TrashLane};')
    (h, React, {}, fetch, events, { ...events, visibilityState: 'visible' }, { getItem: () => 'false', setItem: noop }, () => 0, noop, class {});
  mod.TrashLane({ workspace: 'fixture', collection: 'trash' });
  for (const effect of effects.splice(0)) effect();
  await new Promise((resolve) => setImmediate(resolve));
  cursor = 0;
  return { tree: mod.TrashLane({ workspace: 'fixture', collection: 'trash' }), calls };
}

function nodes(tree: any): any[] {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...(tree.children ?? []).flatMap(nodes)];
}

function text(tree: any): string {
  return typeof tree === 'string' ? tree : (tree?.children ?? []).map(text).join('');
}

test('unlimited same-kind stacks keep every member out of ordinary cards', async () => {
  const goals = Array.from({ length: 8 }, (_, i) => ({ id: `g-${i}`, title: `Task ${i}` }));
  const { tree } = await harness({
    ok: true,
    goals,
    versions: [],
    stacks: [{ id: 'stack-8', name: '堆叠 · Task', items: goals.map((g) => ({ kind: 'goal', key: g.id })) }],
  });
  const all = nodes(tree);
  assert.equal(all.filter((node) => node.type === 'details' && node.props.key === 'stack-8').length, 1);
  for (const goal of goals) {
    assert.equal(all.filter((node) => node.props.key === goal.id && node.props.draggable === true).length, 0, `${goal.id} must be rendered only in the stack`);
  }
  assert.match(text(tree), /8 层堆叠/);
  assert.match(text(tree), /Task 7（g-7）/);
});

test('dead stacks do not hide their surviving member', async () => {
  const { tree } = await harness({
    ok: true,
    goals: [{ id: 'alive', title: 'Alive task' }],
    versions: [],
    stacks: [{ id: 'dead', name: 'Old stack', items: [{ kind: 'goal', key: 'alive' }, { kind: 'goal', key: 'gone' }] }],
  });
  const all = nodes(tree);
  assert.equal(all.filter((node) => node.type === 'details').length, 0);
  assert.equal(all.filter((node) => node.props.key === 'alive' && node.props.draggable === true).length, 1);
  assert.match(text(tree), /Alive task/);
});

test('a fully covered section is omitted while the stack remains visible', async () => {
  const goals = [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }];
  const { tree } = await harness({
    ok: true,
    goals,
    versions: [],
    stacks: [{ id: 'covered', name: 'Covered', items: goals.map((g) => ({ kind: 'goal', key: g.id })) }],
  });
  const rendered = text(tree);
  assert.match(rendered, /目标堆叠/);
  assert.doesNotMatch(rendered, /已移入回收站的任务/);
});
