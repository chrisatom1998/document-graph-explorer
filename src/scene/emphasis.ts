/**
 * Shared node/edge emphasis helpers (spec §7.3): the single source of truth
 * for hover/selection/search/filter dimming so Nodes, Edges, EdgePulses, and
 * Labels cannot diverge on which slots are "emphasized" this frame. Extracted
 * out of Nodes.tsx so Edges.tsx (and any future consumer) doesn't have to
 * import a component module just to reach the pure computation.
 */

import { clipShape } from '../audio/clipShape';
import { nodeStemRoles } from '../audio/stemRole';
import type { DocNode, Edge } from '../model/types';
import { matchesKeyName, resolveTempoKey } from '../audio/resolvedTempoKey';
import { matchesStyleFilter } from '../audio/styleTags';
import { matchesSounds } from '../audio/soundFilterTags';
import { buildAdjacency } from '../store/graphStore';
import type { GraphFilter } from '../store/uiStore';

const adjacencyCache = new WeakMap<Edge[], Map<string, Set<string>>>();

/** buildAdjacency memoized per edges array identity via WeakMap (edges are immutable in the store). */
export function adjacencyFor(edges: Edge[]): Map<string, Set<string>> {
  let cached = adjacencyCache.get(edges);
  if (!cached) {
    cached = buildAdjacency(edges);
    adjacencyCache.set(edges, cached);
  }
  return cached;
}

export function isFilterActive(filter: GraphFilter): boolean {
  return (
    filter.fileTypes !== null ||
    filter.clusters !== null ||
    filter.minDegree > 0 ||
    filter.minEdgeWeight > 0 ||
    (filter.edgeKinds !== null && filter.edgeKinds.length > 0) ||
    (filter.modifiedWithinDays !== null && filter.modifiedWithinDays > 0) ||
    filter.bpmRange !== null ||
    filter.musicKey !== null ||
    filter.style !== null ||
    (filter.sounds !== null && filter.sounds.length > 0) ||
    !!filter.reliableSounds ||
    !!filter.clipShape ||
    !!filter.stem
  );
}

/** Match the same name-first tempo/key values shown in the track panel. */
function audioOk(node: DocNode, filter: GraphFilter): boolean {
  const sounds = filter.sounds?.length ? filter.sounds : null;
  if (filter.bpmRange === null && filter.musicKey === null && filter.style === null && sounds === null && !filter.reliableSounds && !filter.clipShape && !filter.stem) return true;
  if (node.fileType !== 'audio') return false;
  const audio = node.audio;
  if (filter.bpmRange !== null || filter.musicKey !== null) {
    const { tempo, key } = resolveTempoKey(node);
    if (filter.bpmRange) {
      const bpm = tempo?.bpm;
      if (bpm === undefined || bpm < filter.bpmRange[0] || bpm > filter.bpmRange[1]) return false;
    }
    if (filter.musicKey !== null && !matchesKeyName(key, filter.musicKey)) return false;
  }
  if (filter.style !== null && !matchesStyleFilter(audio, filter.style)) return false;
  // Any of the picked sounds is enough: "voice or synth".
  if (!matchesSounds(node, sounds, filter.reliableSounds)) return false;
  if (filter.clipShape && clipShape(node) !== filter.clipShape) return false;
  if (filter.stem && !nodeStemRoles(node, filter.reliableSounds).includes(filter.stem)) return false;
  return true;
}

/** Edge facets must hold on the same link for matching, drawing and pulses.
 * Topic links keep their separate visibility toggle instead of a kind filter. */
export function edgeMatchesFilter(edge: Pick<Edge, 'kind' | 'weight'>, filter: Pick<GraphFilter, 'edgeKinds' | 'minEdgeWeight'>): boolean {
  const kinds = filter.edgeKinds;
  return edge.weight >= filter.minEdgeWeight &&
    (edge.kind === 'topic' || !kinds || kinds.length === 0 || kinds.includes(edge.kind));
}

