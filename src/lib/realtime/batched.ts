/**
 * Coalesce realtime change events into at most one refresh every `ms`
 * (trailing), and none while the tab is hidden — it refreshes once when the
 * tab is shown again. A bulk update or a minute job touching many rows
 * otherwise turns into one full reload per row, per open tab.
 */
export function batchedRefresh(fn: () => void, ms = 5000): { trigger: () => void; dispose: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;
  const flush = () => {
    timer = null;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    pending = false;
    fn();
  };
  const trigger = () => {
    pending = true;
    if (!timer) timer = setTimeout(flush, ms);
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible' && pending && !timer) flush();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  return {
    trigger,
    dispose: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    },
  };
}
