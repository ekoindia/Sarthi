import { useEffect, useState } from 'react';
import { apiRequest } from '../features/entities/api/http';

/**
 * How many things need a person right now (approvals waiting + open system problems) for the business shown on Today.
 * Shown as a small badge on the Today icon. Quiet on any failure: a badge that cannot load is simply not shown.
 */
export function useAttentionCount(enabled: boolean, pollMs = 120_000): number | null {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    let stop = false;
    const load = async () => {
      try {
        const r = await apiRequest<{ data: Array<{ id: string; status: string }> }>('/businesses', { query: { limit: 200 } });
        const active = r.data.filter((b) => b.status !== 'archived');
        let saved = '';
        try { saved = localStorage.getItem('tara.today.business') ?? ''; } catch { /* private window */ }
        const id = active.find((b) => b.id === saved)?.id ?? active[0]?.id;
        if (!id) { if (!stop) setCount(null); return; }
        const t = await apiRequest<{ waiting: { proposals: number; findings: unknown[] } }>('/today', { query: { businessId: id } });
        if (!stop) setCount(t.waiting.proposals + t.waiting.findings.length);
      } catch {
        if (!stop) setCount(null);
      }
    };
    load();
    const timer = setInterval(load, pollMs);
    return () => { stop = true; clearInterval(timer); };
  }, [enabled, pollMs]);

  return count;
}
