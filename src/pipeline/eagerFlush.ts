/**
 * In-flight step (f2) eager IndexedDB flush manager.
 *
 * Writes freshly parsed + embedded documents to IndexedDB before clustering
 * finishes so a tab closed mid-run re-drops as cache hits. Tracked so
 * `saveSession()`, `removeDocuments()`, `resetCorpus()`, or a subsequent flush
 * can abort remaining pre-clustering chunks and await any committing
 * transaction before finalized metadata writes or deletions touch IndexedDB.
 */

import type { DocNode } from '../model/types';
import { saveDocsToCache } from '../persistence/cache';
import { useGraphStore } from '../store/graphStore';
import {
  captureDirtyDocs,
  chunkStore,
  docLinksStore,
  docVectorStore,
  markDocsClean,
  mdLinkTargetsStore,
  textStore,
} from '../store/runtimeStores';
import { markDocsPersisted } from '../store/textHydration';
import { throwIfAborted } from './aggregatorClient';
import { getCorpusEpoch } from './coordinatorState';

let eagerFlushAbort: AbortController | null = null;
let eagerFlushPromise: Promise<void> | null = null;
let eagerFlushUnchangedCleanup: (() => void) | null = null;

export function abortEagerFlush(): void {
  const controller = eagerFlushAbort;
  eagerFlushAbort = null;
  eagerFlushUnchangedCleanup = null;
  controller?.abort();
}

export async function cancelAndAwaitEagerFlush(preserveCleanup = false): Promise<void> {
  const controller = eagerFlushAbort;
  eagerFlushAbort = null;
  if (!preserveCleanup) eagerFlushUnchangedCleanup = null;
  controller?.abort();
  while (eagerFlushPromise) {
    const inflight = eagerFlushPromise;
    await inflight.catch(() => undefined);
    if (eagerFlushPromise === inflight) break;
  }
}

export function cleanUnchangedEagerFlushedDocs(): void {
  const cleanup = eagerFlushUnchangedCleanup;
  eagerFlushUnchangedCleanup = null;
  cleanup?.();
}

/**
 * Start a background eager cache write for newly parsed documents.
 * Cancels and awaits any prior eager flush before launching the new one.
 */
export async function startEagerFlush(
  docIds: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  if (docIds.length === 0) return;
  const store = useGraphStore.getState;
  await cancelAndAwaitEagerFlush();
  throwIfAborted(signal);
  const flushDocs = docIds
    .map((id) => store().nodes[store().nodeIndex[id]])
    // parse failures / node-limit drops never entered the store
    .filter((n): n is DocNode => n !== undefined)
    .map((node) => ({
      node,
      text: textStore.get(node.id) ?? '',
      chunkTexts: chunkStore.get(node.id)?.texts ?? [],
      chunkVectors: chunkStore.get(node.id)?.vectors ?? null,
      docVector: docVectorStore.get(node.id) ?? null,
      mdLinkTargets: mdLinkTargetsStore.get(node.id) ?? [],
      docLinks: docLinksStore.get(node.id) ?? [],
    }));
  if (flushDocs.length === 0) return;

  const flushEpoch = getCorpusEpoch();
  const flushController = new AbortController();
  const flushedDirty = captureDirtyDocs();
  const flushedNodeById = new Map(flushDocs.map((d) => [d.node.id, d.node]));
  const flushCommittedIds = new Set<string>();
  const recordCommittedIds = (ids: string[]) => {
    if (getCorpusEpoch() !== flushEpoch) return;
    markDocsPersisted(ids);
    for (const id of ids) flushCommittedIds.add(id);
  };
  eagerFlushAbort = flushController;
  eagerFlushUnchangedCleanup = () => {
    if (getCorpusEpoch() !== flushEpoch || flushCommittedIds.size === 0) return;
    const unchanged = new Map<string, number>();
    const state = store();
    for (const id of flushCommittedIds) {
      const gen = flushedDirty.get(id);
      if (gen === undefined) continue;
      const currentNode = state.nodes[state.nodeIndex[id]];
      if (currentNode && currentNode === flushedNodeById.get(id)) {
        unchanged.set(id, gen);
      }
    }
    if (unchanged.size > 0) markDocsClean(unchanged);
  };
  // quota failures degrade via the cache's one-time warning
  const flushPromise = saveDocsToCache(flushDocs, {
    signal: flushController.signal,
    onChunkSaved: recordCommittedIds,
  })
    .then((saved) => {
      // Only a confirmed commit makes these texts safe to evict later.
      if (saved && !flushController.signal.aborted && getCorpusEpoch() === flushEpoch) {
        recordCommittedIds(flushDocs.map((d) => d.node.id));
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (eagerFlushAbort === flushController) eagerFlushAbort = null;
      if (eagerFlushPromise === flushPromise) eagerFlushPromise = null;
    });
  eagerFlushPromise = flushPromise;
}
