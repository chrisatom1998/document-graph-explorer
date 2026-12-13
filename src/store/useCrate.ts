import { useMemo, useSyncExternalStore } from 'react';
import { useCorpusStore } from './corpusStore';
import { onRuntimeStoresCleared } from './runtimeStores';

// The graph inspector and the assistant (including a minimized assistant) share
// one list. Keep the session copy usable when browser storage is unavailable.
const session = new Map<string, string[]>();
const listeners = new Set<() => void>();

// Different imported graphs can share both the name "Imported graph" and
// clip IDs. Only local collections have stable IDs across a graph reset.
onRuntimeStoresCleared(() => {
  for (const key of session.keys()) {
    if (key.startsWith('session:')) session.delete(key);
  }
  for (const notify of listeners) notify();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function read(key: string, persistent: boolean) {
  if (!session.has(key)) {
    let ids: string[] = [];
    try {
      const saved: unknown = persistent ? JSON.parse(localStorage.getItem(key) ?? '[]') : [];
      if (Array.isArray(saved)) ids = saved.filter((id): id is string => typeof id === 'string').slice(0, 10000);
    } catch { /* Use an empty session crate. */ }
    session.set(key, ids);
  }
  return session.get(key)!;
}

export function useCrate(list: 'dj-crate' | 'favorites' = 'dj-crate') {
  const corpusId = useCorpusStore(s => s.activeCorpusId);
  const name = useCorpusStore(s => s.activeName);
  const key = corpusId ? `dge:${list}:${corpusId}` : `session:${list}:${name}`;
  const snapshot = useMemo(() => () => read(key, !!corpusId), [key, corpusId]);
  const ids = useSyncExternalStore(subscribe, snapshot);
  function save(next: string[]) {
    session.set(key, next);
    for (const notify of listeners) notify();
    if (!corpusId) return 'session';
    try { localStorage.setItem(key, JSON.stringify(next)); return 'saved'; }
    catch { return 'failed'; }
  }
  function toggle(id: string) {
    const current = snapshot();
    return save(current.includes(id) ? current.filter(v => v !== id) : [...current, id]);
  }
  return { ids, save, toggle };
}
