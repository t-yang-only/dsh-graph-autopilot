import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { apply } from '../../dist/index.js';
import { init } from '../ops.ts';
import { saveRecommendations, reserveRecommendationReview, writeAutopilotState, applyManagerResult } from '../autopilot.ts';

test('真实工具与界面状态接口显示当前推荐的审核冷却，方向变化立即更新', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'graph-rec-review-host-'));
  const root = join(workspace, '.dsh-graph');
  init(root);
  const routes = new Map<string, any>(), tools = new Map<string, any>(), disposers: Function[] = [];
  const ctx: any = {
    get: (name: string) => name === 'webServer' ? { register: (route: any) => { routes.set(route.path, route); return () => {}; } } : undefined,
    effect: (fn: Function) => { const dispose = fn(); disposers.push(dispose); return dispose; },
    tools: { get: () => ({}), register: (tool: any) => { tools.set(tool.name, tool); return () => {}; } },
  };
  const item: any = { title: '核实部署', type: 'task', description: '检查部署结果', criteria: ['检查通过'], reason: '项目目标', score: 5 };
  const readHttp = async () => {
    const path = '/api/dsh-graph-autopilot/state';
    const req: any = Readable.from([]); req.method = 'GET';
    req.url = `${path}?workspace=${encodeURIComponent(workspace)}`; req.headers = {};
    let code = 0, payload: any;
    const res: any = { writeHead: (value: number) => { code = value; }, setHeader: () => {}, end: (text: string) => { payload = JSON.parse(text); } };
    await routes.get(path).handler(req, res);
    assert.equal(code, 200, JSON.stringify(payload)); return payload;
  };
  try {
    writeAutopilotState(root, { steward: { enabled: true } }, { actor: 'test' });
    saveRecommendations(root, [item], { actor: 'test' });
    const reservation = reserveRecommendationReview(root, [item], Date.now());
    apply(ctx, { root });
    const tool = tools.get('autopilot_status').run({ workspace }, {});
    const http = await readHttp();
    assert.deepEqual(http.scheduler.recommendationReview, tool.scheduler.recommendationReview);
    assert.equal(http.scheduler.recommendationReview.status, 'waiting');
    assert.equal(http.scheduler.recommendationReview.retryAt, reservation.retryAt);
    writeAutopilotState(root, { globalPrompt: '只检查安全部署' }, { actor: 'human:test' });
    const changed = await readHttp();
    assert.equal(changed.scheduler.recommendationReview.status, 'due');
    assert.equal(changed.scheduler.recommendationReview.attempts, 0);
    applyManagerResult(root, { recommendations: [item] }, 'test:manager');
    assert.equal((await readHttp()).scheduler.recommendationReview, null);
  } finally {
    for (const dispose of disposers.reverse()) if (typeof dispose === 'function') await dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
});
