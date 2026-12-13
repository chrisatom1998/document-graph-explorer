import { useMemo, useState } from 'react';
import { useGraphStore } from '../../store/graphStore';
import { useUiStore } from '../../store/uiStore';
import { nodesMatchingFilter } from '../../scene/emphasis';
import { usePlayerStore, loadDemo } from './player';
import { neighborsOf } from './library';

/** Library, focus clip and its neighbours: the state every music design renders from. */
export function useLibrary({ mapCenter }: { mapCenter?: string | null } = {}) {
  const nodes = useGraphStore(s => s.nodes);
  const nodeIndex = useGraphStore(s => s.nodeIndex);
  const edges = useGraphStore(s => s.edges);
  const phase = useGraphStore(s => s.phase);
  const selectedId = useUiStore(s => s.selectedId);
  const playingId = usePlayerStore(s => s.currentId);
  const docs = useMemo(() => nodes.filter(n => n.kind === 'document'), [nodes]);
  const audio = useMemo(() => docs.filter(n => n.fileType === 'audio'), [docs]);
  const filter = useUiStore(s => s.filter);
  const matching = useMemo(() => nodesMatchingFilter(docs, edges, filter), [docs, edges, filter]);
  const visible = useMemo(() => matching ? docs.filter(n => matching.has(n.id)) : docs, [docs, matching]);
  const samples = useMemo(() => matching ? audio.filter(n => matching.has(n.id)) : audio, [audio, matching]);
  const selected = selectedId !== null ? nodes[nodeIndex[selectedId]] : undefined;
  const playing = playingId !== null ? nodes[nodeIndex[playingId]] : undefined;
  // Outside the map, follow playback. Closing the inspector on the map
  // returns to its last center if that sound still matches the filters.
  const anchor = mapCenter && (!matching || matching.has(mapCenter)) ? nodes[nodeIndex[mapCenter]] : undefined;
  const fallback = mapCenter === undefined ? playing : anchor?.fileType === 'audio' ? anchor : undefined;
  const focus = selected ?? fallback ?? samples[0] ?? visible[0];
  const neighbors = useMemo(() => {
    const nearby = focus ? neighborsOf(focus.id, nodes, nodeIndex, edges, filter) : [];
    return matching ? nearby.filter(n => matching.has(n.node.id)) : nearby;
  }, [focus, nodes, nodeIndex, edges, filter, matching]);
  return {
    docs, audio, selected, playing, focus, neighbors, phase, edges, filter, matching, visible, samples,
    empty: docs.length === 0 && phase === 'idle',
    ready: phase === 'ready',
  };
}

/** Welcome actions with a shared busy flag so a second click cannot queue another demo. */
export function useDemoLoader() {
  const [busy, setBusy] = useState<'audio' | 'docs' | null>(null);
  const start = (kind: 'audio' | 'docs') => {
    if (busy) return;
    loadDemo(kind, on => setBusy(on ? kind : null));
  };
  return { busy, start };
}
