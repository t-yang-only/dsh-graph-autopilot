import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, isAbsolute, delimiter } from 'node:path';
import { homedir } from 'node:os';

export type GraphModelRoute = { backend: 'host' | 'codex' | 'claude-code'; provider?: string; model: string; reasoning_effort?: string };
export type GraphModelRoutes = Partial<Record<'execution' | 'recommendation' | 'review', GraphModelRoute | null>>;
export const DEFAULT_RECOMMENDATION_ROUTE: GraphModelRoute = { backend: 'codex', model: 'gpt-6.1-sol', reasoning_effort: 'high' };
/** Prefer the user's installed native CLI, while preserving the host-owned RPC and process lifecycle. */
export function configuredCodexExecutable(env = process.env, platform = process.platform): string | null {
  if (platform !== 'win32') return null;
  const candidates = [env.APPDATA && join(env.APPDATA, 'npm', 'codex.exe'), env.USERPROFILE && join(env.USERPROFILE, '.local', 'bin', 'codex.exe')];
  return candidates.filter((p): p is string => !!p).find(p => { try { return statSync(p).isFile(); } catch { return false; } }) ?? null;
}
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 180 && !/[\x00-\x1f]/.test(v);

/**
 * Settings services are versioned independently from Graph and may return
 * untyped values while a form is being migrated.  Route fields cross the
 * subagent descriptor boundary, whose contract is lossless JSON.  Normalize
 * them here instead of allowing an object/proxy/function to reach the host
 * and fail later as an opaque descriptor serialization error.
 */
export function normalizeModelRouteSetting(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return text(normalized) ? normalized : null;
}

export function normalizeGraphRoute(value: unknown): GraphModelRoute {
  const v = value as any;
  if (!v || !['host', 'codex', 'claude-code'].includes(v.backend) || !text(v.model)) throw new Error('Invalid Graph model route');
  if (v.backend === 'host' && !text(v.provider)) throw new Error('Host model route requires a provider');
  if (v.reasoning_effort != null && !text(v.reasoning_effort)) throw new Error('Invalid reasoning effort');
  return { backend: v.backend, model: v.model, ...(v.backend === 'host' ? { provider: v.provider } : {}), ...(v.reasoning_effort ? { reasoning_effort: v.reasoning_effort } : {}) };
}

/**
 * Resolve a portable default for hosted stewardship from the installed model
 * catalog. Prefer a Gemini-family model at max reasoning effort, then any
 * model offering max effort, then the first available model. Returns null when
 * no hosted model is installed. No provider identity is hard-coded.
 */
export function resolveStewardDefaultRoute(groups: unknown): GraphModelRoute | null {
  const list = Array.isArray(groups) ? groups : [];
  const ranked: Array<{ route: GraphModelRoute; score: number; order: number }> = [];
  let order = 0;
  for (const group of list) {
    const provider = (group as any)?.id;
    if (!text(provider)) continue;
    const models = Array.isArray((group as any)?.models) ? (group as any).models : [];
    for (const model of models) {
      const id = model?.id;
      if (!text(id)) continue;
      const efforts = Array.isArray(model?.reasoning?.efforts)
        ? model.reasoning.efforts.map((e: any) => e?.id).filter(text)
        : [];
      const defaultEffort = text(model?.reasoning?.defaultEffort) ? model.reasoning.defaultEffort : null;
      const effort = efforts.includes('max') ? 'max' : (defaultEffort ?? efforts[efforts.length - 1] ?? null);
      const haystack = `${provider} ${id} ${text(model?.name) ? model.name : ''}`.toLowerCase();
      const score = (/gemini|google/.test(haystack) ? 4 : 0) + (effort === 'max' ? 2 : 0) + (efforts.length ? 1 : 0);
      ranked.push({ route: { backend: 'host', provider, model: id, ...(effort ? { reasoning_effort: effort } : {}) }, score, order: order++ });
    }
  }
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked[0]?.route ?? null;
}

