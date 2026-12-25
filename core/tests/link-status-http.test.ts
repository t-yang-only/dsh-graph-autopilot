import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { apply } from "../../dist/index.js";
import { createGoal, findGoalFile, init, loadGoal, saveGoal } from "../ops.ts";
import { addLink, linkBlockedGoals } from "../autopilot.ts";

test("状态接口显示开始到开始连线的等待，并在前置开始后解除", async () => {
  const parent = realpathSync(tmpdir());
  const workspace = mkdtempSync(join(parent, "graph-link-status-"));
  const root = join(workspace, ".dsh-graph");
  init(root);
  const first = createGoal(root, { title: "前置", version: "v1", actor: "test" });
  const second = createGoal(root, { title: "后续", version: "v1", actor: "test" });
  addLink(root, { from: first, to: second, kind: "start_to_start" }, "test");

  const routes = new Map<string, any>();
  const disposers: Function[] = [];
  const ctx: any = {
    get: (name: string) => name === "webServer" ? {
      register: (route: any) => { routes.set(route.path, route); return () => {}; },
    } : undefined,
    effect: (fn: Function) => { const dispose = fn(); disposers.push(dispose); return dispose; },
    tools: { get: () => ({}), register: () => () => {} },
  };
  const readStatus = async () => {
    const route = "/api/dsh-graph-autopilot/state";
    const req: any = Readable.from([]);
    req.method = "GET";
    req.url = `${route}?workspace=${encodeURIComponent(workspace)}`;
    req.headers = {};
    let code = 0, payload: any;
    const res: any = {
      writeHead: (value: number) => { code = value; },
      setHeader: () => {},
      end: (text: string) => { payload = JSON.parse(text); },
    };
    await routes.get(route).handler(req, res);
    assert.equal(code, 200, JSON.stringify(payload));
    return payload;
  };
  try {
    apply(ctx, { root });
    assert.deepEqual(linkBlockedGoals(root), [{ goal: second, waiting_for: [first] }]);
    const waiting = await readStatus();
    assert.deepEqual(waiting.link_blocked, [{ goal: second, waiting_for: [first] }]);
    assert.equal(waiting.gatekeepers[0]?.goal, first);
    assert.equal(waiting.gatekeepers[0]?.waiting, 1);

    // The fixture updates an isolated document to exercise the state after the
    // prerequisite has started, without launching a real agent.
    const file = findGoalFile(root, first);
    const doc = loadGoal(file);
    doc.meta.status = "in_progress";
    saveGoal(file, doc);
    const released = await readStatus();
    assert.deepEqual(released.link_blocked, []);
    assert.deepEqual(released.gatekeepers, []);
  } finally {
    for (const dispose of disposers.reverse()) if (typeof dispose === "function") await dispose();
    const realWorkspace = realpathSync(workspace);
    if (dirname(realWorkspace) !== resolve(parent) || !basename(realWorkspace).startsWith("graph-link-status-")) {
      throw new Error("Refusing to remove an unexpected test workspace");
    }
    rmSync(realWorkspace, { recursive: true, force: true });
  }
});
