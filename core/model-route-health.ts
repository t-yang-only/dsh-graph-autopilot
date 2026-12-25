import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite, withTx } from './transaction.ts';
import { appendEvent } from './events.ts';
import type { GraphModelRoute } from './model-routing.ts';

export type RouteFailure = { code: 'account-model-unsupported' | 'access-policy' | 'external-run-failed'; count: number; observedAt: number; retryAt: number };
type Health = Record<string, RouteFailure>;
const file = 'model-route-health.json';
const keyOf = (r: GraphModelRoute) => JSON.stringify([r.backend, r.provider ?? '', r.model, r.reasoning_effort ?? '']);
export function readModelRouteHealth(root: string): Health {
  try {
    const value = JSON.parse(readFileSync(join(root, file), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid route health');
    for (const v of Object.values(value) as RouteFailure[]) {
      if (!v || !['account-model-unsupported', 'access-policy', 'external-run-failed'].includes(v.code) || !Number.isSafeInteger(v.count) || v.count < 1 || !Number.isFinite(v.observedAt) || !Number.isFinite(v.retryAt)) throw new Error('Invalid route health entry');
    }
    return value;
  } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw e; }
}
export function routeFailure(root: string, route: GraphModelRoute): RouteFailure | null {
  return route.backend === 'host' ? null : readModelRouteHealth(root)[keyOf(route)] ?? null;
}
export function routeRetryDiagnostic(failure: RouteFailure): string {
  const reason = failure.code === 'account-model-unsupported'
    ? 'Codex account does not support the selected model. Update the model route or account access, then retry.'
    : failure.code === 'access-policy'
      ? 'The external agent was refused by its access policy. Check the account, workspace trust and host permissions, then request a manual retry. Host approval remains required.'
      : 'External model run failed. Check backend access and configuration.';
  return `${reason} Automatic retry after ${new Date(failure.retryAt).toISOString()} (${failure.count} failures).`;
}
/** Store only fixed reason codes, never service messages, credentials or model output. */
export function recordModelRouteResult(root: string, route: GraphModelRoute, result: { stopReason?: string; diagnostic?: string }, startedAt: number, now = Date.now()): void {
  if (route.backend === 'host' || !['completed', 'error', 'max-tokens'].includes(result.stopReason ?? '')) return;
  const tx = withTx({ root, actor: 'system:autopilot' }, { lockName: 'model-route-health' }, () => {
    const state = readModelRouteHealth(root), key = keyOf(route), previous = state[key];
    // An older parallel run must not clear a failure observed after it started.
    if (previous && previous.observedAt > startedAt) return { value: undefined, events: [] };
    if (result.stopReason === 'completed') delete state[key];
    else {
      const diagnostic = result.diagnostic ?? '';
      const code = /reason: account-model-unsupported(?:;|\))/.test(diagnostic) ? 'account-model-unsupported'
        : /Product subagent failure \([^\r\n)]*; category: access-policy(?:;|\))/.test(diagnostic) ? 'access-policy' : 'external-run-failed';
      const count = Math.min(1000, (previous?.count ?? 0) + 1);
      const delay = code !== 'external-run-failed' ? 60 * 60_000 : Math.min(30 * 60_000, 60_000 * 2 ** Math.min(count - 1, 5));
      state[key] = { code, count, observedAt: now, retryAt: now + delay };
    }
    const bounded = Object.fromEntries(Object.entries(state).sort((a, b) => b[1].observedAt - a[1].observedAt).slice(0, 64));
    appendEvent(root, { actor: 'system:autopilot', event: 'autopilot.model_route_health', details: { backend: route.backend, model: route.model, failure: bounded[key] ?? null } });
    atomicWrite(join(root, file), JSON.stringify(bounded, null, 2));
    return { value: undefined, events: [] };
  });
  if (!tx.ok) throw new Error(tx.error);
}
export function resetModelRouteHealth(root: string, routes: GraphModelRoute[]): void {
  const tx = withTx({ root, actor: 'human:gui' }, { lockName: 'model-route-health' }, () => {
    const state = readModelRouteHealth(root);
    for (const route of routes) delete state[keyOf(route)];
    appendEvent(root, { actor: 'human:gui', event: 'autopilot.model_route_retry_requested', details: { routes: routes.map(r => ({ backend: r.backend, model: r.model })) } });
    atomicWrite(join(root, file), JSON.stringify(state, null, 2));
    return { value: undefined, events: [] };
  });
  if (!tx.ok) throw new Error(tx.error);
}
