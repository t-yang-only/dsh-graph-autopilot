import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../../dsh-graph-host/lib/client/autopilot.js', import.meta.url), 'utf8').replace(/>>>ESM-EXPORTS-START>>>[\s\S]*?<<<ESM-EXPORTS-END<<</g, '');
function harness(component: string) {
    const slots: any[] = [], effects: (() => void)[] = [], requests: any[] = [], listeners = new Map<string, Set<any>>();
    let cursor = 0;
    const h = (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter(x => x != null && x !== false) });
    const React = { Fragment: 'fragment', useState(init: any) {
            const i = cursor++;
            if (!(i in slots))
                slots[i] = typeof init === 'function' ? init() : init;
            return [slots[i], (next: any) => slots[i] = typeof next === 'function' ? next(slots[i]) : next];
        }, useRef(init: any) { const i = cursor++; return slots[i] ??= { current: init }; }, useCallback(fn: any, deps: any[]) {
            const i = cursor++;
            if (!slots[i] || deps.some((v, j) => v !== slots[i].deps[j]))
                slots[i] = { fn, deps };
            return slots[i].fn;
        }, useEffect(fn: any, deps?: any[]) {
            const i = cursor++, old = slots[i];
            if (!old || !deps || deps.some((v, j) => v !== old.deps[j])) {
                slots[i] = { deps, cleanup: old?.cleanup };
                effects.push(() => { old?.cleanup?.(); slots[i].cleanup = fn(); });
            }
        }, useMemo(fn: any) { return fn(); } };
    const fetch = (url: string, opts: any) => new Promise(resolve => requests.push({ url, body: JSON.parse(opts?.body || '{}'), resolve: (data: any, status = 200) => resolve({ ok: status < 400, json: async () => data }) }));
    const events = { addEventListener: (kind: string, fn: any) => {
            if (!listeners.has(kind))
                listeners.set(kind, new Set());
            listeners.get(kind)!.add(fn);
        }, removeEventListener: (kind: string, fn: any) => listeners.get(kind)?.delete(fn), dispatchEvent: () => { } };
    const mod = new Function('React', 'h', 'fetch', 'window', 'document', 'localStorage', 'setInterval', 'clearInterval', 'CustomEvent', source + '\nreturn {TemplateLane,TrashLane,apDragStart,apAdoptIntoLane,apArchiveGoal,setWorkspace(ws){apPanelWorkspace=ws;}};')(React, h, fetch, events, { ...events, visibilityState: 'visible' }, { getItem: () => 'false', setItem: () => { } }, () => 0, () => { }, class {
    });
    let props: any = { workspace: 'A' };
    const render = (next: any = props) => {
        props = next;
        cursor = 0;
        const tree = mod[component](props);
        while (effects.length)
            effects.shift()!();
        return tree;
    };
    const nodes = (tree: any): any[] => {
        if (!tree || typeof tree !== 'object')
            return [];
        if (Array.isArray(tree))
            return tree.flatMap(nodes);
        return [tree, ...tree.children.flatMap(nodes)];
    };
    const text = (tree: any): string => typeof tree === 'string' ? tree : tree?.children?.map(text).join('') ?? '';
    const settle = () => new Promise(resolve => setImmediate(resolve));
    return { render, nodes, text, requests, settle, mod, fire: (name: string) => listeners.get(name)?.forEach(fn => fn({})) };
}
const template = (title: string) => ({ id: title, title, type: 'task', scope: 'global' });
for (const component of ['TemplateLane', 'TrashLane']) {
    const data = (title: string) => component === 'TemplateLane' ? { ok: true, templates: [template(title)] } : { ok: true, goals: [{ id: title, title }], versions: [], stacks: [] };
    test(component + ' ignores list replies from the previous workspace', async () => { const a = harness(component); a.render(); a.render({ workspace: 'B' }); a.requests[0].resolve(data('old-A')); await a.settle(); assert(!a.text(a.render()).includes('old-A')); a.requests[1].resolve(data('new-B')); await a.settle(); assert(a.text(a.render()).includes('new-B')); });
    test(component + ' newest refresh wins over an older request', async () => { const a = harness(component); const first = a.render(); a.nodes(first).find(n => n.type === 'button' && a.text(n).includes('刷新')).props.onClick({ stopPropagation() { } }); a.requests[1].resolve(data('fresh')); await a.settle(); a.requests[0].resolve(data('outdated')); await a.settle(); const text = a.text(a.render()); assert(text.includes('fresh')); assert(!text.includes('outdated')); });
    test(component + ' displays a load failure instead of claiming an empty collection', async () => { const a = harness(component); a.render(); a.requests[0].resolve({ error: 'read failed' }, 500); await a.settle(); assert(a.text(a.render()).includes('read failed')); });
}
test('template form is cleared when switching workspaces', async () => { const a = harness('TemplateLane'); const first = a.render(); a.nodes(first).find(n => n.type === 'button' && a.text(n).includes('新建')).props.onClick({ stopPropagation() { } }); const form = a.render(); a.nodes(form).find(n => n.type === 'input').props.onChange({ target: { value: 'private draft A' } }); assert(a.text(a.render()).includes('保存模板')); const after = a.render({ workspace: 'B' }); assert(!a.nodes(after).some(n => n.type === 'input' && n.props.value === 'private draft A')); });
test('drag drop does not redirect a recommendation to the last rendered workspace', () => { const a = harness('TemplateLane'); a.mod.setWorkspace('A'); a.mod.apDragStart('rec', 1, 'A'); a.mod.setWorkspace('B'); a.mod.apAdoptIntoLane(null, 'B'); assert.equal(a.requests.length, 0); });
test('global templates can be dragged into another workspace using the target workspace', () => { const a = harness('TemplateLane'); a.mod.setWorkspace('A'); a.mod.apDragStart('tpl', 'shared', 'A', 'global'); a.mod.apAdoptIntoLane(null, 'B'); assert.equal(a.requests[0].body.workspace, 'B'); assert.equal(a.requests[0].body.template, 'shared'); });
test('board archive uses the caller workspace instead of the last rendered panel', () => { const a = harness('TemplateLane'); a.mod.setWorkspace('B'); a.mod.apArchiveGoal('g-001', 'archive', 'A'); assert.equal(a.requests[0].body.workspace, 'A'); });
