import { useState } from 'react';
import type { DocNode } from '../../model/types';
import { useUiStore } from '../../store/uiStore';
import type { Point } from './mapLayout';

export function initialMap(center: string) {
  return {
    center, filter: '', scale: 1, offset: { x: 0, y: 0 },
    positions: new Map<string, Point>(), order: [] as string[],
  };
}
export type MapView = ReturnType<typeof initialMap>;

/** Only explicit exploration adds a step. Store IDs rather than clips so
 * reanalysis can update the visible titles, tags and connections in place. */
export function useMapHistory(corpus: string | null, center: string | undefined, audio: DocNode[]) {
  const [history, setHistory] = useState<{ corpus: string | null; views: MapView[] }>({ corpus, views: [] });
  const views = history.corpus === corpus && history.views.at(-1)?.center === center ? history.views : [];
  const view = views.at(-1) ?? initialMap(center ?? '');
  const previous = views.slice(0, -1);
  let backTo: DocNode | undefined;
  while (previous.length && !backTo) {
    backTo = audio.find(n => n.id === previous.at(-1)?.center);
    if (!backTo) previous.pop();
  }
  function update(patch: Partial<MapView>) {
    setHistory({ corpus, views: [...previous, { ...view, ...patch }] });
  }
  function explore(id: string) {
    if (id === center) return;
    setHistory({ corpus, views: [...previous.slice(-19), view, initialMap(id)] });
    useUiStore.getState().setSelected(id);
  }
  function back() {
    if (!backTo) return;
    setHistory({ corpus, views: previous });
    useUiStore.getState().setSelected(backTo.id);
  }
  return { view, update, explore, back, backTo };
}
