/** Actual per-request usage, distinct from the peak context meter. */
export function executionUsageHistory(lines: string[]) {
  const seen = new Set<string>(), daily = new Map<string, number>();
  let total = 0, samples = 0;
  for (const line of lines) {
    let raw: any; try { raw = JSON.parse(line); } catch { continue; }
    const e = raw?.event ?? raw;
    if (!e || typeof e !== 'object') continue;
    if (e.type !== 'assistant/message') continue;
    const u = e.data?.usage;
    if (!u || typeof u !== 'object') continue;
    const id = e.seq != null ? String(e.seq) : e.data?.message?.id;
    if (!id || seen.has(id)) continue;
    const n = u.totalTokens;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) continue;
    seen.add(id); total += n; samples++;
    const at = typeof e.time === 'number' ? new Date(e.time) : new Date(e.time ?? '');
    if (!Number.isFinite(at.getTime())) continue;
    const day = `${at.getFullYear()}-${String(at.getMonth()+1).padStart(2,'0')}-${String(at.getDate()).padStart(2,'0')}`;
    daily.set(day,(daily.get(day) ?? 0)+n);
  }
  return { usage_total: samples ? total : null, usage_samples: samples,
    usage_daily: [...daily].sort(([a],[b])=>a.localeCompare(b)).map(([date,tokens])=>({date,tokens})) };
}
