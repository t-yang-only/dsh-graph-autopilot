/** Preserve the host's admission and parent authority across its API rename.
 * Cordis can synthesize callable proxies for absent methods, so typeof alone
 * does not prove registration. Never retry another API after admission fails.
 */
export async function startGraphChild(
  subagents: any,
  spec: any,
  onResultError: (error: unknown) => void = error => console.warn('Graph child result failed:', error instanceof Error ? error.message : String(error)),
): Promise<any> {
  if (subagents && 'startActivation' in subagents && typeof subagents.startActivation === 'function') {
    const receipt = await subagents.startActivation({...spec, delivery: spec.delivery ?? 'parent'});
    // The newer receipt owns a result promise even when Graph observes the
    // child through lifecycle events. Observe rejection without changing it.
    if (receipt?.result && typeof receipt.result.catch === 'function') {
      void receipt.result.catch((error: unknown) => {
        try { onResultError(error); } catch { /* A diagnostic cannot reject again. */ }
      });
    }
    return receipt;
  }
  if (subagents && 'startContinuable' in subagents && typeof subagents.startContinuable === 'function') {
    return subagents.startContinuable(spec);
  }
  throw new Error('宿主未注册 startActivation 或 startContinuable 子代理创建接口');
}