function kindOk(edges: Edge[], filter: GraphFilter): Set<string> | null {
  const kinds = filter.edgeKinds;
  if (!kinds || kinds.length === 0) return null;
  const ok = new Set<string>();
  for (const e of edges) {
    if (e.kind === 'topic') continue;
    if (!edgeMatchesFilter(e, filter)) continue;
    ok.add(e.source);
    ok.add(e.target);
  }
  return ok;
}

function weightOk(edges: Edge[], filter: GraphFilter): Set<string> | null {
  if (filter.minEdgeWeight <= 0) return null;
  const ok = new Set<string>();
  for (const e of edges) {
    if (e.weight >= filter.minEdgeWeight) {
      ok.add(e.source);
      ok.add(e.target);
    }
  }
  return ok;
}

function recencyOk(node: DocNode, filter: GraphFilter, now: number): boolean {
  const days = filter.modifiedWithinDays;
  if (days === null || days <= 0) return true;
  if (node.lastModified === undefined) return false;
  return now - node.lastModified <= days * 86_400_000;
}

/** Nodes that pass the active filter facets (AND). Empty filter → every node. */
export function nodesMatchingFilter(
  nodes: DocNode[],
  edges: Edge[],
  filter: GraphFilter,
  now: number = Date.now(),
): Set<string> | null {
  if (!isFilterActive(filter)) return null;
  const byWeight = weightOk(edges, filter);
  const byKind = kindOk(edges, filter);
  const topicDegree = new Map<string, number>();
  if (filter.minDegree > 0) {
    for (const edge of edges) {
      if (edge.kind !== 'topic') continue;
      topicDegree.set(edge.source, (topicDegree.get(edge.source) ?? 0) + 1);
      topicDegree.set(edge.target, (topicDegree.get(edge.target) ?? 0) + 1);
    }
  }
  const set = new Set<string>();
  for (const n of nodes) {
    if (filter.fileTypes && !filter.fileTypes.includes(n.fileType)) continue;
    if (filter.clusters && !filter.clusters.includes(n.cluster)) continue;
    // Node.degree intentionally includes topic-hub edges for sizing and hub
    // displays. The filter is labelled "connections to other documents", so
    // subtract those synthetic edges rather than letting hidden hubs inflate
    // a document past the selected floor.
    const documentDegree = n.degree - (topicDegree.get(n.id) ?? 0);
    if (documentDegree < filter.minDegree) continue;
    if (byWeight && !byWeight.has(n.id)) continue;
    if (byKind && n.kind === 'document' && !byKind.has(n.id)) continue;
    if (!recencyOk(n, filter, now)) continue;
    if (n.kind === 'document' && !audioOk(n, filter)) continue;
    set.add(n.id);
  }
  return set;
}

/**
 * The emphasis set for the active dim trigger, or null when nothing dims.
 * Precedence: hover > selection > (search ∩ filter) > filter (spec §7.3).
 * Search and filters compose: search hits that fail the active filter drop
 * out, then neighbors of the remaining hits are added for context.
 */
export function computeEmphasis(
  nodes: DocNode[],
  edges: Edge[],
  hoveredId: string | null,
  selectedId: string | null,
  searchResults: string[] | null,
  filter: GraphFilter,
  now: number = Date.now(),
): Set<string> | null {
  const focusId = hoveredId ?? selectedId;
  if (focusId) {
    const set = new Set<string>([focusId]);
    const neighbors = adjacencyFor(edges).get(focusId);
    if (neighbors) for (const id of neighbors) set.add(id);
    return set;
  }
  const allowed = nodesMatchingFilter(nodes, edges, filter, now);
  if (searchResults) {
    const hits = allowed ? searchResults.filter((id) => allowed.has(id)) : searchResults;
    const set = new Set<string>();
    const adjacency = adjacencyFor(edges);
    for (const id of hits) {
      set.add(id);
      const neighbors = adjacency.get(id);
      if (neighbors) for (const n of neighbors) set.add(n);
    }
    return set;
  }
  return allowed;
}