/** Read only catalog and model fields. Never return environment/authentication values. */
export function scanExternalModelCatalogs(home = homedir()) {
  const result: Record<string, { models: { id: string; name: string }[]; configuredModel?: string; source: string; diagnostic: string | null }> = {};
  for (const backend of ['codex', 'claude-code']) {
    const models = new Map<string, string>();
    let source = '', diagnostic: string | null = null, configuredModel: string | undefined;
    const add = (id: unknown, name?: unknown) => { if (text(id)) models.set(id, text(name) ? name : id); };
    try {
      if (backend === 'codex') {
        const config = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
        const field = (key: string) => config.split(/^\[/m)[0].match(new RegExp('^' + key + '\\s*=\\s*"([^"\\r\\n]+)"', 'm'))?.[1];
        const catalog = field('model_catalog_json');
        const file = catalog ? (isAbsolute(catalog) ? catalog : join(home, '.codex', catalog)) : join(home, '.codex', 'models_cache.json');
        if (existsSync(file)) {
          const data = JSON.parse(readFileSync(file, 'utf8'));
          for (const m of data.models ?? []) add(m.slug ?? m.id, m.display_name ?? m.name);
          source = 'Codex configured model catalog';
        }
        configuredModel = field('model');
        add(configuredModel);
        if (!source) source = 'Codex local configuration';
      } else {
        const data = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
        configuredModel = data.model ?? data.env?.ANTHROPIC_MODEL ?? data.env?.ANTHROPIC_DEFAULT_OPUS_MODEL;
        add(data.model);
        for (const key of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) add(data.env?.[key]);
        source = 'Claude Code local configuration (may contain model aliases)';
      }
    } catch (error) { diagnostic = (error as any)?.code === 'ENOENT' ? 'Local model configuration not found' : 'Local model catalog could not be parsed'; }
    result[backend] = { models: [...models].map(([id, name]) => ({ id, name })), ...(text(configuredModel) ? { configuredModel } : {}), source, diagnostic };
  }
  return result;
}

/** Recommendation/review recovery only; the caller retains route and account admission. */
export function externalFallbackCandidates(route: GraphModelRoute, catalogs: Record<string, any>): GraphModelRoute[] {
  if (route.backend === 'host') return [];
  const backends = [route.backend, route.backend === 'codex' ? 'claude-code' : 'codex'] as const;
  const candidates: GraphModelRoute[] = [];
  for (const backend of backends) {
    const catalog = catalogs[backend];
    if (!catalog || catalog.diagnostic || !Array.isArray(catalog.models)) continue;
    // The configured identifier can differ from a generic CLI catalog alias.
    // Preserve its spelling; never invent a case mapping or rewrite saved routes.
    const model = catalog.configuredModel ?? (backend !== route.backend ? catalog.models[0]?.id : undefined);
    if (!text(model) || !catalog.models.some((m: any) => m.id === model)) continue;
    if (backend === route.backend && model === route.model) continue;
    candidates.push({ backend, model, ...(route.reasoning_effort ? { reasoning_effort: route.reasoning_effort } : {}) });
  }
  return candidates;
}

export function validateGraphRoute(route: GraphModelRoute, groups: any[], external: any): GraphModelRoute {
  const r = normalizeGraphRoute(route);
  if (r.backend === 'host') {
    const model = groups?.find(g => g.id === r.provider)?.models?.find((m: any) => m.id === r.model);
    if (!model) throw new Error(`Model unavailable: ${r.provider}/${r.model}`);
    if (r.reasoning_effort && !model.reasoning?.efforts?.some((e: any) => e.id === r.reasoning_effort)) throw new Error(`Unsupported reasoning effort: ${r.reasoning_effort}`);
  } else {
    const group = external?.[r.backend];
    if (!group?.available || !group.models?.some((m: any) => m.id === r.model)) throw new Error(`External model unavailable: ${r.backend}/${r.model}`);
  }
  return r;
}

/** Per-model instances retain the installed provider's permissions and managed subprocess. */
export function modelProviderFor(subagents: any, route: GraphModelRoute, cache: Map<string, string>, onDispose: (dispose: () => void) => void): string {
  const base = subagents.getProvider(route.backend);
  if (!base || !base.ctx || !base.config || typeof base.start !== 'function' || typeof base.constructor !== 'function') throw new Error(`Incompatible external backend: ${route.backend}`);
  const electronNode = route.backend === 'codex' && !!process.versions.electron;
  const nativeCodex = route.backend === 'codex' ? configuredCodexExecutable() : null;
  const codexEffort = route.backend === 'codex' ? route.reasoning_effort : undefined;
  if (codexEffort && !['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(codexEffort)) throw new Error('Unsupported Codex reasoning effort');
  if (base.config.model === route.model && !electronNode && !codexEffort && !nativeCodex) return route.backend;
  const key = `${route.backend}:${route.model}:${codexEffort ?? ''}:${nativeCodex ?? 'bundled'}`;
  const cached = cache.get(key);
  if (cached) return cached;
  if (cache.size >= 32) throw new Error('External model provider cache is full; restart to release inactive routes');
  const name = `graph-${route.backend}-${cache.size + 1}`;
  let providerContext = base.ctx;
  if (electronNode || codexEffort || nativeCodex) {
    const candidates = [join(process.env.ProgramFiles ?? 'C:/Program Files', 'nodejs', 'node.exe'),
      ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map(dir => join(dir, 'node.exe'))];
    const node = candidates.find(file => existsSync(file));
    if (electronNode && !nativeCodex && !node) throw new Error('Codex desktop backend requires a standalone Node executable on PATH');
    // Use the very same managed subprocess service. Only replace Electron as
    // the JavaScript wrapper runtime; job ownership, sandbox and approvals stay native.
    providerContext = new Proxy(base.ctx, { get(target, key) {
      if (key !== 'subprocess') return Reflect.get(target, key, target);
      return { spawn(options: any) {
        const argv = options?.argv;
        if (!Array.isArray(argv) || argv[0] !== process.execPath || !/[\\/]codex\.js$/.test(argv[1] ?? '')) throw new Error('Unexpected Codex wrapper command');
        const effectiveArgv = nativeCodex ? [nativeCodex, ...argv.slice(2)] : [electronNode ? node : argv[0], ...argv.slice(1)];
        if (codexEffort) effectiveArgv.push('-c', `model_reasoning_effort=${JSON.stringify(codexEffort)}`);
        return base.ctx.subprocess.spawn({ ...options, argv: effectiveArgv });
      } };
    } });
  }
  const provider = new base.constructor(name, providerContext, { ...base.config, model: route.model });
  const dispose = subagents.registerProvider(provider);
  if (typeof dispose !== 'function') throw new Error('Host did not return a provider registration disposer');
  cache.set(key, name);
  onDispose(dispose);
  return name;
}

export function parseReviewVerdict(output: unknown) {
  const text = Array.isArray(output) ? output.filter(b => b?.type === 'text').map(b => b.text).join('\n') : String(output ?? '');
  const raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const v = JSON.parse(raw);
    if (['accept', 'rework'].includes(v.verdict) && typeof v.reason === 'string' && v.reason.trim()) return { verdict: v.verdict as 'accept' | 'rework', reason: v.reason.slice(0, 3000) };
  } catch { /* A malformed or partial review never authorizes delivery. */ }
  throw new Error('Reviewer did not return a valid verdict and reason');
}
